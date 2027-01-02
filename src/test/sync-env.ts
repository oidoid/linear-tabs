// the sync loop's test world: a fake browser, file, and stores, and steps
// over them.
import {expect} from 'bun:test'
import type {TabStrip} from '../core/model.ts'
import {ChromeStrip} from '../worker/browser-state.ts'
import {confirmScope} from '../worker/confirm-scope.ts'
import type {Reask} from '../worker/decide.ts'
import {hash} from '../worker/file.ts'
import {FocusPoll} from '../worker/focus-poll.ts'
import type {Change, Confirmation, Stamp, Status} from '../worker/store.ts'
import type {SyncFile} from '../worker/sync.ts'
import {noWinID, Sync} from '../worker/sync.ts'
import {tabs} from './examples.ts'
import type {FakeWin} from './fake-browser.ts'
import {FakeBrowser} from './fake-browser.ts'
import {FakeChrome} from './fake-chrome.ts'
import {FakeSyncStore} from './fake-sync-store.ts'
import type {FocusReport} from './focus-report.ts'

/** a backup's Restore, approved on the prompt window it always opens. */
export async function restoreApproved(
  env: Readonly<Env>,
  backupID: number
): Promise<void> {
  await env.sync.restore(backupID)
  const asked = env.asked.at(-1)
  expect(asked?.origin).toMatchObject({type: 'Restore', backupID})
  await env.answer(-1, true)
}

/** a Restore's question waiting: a stays, b closes, and c opens. */
export async function newRestoreEnv(): Promise<Env> {
  const text = tabs`
    https://a/ A
    https://b/ B
    `
  const env = new Env(text, text)
  await env.sync.readFromFile('Force')
  env.backups.push(tabs`
    https://a/ A
    https://c/ C
    `)
  await env.sync.restore(0)
  return env
}

/** three tabs, and a blank file picked whose first write failed. */
export async function newFailedFillEnv(
  fileText: string,
  manualSyncOnly: boolean = false
): Promise<Env> {
  const env = new Env(
    tabs`
      https://a/ A
      https://b/ B
      https://c/ C
      `,
    fileText
  )
  env.local.set('manualSyncOnly', manualSyncOnly)
  const writeText = env.file.writeText.bind(env.file)
  env.file.writeText = async () => {
    env.file.writeText = writeText
    return await Promise.reject(Error('disk full'))
  }
  await env.sync.switchFile()
  expect(env.problems()).toStrictEqual(['Failure disk full'])
  expect(env.file.text).toBe(fileText)
  return env
}

/**
 * a browser start's question waiting to close 11 tabs, then 3 closed by hand,
 * so the rest are under the limit to ask.
 */
export async function newShrunkStartEnv(): Promise<{env: Env; win: FakeWin}> {
  const text = Array.from({length: 12}, (_, i) => `https://t${i}/ T\n`).join('')
  const env = new Env(text, text, 'Confirm')
  await env.sync.readFromFile('Force')
  env.file.edit('https://t0/ T\n', Date.now() + 1_000)
  await env.startBrowser()
  const win = env.browser.wins[0]!
  await env.browser.closeTabs(win.tabs.slice(1, 4).map(tab => tab.id))
  return {env, win}
}

/** a browser and a file that hold the same text, already synced. */
export async function newSyncedEnv(
  text: string,
  confirm?: 'Confirm' | 'NoConfirm'
): Promise<Env> {
  const env = new Env(text, text, confirm)
  await env.sync.readFromFile('Force')
  return env
}

/** synced once on its own, then switched to manual sync. */
export async function newManualSyncEnv(
  browserText: string,
  fileText: string = browserText
): Promise<Env> {
  const env = new Env(browserText, fileText)
  await env.sync.readFromFile('Force')
  env.local.set('manualSyncOnly', true)
  return env
}

/**
 * the owner's editor: Chromium reports leaving for it and coming back as
 * report says, and the poll sees both either way.
 */
export function newEditor(
  env: Env,
  report: FocusReport
): {
  focus(): Promise<void>
  save(text: string): void
  returnToChromium(): Promise<void>
} {
  return {
    async focus() {
      await env.focus(
        noWinID,
        report === 'Reported' ? 'Reported' : 'Unreported'
      )
    },
    save(text) {
      env.file.save(text)
    },
    async returnToChromium() {
      await env.focus(
        env.browser.wins[0]!.id,
        report === 'Unreported' ? 'Unreported' : 'Reported'
      )
    }
  }
}

export class FakeFile implements SyncFile {
  readonly name: string = 'linear.tabs'
  text: string
  /** false once Chromium drops the grant, eg on a browser restart. */
  access: boolean = true
  /** true once the file is moved or deleted: every read or write throws. */
  gone: boolean = false
  lastModified: number = 0
  /** how many times Linear Tabs wrote the file. */
  writes: number = 0
  /** how many times Linear Tabs read the file's text, past the stat. */
  reads: number = 0

  constructor(text: string) {
    this.text = text
  }

  /**
   * texts the file becomes after each read, eg an editor's save in two writes.
   */
  readonly #afterReads: string[] = []

  /** the next read sees the current text, and the file then becomes text. */
  editAfterRead(text: string): void {
    this.#afterReads.push(text)
  }

  edit(text: string, at: number = Date.now()): void {
    this.text = text
    this.lastModified = at
  }

  /** an editor's save, later than any write, as a hand edit is. */
  save(text: string): void {
    this.edit(text, Math.max(Date.now(), this.lastModified) + 1_000)
  }

  // fakes an async API.
  // eslint-disable-next-line @typescript-eslint/require-await
  async hasAccess(): Promise<boolean> {
    return this.access
  }

  // fakes an async API.
  // eslint-disable-next-line @typescript-eslint/require-await
  async readChanged(stamp: Readonly<Stamp> | undefined): Promise<boolean> {
    return this.#isChanged(stamp)
  }

  async readText(): Promise<{text: string; stamp: Stamp}> {
    this.#throwIfGone()
    this.reads++
    const read = {text: this.text, stamp: await this.#stamp()}
    const next = this.#afterReads.shift()
    if (next != null) this.edit(next, this.lastModified + 1)
    return read
  }

  async writeText(
    text: string,
    over: Readonly<Stamp>
  ): Promise<Stamp | undefined> {
    if (this.#isChanged(over)) return
    this.writes++
    this.edit(text)
    return await this.#stamp()
  }

  #isChanged(stamp: Readonly<Stamp> | undefined): boolean {
    this.#throwIfGone()
    return (
      stamp?.lastModified !== this.lastModified ||
      stamp.size !== this.text.length
    )
  }

  /** as `getFile()` throws for a handle whose file is gone. */
  #throwIfGone(): void {
    if (this.gone)
      throw new DOMException(
        'A requested file could not be found.',
        'NotFoundError'
      )
  }

  async #stamp(): Promise<Stamp> {
    return {
      lastModified: this.lastModified,
      size: this.text.length,
      hash: await hash(this.text)
    }
  }
}

/** each side's tab and window counts, or undefined when it doesn't ask. */
export function sides(confirmation: Readonly<Confirmation>): {
  closing: [number, number] | undefined
  opening: [number, number] | undefined
} {
  return {
    closing: confirmation.closing && [
      confirmation.closing.tabs,
      confirmation.closing.wins
    ],
    opening: confirmation.opening && [
      confirmation.opening.tabs,
      confirmation.opening.wins
    ]
  }
}

/** a confirmation side's counts and its list as text. */
export function side(
  change: Readonly<Change> | undefined
): {tabs: number; wins: number} | undefined {
  return change && {tabs: change.tabs, wins: change.wins}
}

/**
 * after a cancel: the file is forgotten, a later read does nothing, and the
 * browser and file stay as they were.
 */
export async function expectUnlinked(
  env: Readonly<Env>,
  fileText: string,
  tabCount: number
): Promise<void> {
  await env.sync.readFromFile('Force')
  await env.sync.onBrowserEvent()
  await env.sync.flush()
  expect(env.local.has('handle')).toBe(false)
  expect(env.local.has('rawBase')).toBe(false)
  expect(env.asked.length).toBe(1)
  expect(env.file.text).toBe(fileText)
  expect(env.urls().length).toBe(tabCount)
  expect(env.status()).toStrictEqual({
    filename: undefined,
    lastSyncAt: undefined,
    problems: []
  })
}

/** a sync world: a fake browser, file, and stores, and a worker over them. */
export class Env {
  readonly sync: Sync
  /** the stores, eg to make a write fail. */
  readonly store: FakeSyncStore
  readonly browser: FakeBrowser
  /** the linked file, which `pick()` replaces. */
  file: FakeFile
  /** each question the prompt window showed, oldest first. */
  readonly asked: Confirmation[] = []
  /**
   * each time the prompt window opened, or showed again, brought forward or
   * not.
   */
  readonly prompts: ('Open' | Reask)[] = []
  /** whether a question waited when open pages last read it. */
  pagesWait: boolean = false
  /** how many prompt windows fail to open, as when `windows.create()` throws. */
  failedOpens: number = 0
  readonly backups: string[]
  /** the local store, for settings. */
  readonly local: Map<string, unknown>
  /** the session store, eg for a pending confirm. */
  readonly session: Map<string, unknown>
  /** each `browser.*` call that reached a private window, tab, or tab group. */
  readonly touched: string[] = []
  /** every status reported, oldest first. */
  readonly reported: (Status | undefined)[] = []
  /**
   * the window `getLastFocused()` reports focused, or -1 for another app:
   * what the poll sees, whatever Chromium reports.
   */
  focusedWinID: number
  /** the worker's focus poll, which a test runs a poll at a time. */
  readonly poll: FocusPoll
  readonly #strip: TabStrip
  /** the last prompt window opened, which may have closed since. */
  #promptWinID: number = 1_000
  /** whether that window is still open. */
  #promptOpen: boolean = false
  #stat: Status | undefined

  constructor(
    browserText: string,
    fileText: string,
    confirm: 'Confirm' | 'NoConfirm' = 'NoConfirm',
    /**
     * a private window's text: syncs then go through ChromeStrip and the
     * `browser.*` calls Chromium sees.
     */
    incognitoText?: string
  ) {
    this.browser = FakeBrowser.of(browserText)
    this.#strip = this.browser
    if (incognitoText != null) {
      this.browser.add(incognitoText, true)
      const chrome = new FakeChrome(this.browser)
      ;(globalThis as {browser?: typeof globalThis.browser}).browser =
        chrome.api
      this.touched = chrome.touched
      this.#strip = new ChromeStrip()
    }
    this.file = new FakeFile(fileText)
    this.store = new FakeSyncStore(
      new Map<string, unknown>([
        // stands in for the picked file's handle; Cancel deletes it.
        ['handle', 'picked'],
        ['dontAskBigApplies', confirm === 'NoConfirm']
      ])
    )
    this.local = this.store.local
    this.session = this.store.session
    this.backups = this.store.backups
    this.sync = this.restartWorker()
    this.focusedWinID = this.browser.wins[0]?.id ?? noWinID
    this.poll = new FocusPoll({
      focusedWinID: async () => await Promise.resolve(this.focusedWinID),
      autoSyncFile: async () => await this.sync.autoSyncFile(),
      onFocusChanged: async winID => await this.sync.onFocusChanged(winID),
      checkFile: async file => await this.sync.checkFile(file),
      sleep: async () => await Promise.resolve(),
      reportError: err => {
        throw err
      }
    })
  }

  /**
   * the options page linking another file, before it tells the worker with
   * `switchFile()`. returns the last file.
   */
  async pick(text: string): Promise<FakeFile> {
    const prev = this.file
    this.file = new FakeFile(text)
    this.file.edit(text, prev.lastModified + 1)
    await this.store.linkFile('picked')
    return prev
  }

  /** a tab opens in the first window, as Chromium reports it. */
  async open(url: string): Promise<void> {
    await this.browser.createTab(this.browser.wins[0]!.id, url)
    await this.sync.onBrowserEvent()
  }

  /**
   * focus moves to the window, or -1 for another app, with the poll running
   * before and after, as it does every second. Chromium reports the
   * change only when Reported.
   */
  async focus(winID: number, report: 'Reported' | 'Unreported'): Promise<void> {
    await this.poll.tick()
    this.focusedWinID = winID
    if (report === 'Reported') await this.poll.onFocusEvent(winID)
    await this.poll.tick()
  }

  /** the private windows' URLs, in order. */
  privateURLs(): string[] {
    return this.browser.wins.flatMap(win =>
      win.incognito ? win.tabs.map(tab => tab.url) : []
    )
  }

  /**
   * the browser starting again with this profile; its session store is cleared.
   */
  async startBrowser(): Promise<void> {
    this.session.clear()
    await this.restartWorker().start('Startup', Promise.resolve())
  }

  /**
   * a new worker over the same stores and browser, as after Chromium stops an
   * idle one. its restore settle is instant unless given.
   */
  restartWorker(settleMillis: number = 0): Sync {
    return new Sync(
      this.store,
      this.#strip,
      {
        // fakes an async API.
        // eslint-disable-next-line @typescript-eslint/require-await
        showStatus: async next => {
          this.#stat = next
          this.reported.push(next)
        },
        openPrompt: async () => {
          await Promise.resolve()
          if (this.failedOpens > 0) {
            this.failedOpens--
            throw Error('no window')
          }
          this.#promptOpen = true
          this.#showPrompt('Open')
          return ++this.#promptWinID
        },
        showPrompt: async (winID, reask) => {
          await Promise.resolve()
          if (!this.#promptOpen || winID !== this.#promptWinID) return false
          this.#showPrompt(reask)
          return true
        },
        // fakes an async API.
        // eslint-disable-next-line @typescript-eslint/require-await
        refreshPages: async () => {
          this.pagesWait = this.session.has('pendingConfirm')
          // the prompt page closes its window.
          if (!this.pagesWait) this.#promptOpen = false
        }
      },
      // fakes an async API.
      // eslint-disable-next-line @typescript-eslint/require-await
      async () => (this.local.has('handle') ? this.file : undefined),
      0,
      settleMillis
    )
  }

  /**
   * the prompt page's Apply or Cancel on a question it showed, `asked.at(i)`,
   * named by its key as the page sends it, eg to a worker restarted since.
   */
  async answer(
    i: number,
    ok: boolean,
    worker: Sync = this.sync
  ): Promise<void> {
    const asked = this.asked.at(i)
    if (!asked) throw Error(`no question ${i} asked`)
    await worker.answer(confirmScope(asked), ok)
  }

  /**
   * closes the prompt window without its listener running yet, as a racing X
   * does.
   */
  closePrompt(): void {
    this.#promptOpen = false
  }

  /**
   * the prompt window's X, as its listener reports it: closes the window, if
   * closePrompt() didn't, and tells the worker, eg one restarted since it
   * opened. returns whether the worker took it for the prompt window.
   */
  async removePrompt(worker: Sync = this.sync): Promise<boolean> {
    this.closePrompt()
    return await worker.onWinRemoved(this.#promptWinID)
  }

  /** reloads the extension, as Update in chrome://extensions does. */
  async reload(): Promise<void> {
    this.session.clear()
    await this.sync.start('Reload', Promise.resolve())
  }

  urls(): string[] {
    return this.browser.wins.flatMap(win => win.tabs.map(tab => tab.url))
  }

  /** each tab as `[group] url`, or the URL alone outside a group. */
  tabs(): string[] {
    return this.browser.wins.flatMap(win =>
      win.tabs.map(tab => {
        const group = this.browser.groups.get(tab.groupID)
        return group ? `[${group.title}] ${tab.url}` : tab.url
      })
    )
  }

  /**
   * every untitled tab finishes loading with the title, as onUpdated reports.
   */
  async loadTitles(title: string): Promise<void> {
    for (const win of this.browser.wins)
      for (const tab of win.tabs) if (!tab.title) tab.title = title
    await this.sync.onBrowserEvent()
    await this.sync.flush()
  }

  /** whether the prompt window is open. */
  isPromptOpen(): boolean {
    return this.#promptOpen
  }

  /** whether a file is linked, which Cancel and Unlink File end. */
  isLinked(): boolean {
    return this.local.has('handle')
  }

  problems(): string[] {
    return (this.#stat?.problems ?? []).map(problem =>
      problem.type === 'Parse'
        ? `Parse ${problem.line} ${problem.code} ${problem.text}`
        : `Failure ${problem.msg}`
    )
  }

  status(): Status | undefined {
    return this.#stat
  }

  /** the prompt window shows the pending question, as its page reads it. */
  #showPrompt(how: 'Open' | Reask): void {
    this.asked.push(this.session.get('pendingConfirm') as Confirmation)
    this.prompts.push(how)
  }
}
