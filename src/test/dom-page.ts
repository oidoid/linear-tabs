import {mock, spyOn} from 'bun:test'
import {dropMillis} from '../ui/opts/picker.ts'
import {confirmScope} from '../worker/confirm-scope.ts'
import type {Msg} from '../worker/msgs.ts'
import type {LocalValues, NewBackups, SessionValues} from '../worker/store.ts'
import {Store} from '../worker/store.ts'
import {FakeBrowser} from './fake-browser.ts'
import {FakeChrome} from './fake-chrome.ts'
import {FakeSyncStore} from './fake-sync-store.ts'

/**
 * an extension page's HTML and script, run in a test file's jsdom
 * (`@jest-environment jsdom`) over a fake store and `browser`, for checking
 * its wiring without Chromium.
 */
export class DOMPage implements Disposable {
  /** the page's IndexedDB, in memory. */
  readonly store: PageStore
  /** every message sent to the worker, oldest first. */
  readonly sent: Msg[] = []
  /**
   * each answer the worker took, Apply as true, judged by key as
   * `Sync.answer()` judges it.
   */
  readonly answers: boolean[] = []
  /** every error the page reported as uncaught, eg from a click. */
  readonly errors: unknown[] = []
  /** each tab and window shown, eg `tab 3`, `win 1`, `popup chrome://x/`. */
  readonly shown: string[] = []
  /** tabs and windows closed since, which can't be shown. */
  readonly gone: Set<string> = new Set()
  /** the tabs the page reads as open; none by default. */
  tabs: FakeBrowser = new FakeBrowser()
  /** how many times the page read which tabs are open. */
  tabReads: number = 0
  /** Chromium's events about tabs, which a test sends. */
  readonly tabEvents: {
    [name in 'onCreated' | 'onRemoved' | 'onReplaced' | 'onUpdated']: FakeEvent
  } = {
    onCreated: new FakeEvent(),
    onRemoved: new FakeEvent(),
    onReplaced: new FakeEvent(),
    onUpdated: new FakeEvent()
  }
  /** the "Allow access to file URLs" setting. */
  allowsFileURLs: boolean = false
  /** the toolbar badge, as the worker set it. */
  badge: string = ''
  /** whether Chromium stops the worker as it gets a message. */
  workerStops: boolean = false
  /** whether the page closed its own window. */
  closed: boolean = false
  readonly #listeners: ((msg: unknown) => void)[] = []
  readonly #reportError: typeof reportError
  /** the page's timers, which end with it. */
  readonly #timers: ReturnType<typeof setTimeout>[] = []

  /** loads the page, which first renders before this returns. */
  static async open(
    name: 'opts' | 'prompt',
    store: PageStore = new PageStore()
  ): Promise<DOMPage> {
    const page = new DOMPage(store)
    const html = await Bun.file(
      new URL(`../../public/${name}.html`, import.meta.url)
    ).text()
    // a fresh document each load; scripts don't run, so the module below is
    // the only one.
    const doc = new DOMParser().parseFromString(html, 'text/html')
    document.replaceChild(
      document.importNode(doc.documentElement, true),
      document.documentElement
    )
    // a new module instance each load, as a page reload has.
    await import(`../ui/${name}/${name}.ts?load=${++loads}`)
    await page.settle()
    return page
  }

  private constructor(store: PageStore) {
    this.store = store
    spyOn(Store, 'open').mockReturnValue(store as unknown as Store)
    const fakeBrowser = {
      action: {
        // fakes an async API.
        // eslint-disable-next-line @typescript-eslint/require-await
        getBadgeText: async () => this.badge
      },
      extension: {
        // fakes an async API.
        // eslint-disable-next-line @typescript-eslint/require-await
        isAllowedFileSchemeAccess: async () => this.allowsFileURLs
      },
      runtime: {
        id: 'linear-tabs',
        getManifest: () => ({
          version: '1.2.3',
          version_name: 'v1.2.3+20261217T1453Z.1a2b3c4'
        }),
        sendMessage: async (msg: Msg) => {
          this.sent.push(structuredClone(msg))
          if (this.workerStops) throw Error('message channel closed')
          if (msg.type === 'ConfirmAnswer') await this.#answer(msg.key, msg.ok)
        },
        onMessage: {
          addListener: (listener: (msg: unknown) => void) =>
            this.#listeners.push(listener)
        }
      },
      tabs: {
        ...this.tabEvents,
        update: async (id: number) => await this.#show(`tab ${id}`)
      },
      tabGroups: {
        query: async () => await new FakeChrome(this.tabs).tabGroups.query()
      },
      windows: {
        getAll: async (opts: {windowTypes: string[]}) => {
          this.tabReads++
          return await new FakeChrome(this.tabs).windows.getAll(opts)
        },
        // fakes an async API.
        // eslint-disable-next-line @typescript-eslint/require-await
        create: async (opts: {readonly url: string; readonly type: string}) =>
          this.shown.push(`${opts.type} ${opts.url}`),
        // fakes an async API.
        // eslint-disable-next-line @typescript-eslint/require-await
        getCurrent: async () => ({id: promptWinID}),
        update: async (id: number) => await this.#show(`win ${id}`),
        // fakes an async API.
        // eslint-disable-next-line @typescript-eslint/require-await
        remove: async (id: number) => {
          if (id === promptWinID) this.closed = true
        }
      }
    }
    ;(globalThis as {browser?: typeof globalThis.browser}).browser =
      fakeBrowser as unknown as typeof browser
    const {setTimeout} = globalThis
    spyOn(globalThis, 'setTimeout').mockImplementation(((
      work: () => void,
      millis: number
    ) => {
      // a pick's wait is for Chromium, which isn't here.
      if (millis === dropMillis) return queueMicrotask(work)
      const timer = setTimeout(work, millis)
      this.#timers.push(timer)
      return timer
    }) as typeof setTimeout)
    this.#reportError = globalThis.reportError
    globalThis.reportError = err => this.errors.push(err)
    // jsdom does no layout, so it has no scrolling and logs each call.
    window.scrollTo = () => {}
    // nor has it modal dialogs.
    HTMLDialogElement.prototype.showModal = function () {
      if (this.open) throw Error('already open')
      this.open = true
    }
    HTMLDialogElement.prototype.close = function () {
      this.open = false
    }
  }

  [Symbol.dispose](): void {
    mock.restore()
    for (const timer of this.#timers) clearTimeout(timer)
    globalThis.reportError = this.#reportError
    delete (globalThis as {browser?: typeof globalThis.browser}).browser
  }

  byID<T extends HTMLElement = HTMLElement>(id: string): T {
    const el = document.getElementById(id)
    if (!el) throw Error(`no #${id} element`)
    return el as T
  }

  /** stands in for the file pickers, in whichever frame is there to show one. */
  pickers(pickers: Readonly<Pickers>): void {
    spyOn(HTMLIFrameElement.prototype, 'contentWindow', 'get').mockReturnValue({
      showOpenFilePicker: pickers.open,
      showSaveFilePicker: pickers.save
    } as unknown as Window)
  }

  /** clicks an element, or the one with this ID, and lets the page settle. */
  async click(el: string | HTMLElement): Promise<void> {
    ;(typeof el === 'string' ? this.byID(el) : el).click()
    await this.settle()
  }

  /** presses the mouse on an element, and releases it some pixels right. */
  async drag(
    el: HTMLElement,
    px: number,
    opts?: {readonly shiftKey: boolean}
  ): Promise<void> {
    for (const [type, clientX] of [
      ['mousedown', 10],
      ['mouseup', 10 + px],
      ['click', 10 + px]
    ] as const)
      el.dispatchEvent(
        new MouseEvent(type, {...opts, clientX, detail: 1, bubbles: true})
      )
    await this.settle()
  }

  /** presses a key on an element, then lets the page catch up. */
  async key(el: HTMLElement, key: string): Promise<void> {
    el.dispatchEvent(
      new KeyboardEvent('keydown', {key, bubbles: true, cancelable: true})
    )
    await this.settle()
  }

  /** sends the page a message from the worker, as after a sync. */
  async receive(msg: Readonly<Msg>): Promise<void> {
    for (const listener of this.#listeners) listener(msg)
    await this.settle()
  }

  /** an element's text, spaces collapsed. */
  text(id: string): string {
    return this.byID(id).textContent.replaceAll(/\s+/g, ' ').trim()
  }

  /** waits out the page's async work, which awaits only promises. */
  async settle(): Promise<void> {
    for (let i = 0; i < 3; i++) await Bun.sleep(0)
  }

  /**
   * the worker's side of an answer: takes one naming the question pending,
   * then has the page render again, as after any answer.
   */
  async #answer(key: string, ok: boolean): Promise<void> {
    const pending = await this.store.getSession('pendingConfirm')
    if (pending && confirmScope(pending) === key) {
      this.answers.push(ok)
      await this.store.setSession('pendingConfirm', undefined)
    }
    for (const listener of this.#listeners)
      listener({
        type: 'Status',
        status: {filename: undefined, lastSyncAt: undefined, problems: []}
      })
  }

  // fakes an async API.
  // eslint-disable-next-line @typescript-eslint/require-await
  async #show(what: string): Promise<void> {
    if (this.gone.has(what)) throw Error(`no ${what}`)
    this.shown.push(what)
  }
}

/** an event of the `browser` API. */
export class FakeEvent {
  readonly listeners: Set<(...args: unknown[]) => void> = new Set()

  addListener(listener: (...args: unknown[]) => void): void {
    this.listeners.add(listener)
  }

  removeListener(listener: (...args: unknown[]) => void): void {
    this.listeners.delete(listener)
  }

  send(...args: readonly unknown[]): void {
    for (const listener of this.listeners) listener(...args)
  }
}

/** Open File…'s and Create File…'s pickers. */
export type Pickers = {
  open?: () => Promise<FileSystemFileHandle[]>
  save?: (opts?: {suggestedName?: string}) => Promise<FileSystemFileHandle>
}

/** the prompt's own window. */
export const promptWinID: number = 99

let loads: number = 0

/** FakeSyncStore with the setup a page test wants, settable in one call. */
export class PageStore extends FakeSyncStore {
  constructor(
    local: Readonly<Partial<LocalValues>> = {},
    session: Readonly<Partial<SessionValues>> = {},
    backups: readonly string[] = []
  ) {
    super(new Map(Object.entries(local)))
    for (const [k, v] of Object.entries(session)) this.session.set(k, v)
    this.backups.push(...backups)
  }

  async queryNewBackups(known: ReadonlySet<number>): Promise<NewBackups> {
    const backups = await this.queryBackups()
    return {
      ids: backups.map(backup => backup.id),
      added: backups.filter(backup => !known.has(backup.id))
    }
  }
}

/** a file as read, the parts the page uses. */
export type FakeFile = Pick<File, 'lastModified' | 'size'> & {
  arrayBuffer: () => Promise<ArrayBuffer>
}

/** a picked file, its text and access changeable by the test. */
export class FakeHandle {
  readonly kind = 'file'
  readonly name: string
  /** when it was last saved; each change of text is a save. */
  lastModified: number = 0
  /** what Chromium answers for read and write access. */
  permission: PermissionState = 'granted'
  /** moved or deleted, so reads fail. */
  missing: boolean = false
  /** how many times the page looked at the file, read or not. */
  looks: number = 0
  #text: string = ''

  constructor(name: string, text: string) {
    this.name = name
    this.text = text
  }

  get text(): string {
    return this.#text
  }

  set text(text: string) {
    this.#text = text
    this.lastModified++
  }

  /** this, as the handle type the page stores. */
  get api(): FileSystemFileHandle {
    return this as unknown as FileSystemFileHandle
  }

  // fakes an async API.
  // eslint-disable-next-line @typescript-eslint/require-await
  async queryPermission(): Promise<PermissionState> {
    return this.permission
  }

  // fakes an async API.
  // eslint-disable-next-line @typescript-eslint/require-await
  async requestPermission(): Promise<PermissionState> {
    return this.permission
  }

  // fakes an async API.
  // eslint-disable-next-line @typescript-eslint/require-await
  async getFile(): Promise<FakeFile> {
    this.looks++
    if (this.missing) throw Error('A requested file could not be found.')
    const {buffer} = new TextEncoder().encode(this.text)
    return {
      lastModified: this.lastModified,
      size: buffer.byteLength,
      arrayBuffer: async () => await Promise.resolve(buffer)
    }
  }

  // fakes an async API.
  // eslint-disable-next-line @typescript-eslint/require-await
  async isSameEntry(other: unknown): Promise<boolean> {
    return other === this
  }
}
