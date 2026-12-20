// the sync loop's test world: a fake browser, file, and stores, and steps
// over them.
import {expect} from 'bun:test'
import type {TabStrip} from '../core/model.ts'
import {ChromeStrip} from '../worker/browser-state.ts'
import {hash} from '../worker/file.ts'
import type {Change, Confirmation, Stamp, Status} from '../worker/store.ts'
import type {ConfirmKind, SyncFile} from '../worker/sync.ts'
import {Sync} from '../worker/sync.ts'
import {FakeBrowser} from './fake-browser.ts'
import {FakeChrome} from './fake-chrome.ts'
import {FakeSyncStore} from './fake-sync-store.ts'

/** a backup's Restore, approved on the prompt window it always opens. */
export async function restoreApproved(
  env: Readonly<Env>,
  backupID: number
): Promise<void> {
  await env.sync.restore(backupID)
  const asked = env.asked.at(-1)
  expect(asked?.origin).toMatchObject({type: 'Restore', backupID})
  await env.sync.answerConfirm(asked!.hash, true)
}

/** synced once on its own, then switched to manual sync. */
export async function newManualSyncEnv(
  browserText: string,
  fileText: string = browserText
): Promise<Env> {
  const env = newEnv(browserText, fileText)
  await env.sync.readFromFile('Force')
  env.local.set('manualSyncOnly', true)
  return env
}

/**
 * the owner's editor: focusing it reports Chromium losing focus only when
 * the window manager does; returning reports Chromium's window.
 */
export function newEditor(
  env: Readonly<Env>,
  report: 'Reported' | 'NeverReported'
): {
  focus(): Promise<void>
  save(text: string): void
  returnToChromium(): Promise<void>
} {
  return {
    async focus() {
      if (report === 'Reported') await env.sync.onFocusChanged(-1)
    },
    save(text) {
      // later than any write, as a hand edit is.
      env.file.edit(text, Math.max(Date.now(), env.file.lastModified) + 1_000)
    },
    async returnToChromium() {
      await env.sync.onFocusChanged(env.browser.wins[0]!.id)
    }
  }
}

export type Env = {
  sync: Sync
  browser: FakeBrowser
  file: FakeFile
  asked: Confirmation[]
  /**
   * each ask's kind: Ask, Reask focusing the confirm, or Check leaving focus.
   */
  askKinds: ConfirmKind[]
  backups: string[]
  /** the local store, for settings. */
  local: Map<string, unknown>
  /** the session store, eg for a pending confirm. */
  session: Map<string, unknown>
  /** each `browser.*` call that reached a private window, tab, or group. */
  touched: string[]
  /** the private windows' URLs, in order. */
  privateURLs(): string[]
  /**
   * the browser starting again with this profile; its session store is cleared.
   */
  startBrowser(): Promise<void>
  /**
   * a new worker over the same stores and browser, as after Chrome stops an
   * idle one. its restore settle is instant unless given.
   */
  restartWorker(settleMillis?: number): Sync
  /**
   * closes the prompt window without its listener running yet, as a racing X
   * does.
   */
  closePrompt(): void
  /** reloads the extension, as Update in chrome://extensions does. */
  reload(): Promise<void>
  urls(): string[]
  /** each tab as `[group] url`, or the URL alone outside a group. */
  tabs(): string[]
  /**
   * every untitled tab finishes loading with the title, as onUpdated reports.
   */
  loadTitles(title: string): Promise<void>
  problems(): string[]
  status(): Status | undefined
  /** every status reported, oldest first. */
  reported: Status[]
}

export class FakeFile implements SyncFile {
  readonly name: string = 'linear.tabs'
  text: string
  /** false once Chromium drops the grant, eg on a browser restart. */
  access: boolean = true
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

  // fakes an async API.
  // eslint-disable-next-line @typescript-eslint/require-await
  async hasAccess(): Promise<boolean> {
    return this.access
  }

  // fakes an async API.
  // eslint-disable-next-line @typescript-eslint/require-await
  async readChanged(stamp: Readonly<Stamp> | undefined): Promise<boolean> {
    return (
      stamp?.lastModified !== this.lastModified ||
      stamp.size !== this.text.length
    )
  }

  async readText(): Promise<{text: string; stamp: Stamp}> {
    this.reads++
    const read = {text: this.text, stamp: await this.#stamp()}
    const next = this.#afterReads.shift()
    if (next != null) this.edit(next, this.lastModified + 1)
    return read
  }

  async writeText(text: string): Promise<Stamp> {
    this.writes++
    this.edit(text)
    return await this.#stamp()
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
  await env.sync.onBrowserEvent('Structure')
  await env.sync.flush()
  expect(env.local.has('handle')).toBe(false)
  expect(env.asked.length).toBe(1)
  expect(env.file.text).toBe(fileText)
  expect(env.urls().length).toBe(tabCount)
  expect(env.status()).toStrictEqual({
    filename: undefined,
    lastSyncAt: undefined,
    problems: []
  })
}

export function newEnv(
  browserText: string,
  fileText: string,
  confirm: 'Confirm' | 'NoConfirm' = 'NoConfirm',
  /**
   * a private window's text: syncs then go through ChromeStrip and the
   * `browser.*` calls Chrome sees.
   */
  incognitoText?: string
): Env {
  const browser = FakeBrowser.of(browserText)
  let strip: TabStrip = browser
  let touched: string[] = []
  if (incognitoText != null) {
    browser.add(incognitoText, true)
    const chrome = new FakeChrome(browser)
    ;(globalThis as {browser?: typeof globalThis.browser}).browser = chrome.api
    touched = chrome.touched
    strip = new ChromeStrip()
  }
  const file = new FakeFile(fileText)
  // the prompt window, open once asked until closePrompt().
  let promptOpen = true
  const promptClosed = (): boolean => !promptOpen
  const store = new FakeSyncStore(
    new Map<string, unknown>([
      // stands in for the picked file's handle; Cancel deletes it.
      ['handle', 'picked'],
      ['dontAskBigApplies', confirm === 'NoConfirm']
    ])
  )
  const {local, session, backups} = store
  const asked: Confirmation[] = []
  const askKinds: ConfirmKind[] = []
  let stat: Status | undefined
  const reported: Status[] = []
  const newSync = (settleMillis = 0): Sync =>
    new Sync(
      store,
      strip,
      {
        // fakes an async API.
        // eslint-disable-next-line @typescript-eslint/require-await
        showStatus: async next => {
          stat = next
          reported.push(next)
        },
        askConfirm: async (confirmation, kind) => {
          asked.push(confirmation)
          askKinds.push(kind)
          await Promise.resolve()
          return kind !== 'Ask' && promptClosed() ? 'Closed' : 'Shown'
        }
      },
      // fakes an async API.
      // eslint-disable-next-line @typescript-eslint/require-await
      async () => (local.has('handle') ? file : undefined),
      0,
      settleMillis
    )
  const sync = newSync()
  return {
    sync,
    restartWorker: newSync,
    browser,
    file,
    asked,
    askKinds,
    backups,
    local,
    session,
    touched,
    privateURLs: () =>
      browser.wins.flatMap(win =>
        win.incognito ? win.tabs.map(tab => tab.url) : []
      ),
    closePrompt: () => {
      promptOpen = false
    },
    reload: async () => {
      session.clear()
      await sync.start('Reload', Promise.resolve())
    },
    startBrowser: async () => {
      session.clear()
      await newSync().start('Startup', Promise.resolve())
    },
    reported,
    status: () => stat,
    urls: () => browser.wins.flatMap(win => win.tabs.map(tab => tab.url)),
    tabs: () =>
      browser.wins.flatMap(win =>
        win.tabs.map(tab => {
          const group = browser.groups.get(tab.groupID)
          return group ? `[${group.title}] ${tab.url}` : tab.url
        })
      ),
    loadTitles: async title => {
      for (const win of browser.wins)
        for (const tab of win.tabs) if (!tab.title) tab.title = title
      await sync.onBrowserEvent('Title')
      await sync.flush()
    },
    problems: () =>
      (stat?.problems ?? []).map(problem =>
        problem.type === 'Parse'
          ? `Parse ${problem.line} ${problem.code} ${problem.text}`
          : `Failure ${problem.msg}`
      )
  }
}
