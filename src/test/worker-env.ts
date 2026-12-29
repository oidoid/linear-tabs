// the whole built worker, src/worker/index.ts and every listener it registers,
// over a fake Chromium, database, and file.
import {winTypes} from '../worker/windows.ts'
import type {FakeWin} from './fake-browser.ts'
import {FakeBrowser} from './fake-browser.ts'
import {FakeChrome} from './fake-chrome.ts'
import {FakeHandle} from './fake-handle.ts'
import {FakeIDB} from './fake-idb.ts'

type Listener = (...args: unknown[]) => unknown

/** a kind of window Linear Tabs ignores (readme: Incognito). */
export type IgnoredKind = 'private' | 'popup' | 'app' | 'devtools'

/**
 * how much faster the worker's clock runs, so a test doesn't sit through its
 * quiet times.
 */
const speedup: number = 50
const timeoutMillis: number = 4_000
/** added to an ignored window's IDs, so one stored anywhere stands out. */
const ignoredIDBase: number = 777_000_000

/** the worker's code, bundled once. */
let code: Promise<string> | undefined

/** a `browser.*` event, which fires only when a test says. */
class FakeEvent {
  readonly listeners: Listener[] = []

  addListener(listener: Listener): void {
    this.listeners.push(listener)
  }
}

export class WorkerEnv {
  /**
   * a worker started over normal windows and an ignored one, both as `.tabs`
   * text, with the normal ones synced.
   */
  static async new(
    text: string,
    kind: IgnoredKind,
    ignoredText: string,
    /** more code to run in the worker, eg a listener with a bug. */
    extraCode: string = ''
  ): Promise<WorkerEnv> {
    const env = new WorkerEnv(text)
    env.openIgnored(kind, ignoredText)
    await env.#run(extraCode)
    return env
  }

  readonly browser: FakeBrowser
  readonly db: FakeIDB = new FakeIDB()
  readonly file: FakeHandle
  /** badge texts, messages to pages, logs, and errors, oldest first. */
  readonly shown: unknown[] = []
  /** each event the worker listens to, by name, eg `tabs.onCreated`. */
  readonly #events: {[name: string]: FakeEvent} = {}
  readonly #chrome: FakeChrome
  /** each event fired so far. */
  readonly #fired: Set<string> = new Set()

  private constructor(text: string) {
    this.browser = FakeBrowser.of(text)
    this.#chrome = new FakeChrome(this.browser)
    this.file = new FakeHandle(text)
    const local = this.db.stores.get('local')!
    local.set('handle', this.file)
    local.set('dontAskBigApplies', true)
  }

  /** opens an ignored window, without its events. */
  openIgnored(kind: IgnoredKind, text: string): FakeWin {
    const {browser} = this
    const known = new Set(browser.wins)
    browser.add(text, kind === 'private')
    const win = browser.wins.find(win => !known.has(win))!
    if (kind !== 'private') win.type = kind
    for (const [id, group] of [...browser.groups])
      if (group.winID === win.id) {
        browser.groups.delete(id)
        browser.groups.set(id + ignoredIDBase, {
          ...group,
          winID: win.id + ignoredIDBase
        })
      }
    win.id += ignoredIDBase
    for (const tab of win.tabs) {
      tab.id += ignoredIDBase
      if (tab.groupID !== -1) tab.groupID += ignoredIDBase
    }
    return win
  }

  /** a window, its tabs, and its tab groups, as Chromium's events give them. */
  async query(winID: number): Promise<{
    win: browser.windows.Window
    tabs: browser.tabs.Tab[]
    groups: {id: number; windowId: number; title: string}[]
  }> {
    const wins = await this.#chrome.windows.getAll({windowTypes: winTypes})
    const win = wins.find(win => win.id === winID)
    if (!win) throw Error(`no window ${winID}`)
    const groups = [...this.browser.groups].flatMap(([id, {title, winID}]) =>
      winID === win.id ? [{id, windowId: winID, title}] : []
    )
    return {win, tabs: win.tabs ?? [], groups}
  }

  /** calls every listener of an event, and waits for any that return work. */
  async fire(name: string, ...args: readonly unknown[]): Promise<void> {
    const ev = this.#events[name]
    if (!ev) throw Error(`no event ${name}`)
    this.#fired.add(name)
    await Promise.all(
      ev.listeners.map(async listener => await listener(...args))
    )
  }

  /** events the worker listens to that never fired. */
  unfired(): string[] {
    return Object.entries(this.#events).flatMap(([name, ev]) =>
      ev.listeners.length && !this.#fired.has(name) ? [name] : []
    )
  }

  /** a stored value. */
  stored(key: string): unknown {
    return (
      this.db.stores.get('local')!.get(key) ??
      this.db.stores.get('session')!.get(key)
    )
  }

  /**
   * opens a tab in the first window and waits for its line in the file, so
   * whatever the worker had queued is done too.
   */
  async syncTab(url: string): Promise<void> {
    const {id: winID} = this.browser.wins[0]!
    const tabID = await this.browser.createTab(winID, url)
    const {tabs} = await this.query(winID)
    const tab = tabs.find(tab => tab.id === tabID)
    await this.fire('tabs.onCreated', tab)
    await this.fire('tabs.onUpdated', tabID, {url}, tab)
    await this.waitFor(() => this.file.text.includes(url), `${url} in the file`)
  }

  async waitFor(isDone: () => boolean, what: string): Promise<void> {
    const startedAt = Date.now()
    while (!isDone()) {
      if (Date.now() - startedAt > timeoutMillis)
        throw Error(`timed out waiting for ${what}`)
      await Bun.sleep(2)
    }
  }

  /**
   * everything the worker ever stored, the keys it used, and all it wrote,
   * backed up, showed, or logged, even if it's gone since, as text.
   */
  trace(): string {
    return JSON.stringify(
      [[...this.db.keys], this.db.puts, this.file.writes, this.shown],
      (_, val: unknown) =>
        val instanceof Map
          ? [...val]
          : val instanceof Error
            ? String(val)
            : val instanceof FakeHandle
              ? val.name
              : val,
      1
    )
  }

  /** unlinks the file, so the worker stops polling. */
  async [Symbol.asyncDispose](): Promise<void> {
    await this.fire('runtime.onMessage', {type: 'Unlink'})
  }

  /** starts the worker over this, with its globals passed in. */
  async #run(extraCode: string): Promise<void> {
    const {shown} = this
    const show =
      (kind: string) =>
      (...args: unknown[]): void =>
        void shown.push([kind, ...args])
    // the ones it uses, so any other it listens to fails here, until a test
    // fires that event too.
    const newEvents = (area: string, names: readonly string[]): object =>
      Object.fromEntries(
        names.map(name => {
          const ev = new FakeEvent()
          this.#events[`${area}.${name}`] = ev
          return [name, ev]
        })
      )
    const {extension, tabGroups, tabs, windows} = this.#chrome
    const globals = {
      browser: {
        extension,
        action: {
          ...newEvents('action', ['onClicked']),
          setBadgeText: show('badge'),
          setBadgeBackgroundColor: () => {}
        },
        runtime: {
          ...newEvents('runtime', ['onInstalled', 'onMessage', 'onStartup']),
          getURL: (path: string) => `chrome-extension://linear-tabs/${path}`,
          openOptionsPage: () => {},
          sendMessage: show('message')
        },
        tabGroups: Object.assign(
          tabGroups,
          newEvents('tabGroups', [
            'onCreated',
            'onMoved',
            'onRemoved',
            'onUpdated'
          ])
        ),
        tabs: Object.assign(
          tabs,
          newEvents('tabs', [
            'onAttached',
            'onCreated',
            'onDetached',
            'onMoved',
            'onRemoved',
            'onReplaced',
            'onUpdated'
          ])
        ),
        windows: Object.assign(
          windows,
          newEvents('windows', ['onCreated', 'onFocusChanged', 'onRemoved']),
          {
            getLastFocused: async () =>
              await Promise.resolve({
                focused: true,
                id: this.browser.wins[0]?.id
              })
          }
        )
      },
      indexedDB: {
        open: () => {
          const req = Object.assign(new EventTarget(), {result: this.db})
          queueMicrotask(() => req.dispatchEvent(new Event('success')))
          return req
        }
      },
      console: {
        debug: show('log'),
        error: show('log'),
        info: show('log'),
        log: show('log'),
        warn: show('log')
      },
      reportError: show('error'),
      Date: {now: () => workerMillis(performance.now())},
      setTimeout: (run: () => void, millis: number) =>
        setTimeout(run, millis / speedup)
    }
    // its globals are arguments, so no two workers, or test files, share any.
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    const run = new Function(
      ...Object.keys(globals),
      `${await (code ??= build())}\n${extraCode}`
    ) as (...args: unknown[]) => void
    run(...Object.values(globals))
    await this.fire('runtime.onInstalled', {reason: 'update'})
    await this.waitFor(
      () => this.stored('urlsByTabID') != null,
      'the first sync'
    )
  }
}

/**
 * the worker's `Date.now()`, whole like the real one: a fraction's digits can
 * look like an ignored window's ID, and whole millis take hours to.
 */
export function workerMillis(millis: number): number {
  return Math.trunc(millis * speedup)
}

async function build(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [`${import.meta.dirname}/../worker/index.ts`],
    target: 'browser',
    format: 'iife'
  })
  return await built.outputs[0]!.text()
}
