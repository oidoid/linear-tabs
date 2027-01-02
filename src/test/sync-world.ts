// the sync loop over a fake Chromium, file, and clock, with everything that
// makes it run as src/worker/index.ts has it. each call the worker makes to the
// browser, the file, or the store waits its turn, so anything else can happen,
// or the worker stop, just before any of them.
import {jest, spyOn} from 'bun:test'
import type {Tab} from '../core/model.ts'
import {parse} from '../core/parse.ts'
import {isNewTab} from '../core/url.ts'
import {confirmScope} from '../worker/confirm-scope.ts'
import {FocusPoll} from '../worker/focus-poll.ts'
import type {StartKind} from '../worker/start.ts'
import type {Confirmation} from '../worker/store.ts'
import type {Sync} from '../worker/sync.ts'
import {noWinID, settleMillis} from '../worker/sync.ts'
import {winTypes, WinWatch} from '../worker/windows.ts'
import type {FakeWin} from './fake-browser.ts'
import type {FakeFile} from './sync-env.ts'
import {Env} from './sync-env.ts'

type Worker = {sync: Sync; poll: FocusPoll; watch: WinWatch}

/** a worker's call, waiting its turn. */
type Call = {name: string; go: () => void}

type Fns = {[key: string]: (...args: unknown[]) => Promise<unknown>}

/** windows and tab groups, as they were. */
type Strip = {
  wins: FakeWin[]
  groups: Map<number, {title: string; winID: number}>
}

/** the file's lines as an editor moves them about: a tab and its comments. */
export type FileTab = {text: string; notes: string[]}
/** a heading of '' is an unnamed group, and undefined ungrouped tabs. */
export type FileGroup = {heading: string | undefined; tabs: FileTab[]}

/** which one you changed. */
type Side = 'Browser' | 'File'

/** as src/worker/index.ts waits. */
const resumeDelayMillis: number = 500
/** how far the clock moves at once while nothing else happens. */
const tickMillis: number = 100
/** calls in a row with no time passing, before it counts as an endless loop. */
const maxCalls: number = 5_000
/** most tabs a file edit closes without asking (readme: Browser Startup). */
const bigEditTabs: number = 10
/** how long work begun before manual sync, or by a button, may take. */
const answerMillis: number = 5_000

/** kept, since the fake clock replaces it. */
const setRealImmediate: typeof setImmediate = setImmediate
/** the URLs and comments a test types, each only once. */
const tokenPattern: RegExp = /https:\/\/t\d+\/|note\d+/g

export class World {
  /** synced, with both sides holding the text, and a private window open. */
  static async new(text: string, privateText: string): Promise<World> {
    const world = new World(text, privateText)
    try {
      world.message(async sync => await sync.switchFile())
      await world.run(3_000)
    } catch (err) {
      // or later tests would keep the fake clock.
      world[Symbol.dispose]()
      throw err
    }
    return world
  }

  readonly env: Env
  /** rules broken so far. */
  readonly wrongs: string[] = []
  /** every file's text the world has held, this one's last. */
  readonly files: FakeFile[] = []
  /** URLs and comments a question listed as going, which was answered Apply. */
  readonly approved: Set<string> = new Set()
  /** whether Chromium, rather than another app, has focus. */
  isFocused: boolean = true
  /** whether moves are refused, as while you drag a tab. */
  isDragging: boolean = false
  /** the windows a quit closed, until Chromium starts again. */
  quitWins: Strip | undefined
  /**
   * URLs and comments there when both sides had changed, or when something else
   * let one side win, so a backup is enough for these.
   */
  readonly conflicted: Set<string> = new Set()
  /** the layout you made last, unless something else may have changed it. */
  layout: string[] | undefined
  /** whether Cancel, on a question that unlinks the file, was pressed. */
  isCancelled: boolean = false
  /** the side you've changed since they last agreed. */
  #side: Side | undefined
  /** whether both have, or one may win for another reason. */
  #isConflict: boolean = false
  /** the file version that the question last answered Apply was about. */
  #approvedHash: string | undefined
  /** the windows when the worker first read the file's text. */
  #readWins: FakeWin[] = []
  /** how far a new worker is in reading what it missed. */
  #waking: 'Woke' | 'Read' | 'Stored' = 'Stored'
  /** whether windows are closing, which an edit underway may reopen. */
  #isQuitting: boolean = false
  /** how many tabs the worker opened for the file as last read. */
  #opened: number = 0
  /** tabs that an approved question listed closing. */
  readonly #approvedTabIDs: Set<number> = new Set()
  readonly #calls: Call[] = []
  readonly #prevBrowser: typeof globalThis.browser | undefined
  readonly #digest: {mockRestore: () => void}
  #worker: Worker | undefined
  /** whether calls run at once, since a page or you made them. */
  #isDirect: boolean = false
  /** the file as the worker last read it, which it acts on. */
  #readText: string | undefined
  /** a picked file's text, until it's changed or its question is answered. */
  #pickedText: string | undefined
  /** when manual sync last began, or a question was last answered. */
  #answeredAt: number = 0

  private constructor(text: string, privateText: string) {
    // past any real time, so a timer another test file left is only due.
    jest.useFakeTimers({now: 4_000_000_000_000})
    // the real one finishes on another thread, at no set time.
    this.#digest = spyOn(crypto.subtle, 'digest').mockImplementation(
      (async (_: string, bin: Uint8Array) =>
        await Promise.resolve(
          new Bun.CryptoHasher('sha256').update(bin).digest().buffer
        )) as typeof crypto.subtle.digest
    )
    const global = globalThis as {browser?: typeof globalThis.browser}
    this.#prevBrowser = global.browser
    this.env = new Env(text, text, 'Confirm', privateText)
    this.#wrapBrowser()
    this.#wrap(this.env.store, 'store', ['update'], async (_, call) => {
      const ret = await call()
      if (this.#waking === 'Read') this.#waking = 'Stored'
      // at once, since the next sync may replace it.
      const {local, session} = this.env
      if (/private/.test(fmtMaps([local, session])))
        this.wrongs.push('stored a private tab')
      return ret
    })
    this.#wrap(this.env.store, 'store', [
      'getSession',
      'addBackup',
      'newestBackup',
      'queryBackups',
      'clearSession'
    ])
    this.#linkFile(text)
  }

  /** the normal windows. */
  get wins(): FakeWin[] {
    return this.env.browser.wins.filter(win => !win.incognito)
  }

  get question(): Confirmation | undefined {
    return this.env.session.get('pendingConfirm') as Confirmation | undefined
  }

  get isManual(): boolean {
    return this.env.local.get('manualSyncOnly') === true
  }

  /** whether manual sync just began, or a question was just answered. */
  get isAnswering(): boolean {
    return Date.now() - this.#answeredAt <= answerMillis
  }

  /** whether the worker just started, and is reading what it missed. */
  get isWaking(): boolean {
    return this.nextCall != null && this.#waking !== 'Stored'
  }

  /** the next call to the browser, the file, or the store. */
  get nextCall(): string | undefined {
    return this.#calls[0]?.name
  }

  /** each tab's URL as the worker last stored it. */
  get #urlsByTabID(): ReadonlyMap<number, string> | undefined {
    return this.env.session.get('urlsByTabID') as
      ReadonlyMap<number, string> | undefined
  }

  /** runs the worker for a while on its clock. */
  async run(millis: number): Promise<void> {
    const until = Date.now() + millis
    for (let calls = 0; ;) {
      await drain()
      const call = this.#calls.shift()
      if (call) {
        if (++calls > maxCalls) throw Error(`${call.name} called over and over`)
        call.go()
        continue
      }
      if (Date.now() >= until) return
      calls = 0
      jest.advanceTimersByTime(tickMillis)
    }
  }

  /** runs the worker until it has made num more calls and waits on another. */
  async runCalls(num: number): Promise<void> {
    const until = Date.now() + 2_000
    for (;;) {
      await drain()
      const call = this.#calls[0]
      if (call) {
        if (num-- <= 0) return
        this.#calls.shift()
        call.go()
      } else if (Date.now() >= until) return
      else jest.advanceTimersByTime(tickMillis)
    }
  }

  /** Chromium stops the worker where it is. the next event starts another. */
  stop(): void {
    // a tab's new URL it hadn't stored makes that tab look like another.
    const urls = this.#urlsByTabID
    if (
      this.wins.some(win =>
        win.tabs.some(tab => (urls?.get(tab.id) ?? tab.url) !== tab.url)
      )
    )
      this.allowConflict()
    this.#calls.length = 0
    jest.clearAllTimers()
    this.#worker = undefined
  }

  /** the extension reloads, or Chromium starts. */
  restart(kind: StartKind): void {
    // it forgets which tab had each line, so a change before it's read the file
    // counts as one to both.
    this.#onSide('File', this.#isAgreed())
    // its question closes too, which a worker stopped before it clears the
    // session takes for the X.
    this.#cancel()
    this.stop()
    this.env.closePrompt()
    const {sync} = this.#wake()
    this.#fire(
      async () => await sync.start(kind, this.env.store.clearSession(kind))
    )
  }

  /** a page's message. */
  message(work: (sync: Sync) => Promise<void>): void {
    const {sync, poll} = this.#wake()
    this.#fire(async () => {
      try {
        await work(sync)
      } finally {
        void poll.run()
      }
    })
  }

  /** you go to another app, or come back. Chromium may not say so. */
  focus(isFocused: boolean, report: 'Reported' | 'Unreported'): void {
    this.isFocused = isFocused
    if (report === 'Unreported') return
    const {poll} = this.#wake()
    this.#fire(async () => await poll.onFocusEvent(this.#focusedWinID()))
  }

  /** Apply or Cancel on the question waiting. */
  answer(ok: boolean): void {
    const {question} = this
    if (!question) throw Error('no question waits')
    if (ok) this.#approve(question)
    else this.#cancel()
    this.message(async sync => await sync.answer(confirmScope(question), ok))
  }

  /** the X of the question's window. */
  closePrompt(): void {
    this.#cancel()
    const {sync} = this.#wake()
    this.#fire(async () => await this.env.removePrompt(sync))
  }

  /** the options page's manual sync checkbox, checked. */
  startManualSync(): void {
    this.env.local.set('manualSyncOnly', true)
    this.#answeredAt = Date.now()
  }

  /** another file, or the same one again, picked on the options page. */
  pick(text: string): void {
    this.allowConflict()
    this.isCancelled = false
    // an answer about the same text still holds.
    if (text !== this.env.file.text) this.#pickedText = text
    this.#isDirect = true
    void this.env.pick(text)
    this.#isDirect = false
    this.#linkFile(text)
    this.#noteConflict()
    this.#readText = undefined
    this.message(async sync => await sync.switchFile())
  }

  /**
   * changes the browser, as you or a page does, then fires Chromium's events for
   * it. a window in closing says so.
   */
  change(make: () => void, closing?: FakeWin): void {
    const before = copyStrip(this.env.browser)
    const isAgreed = this.#isAgreed()
    this.#changeBrowser(make, closing, () => {
      if (Bun.deepEquals(before, copyStrip(this.env.browser))) return
      this.#onSide('Browser', isAgreed)
      // a worker that never read the browser can't tell which tab changed.
      if (!this.#urlsByTabID) this.allowConflict()
      this.#noteLayout(formatBrowser(this.env.browser))
    })
  }

  /** saves the file by hand. */
  save(text: string): void {
    const isAgreed = this.#isAgreed()
    this.#onSide('File', isAgreed)
    this.env.file.save(text)
    this.#noteConflict()
    this.#noteLayout(text)
  }

  /**
   * once both sides agree, ends any conflict, and returns what was at risk, if
   * anything, which is safe from here.
   */
  settleConflict(): Set<string> {
    if (!this.#isAgreed()) return new Set()
    const ret = new Set([...this.conflicted, ...this.approved])
    this.conflicted.clear()
    this.approved.clear()
    this.#isConflict = false
    this.#side = undefined
    return ret
  }

  /** one side may win from here until they agree, eg a file just picked. */
  allowConflict(): void {
    this.#isConflict = true
    this.#noteConflict()
  }

  /** Chromium crashes, or quits, closing a window at a time. */
  async quit(how: 'Crash' | 'Quit', gapMillis: number): Promise<void> {
    const {browser} = this.env
    const strip: Strip =
      how === 'Crash' ? copyStrip(browser) : {wins: [], groups: new Map()}
    // what the browser hadn't written yet may go, but never the file's.
    if (!this.#isAgreed() && this.#side !== 'File') this.allowConflict()
    // an edit underway may stop anywhere.
    if (!this.#isAgreed()) this.layout = undefined
    this.#isQuitting = true
    if (how === 'Quit')
      // with any the edit being applied opens meanwhile. a private one is last,
      // since the worker ignores it, so the wait for the rest would run out.
      for (;;) {
        const win = this.wins[0] ?? browser.wins[0]
        if (!win) break
        // as it is now, since an edit may have changed it during the quit.
        const {wins, groups} = copyStrip(browser)
        strip.wins.push(wins.find(({id}) => id === win.id)!)
        for (const [id, group] of groups)
          if (group.winID === win.id) strip.groups.set(id, group)
        this.#changeBrowser(() => closeWin(browser, win), win)
        // nothing runs once the last is closed.
        if (browser.wins.length) await this.run(gapMillis)
      }
    this.#isQuitting = false
    this.stop()
    browser.wins = []
    browser.groups.clear()
    // to-do: close it as one of the windows, and tell the worker, once quitting
    // with a question waiting keeps the file linked.
    this.env.closePrompt()
    this.isDragging = false
    this.quitWins = strip
  }

  /** Chromium starts, and restores its last windows, or opens a new one. */
  async startBrowser(how: 'Restore' | 'Blank'): Promise<void> {
    const {quitWins} = this
    if (!quitWins) throw Error("Chromium hasn't quit")
    this.quitWins = undefined
    this.isFocused = true
    const {browser} = this.env
    const wins = quitWins.wins.filter(win => !win.incognito)
    if (how === 'Restore' && wins.length)
      browser.reopen(wins.slice(0, 1), quitWins.groups)
    else void browser.createWin({url: undefined})
    this.restart('Startup')
    if (how === 'Blank') return
    for (const win of wins.slice(1)) {
      await this.run(300)
      this.#changeBrowser(() => browser.reopen([win], quitWins.groups))
    }
  }

  /** whether a URL or comment can be found without the browser or its file. */
  isKept(token: string): boolean {
    return (
      this.approved.has(token) ||
      this.env.backups.some(text => hasToken(text, token)) ||
      this.files.slice(0, -1).some(file => hasToken(file.text, token))
    )
  }

  /** everything kept, asked, written, or shown, as text. */
  trace(): string {
    const {asked, backups, reported} = this.env
    return fmtMaps([asked, backups, reported, this.files])
  }

  [Symbol.dispose](): void {
    this.stop()
    jest.useRealTimers()
    this.#digest.mockRestore()
    const global = globalThis as {browser?: typeof globalThis.browser}
    if (this.#prevBrowser) global.browser = this.#prevBrowser
    else delete global.browser
  }

  /** what you agreed may go: the tabs and lines listed, and their comments. */
  #approve(question: Readonly<Confirmation>): void {
    this.#pickedText = undefined
    this.#answeredAt = Date.now()
    this.#approvedHash = question.hash
    const {type} = question.origin
    if (type !== 'Edit' && type !== 'FirstApply') {
      this.allowConflict()
      for (const text of this.env.backups) this.#addConflicted(text)
    }
    for (const id of question.closingTabIDs) this.#approvedTabIDs.add(id)
    const urls = new Set([
      ...question.lines.flatMap(ln =>
        ln.mark === '-' ? readTokens(ln.text) : []
      ),
      ...this.wins.flatMap(win =>
        win.tabs.flatMap(tab =>
          question.closingTabIDs.includes(tab.id) ? readTokens(tab.url) : []
        )
      )
    ])
    for (const token of urls) this.approved.add(token)
  }

  /** the rules for a change the worker makes, just before it does. */
  #checkChange(name: string, args: readonly unknown[]): void {
    const isBlank = this.#readText?.trim() === ''
    this.#checkManual(name)
    if (this.#readText != null && this.#readText === this.#pickedText)
      this.wrongs.push(`${name} ran for a picked file without asking`)
    // a change meanwhile may leave less to ask about.
    const asks =
      !this.#isConflict &&
      !this.#isQuitting &&
      hashText(this.#readText ?? '') !== this.#approvedHash &&
      !this.#readText?.includes('javascript:')
    if (name === 'windows.create()' && asks)
      this.wrongs.push('opened a window without asking')
    if (name === 'tabs.create()' && ++this.#opened > bigEditTabs && asks)
      this.wrongs.push(`opened ${this.#opened} tabs without asking`)
    if (name !== 'tabs.remove()') return
    const closing = (args[0] as number[]).filter(
      id => !this.#approvedTabIDs.has(id)
    )
    const isReal = this.wins.some(win =>
      win.tabs.some(
        tab => closing.includes(tab.id) && tab.url.startsWith('https:')
      )
    )
    if (closing.length > bigEditTabs || (isBlank && isReal))
      this.wrongs.push(`closed ${closing.length} tabs without asking`)
    const open = new Set(this.wins.flatMap(win => win.tabs.map(tab => tab.id)))
    const closesWin = this.wins.some(
      win =>
        win.tabs.every(tab => closing.includes(tab.id)) &&
        win.tabs.some(tab => tab.url.startsWith('https:')) &&
        // not one whose tabs the edit moved elsewhere.
        this.#readWins
          .find(({id}) => id === win.id)
          ?.tabs.every(tab => closing.includes(tab.id) || !open.has(tab.id))
    )
    if (closesWin && asks) this.wrongs.push('closed a window without asking')
  }

  #addConflicted(text: string): void {
    for (const token of readTokens(text)) this.conflicted.add(token)
  }

  #cancel(): void {
    const type = this.question?.origin.type
    if (type === 'Edit' || type === 'FirstApply') this.isCancelled = true
  }

  #changeBrowser(
    make: () => void,
    closing?: FakeWin,
    onChange: () => void = () => {}
  ): void {
    const before = copyStrip(this.env.browser)
    make()
    onChange()
    this.#report(before, closing)
  }

  /** whether nothing's left to sync, so a change now conflicts with none. */
  #isAgreed(): boolean {
    const {env} = this
    const {file, local} = env
    return (
      !this.nextCall &&
      !this.question &&
      !this.isManual &&
      env.isLinked() &&
      file.access &&
      !file.gone &&
      !env.problems().length &&
      local.get('rawBase') === file.text &&
      Bun.deepEquals(
        readLayout(file.text),
        readLayout(formatBrowser(env.browser))
      )
    )
  }

  /** has every URL and comment either side holds, or held, count as at risk. */
  #noteConflict(): void {
    if (!this.#isConflict) return
    this.layout = undefined
    const {browser, file, local, session} = this.env
    this.#addConflicted(file.text)
    this.#addConflicted(formatBrowser(browser))
    this.#addConflicted(String(local.get('rawBase')))
    this.#addConflicted(fmtMaps(session.get('commentsByTabID') ?? []))
  }

  #noteLayout(text: string): void {
    // one that can't be opened never matches.
    const isOpenable = !text.includes('javascript:')
    this.layout = this.#isConflict || !isOpenable ? undefined : readLayout(text)
  }

  #onSide(side: Side, isAgreed: boolean): void {
    if (isAgreed) {
      this.#side = undefined
      this.#isConflict = false
    }
    // in manual sync, a button decides which side wins.
    if (this.isManual || (this.#side && this.#side !== side))
      this.#isConflict = true
    this.#side = side
    this.#noteConflict()
  }

  #checkManual(name: string): void {
    if (this.isManual && !this.isAnswering)
      this.wrongs.push(`${name} ran by itself in manual sync`)
  }

  #fire(work: () => Promise<unknown>): void {
    void (async () => {
      try {
        await work()
      } catch (err) {
        this.wrongs.push(`threw ${String(err)}`)
      }
    })()
  }

  #focusedWinID(): number {
    return this.isFocused ? (this.wins[0]?.id ?? noWinID) : noWinID
  }

  #linkFile(text: string): void {
    const {file} = this.env
    file.text = text
    this.files.push(file)
    this.#wrap(file, 'file', ['readChanged'])
    this.#wrap(file, 'file', ['hasAccess'], async (_, call) => {
      // to-do: drop once a file picked in manual sync still asks if access is
      // lost before manual sync ends.
      if (!file.access) this.#pickedText = undefined
      return await call()
    })
    this.#wrap(file, 'file', ['writeText'], async (_, call) => {
      this.#pickedText = undefined
      const isBlank = !file.text.trim()
      const stamp = await call()
      // none if it was saved since. a blank file is filled even then.
      if (stamp && !isBlank) this.#checkManual('file.writeText()')
      return stamp
    })
    this.#wrap(file, 'file', ['readText'], async (_, call) => {
      if (this.#waking === 'Woke') this.#waking = 'Read'
      if (this.#readText !== file.text) {
        this.#opened = 0
        this.#readWins = structuredClone(this.wins)
      }
      this.#readText = file.text
      if (this.#readText !== this.#pickedText) this.#pickedText = undefined
      return await call()
    })
  }

  /** fires Chromium's events for whatever changed since. */
  #report(before: Readonly<Strip>, closing: FakeWin | undefined): void {
    const {wins, groups} = this.env.browser
    const {watch} = this.#wake()
    const event = (
      winID: number,
      kind: 'Change' | 'TabCreated' | 'WinClosing'
    ): void => this.#fire(async () => await watch.onWinEvent(winID, kind))
    const old = new Map(before.wins.map(win => [win.id, win]))
    const oldTabs = new Map(
      before.wins.flatMap(win => win.tabs.map(tab => [tab.id, tab] as const))
    )
    for (const win of wins) {
      const {id: winID, incognito = false} = win
      if (!old.has(winID))
        this.#fire(
          async () =>
            await watch.onCreated({id: winID, type: 'normal', incognito})
        )
      for (const tab of win.tabs) {
        const oldTab = oldTabs.get(tab.id)
        if (!oldTab) event(winID, 'TabCreated')
        if (oldTab?.url === tab.url) continue
        const {id, url} = tab
        event(winID, 'Change')
        this.#fire(
          async () =>
            await watch.onTabURL(id, url, {windowId: winID, incognito})
        )
      }
      const oldWin = old.get(winID)
      if (
        oldWin &&
        (!Bun.deepEquals(oldWin.tabs, win.tabs) ||
          !Bun.deepEquals(
            groupsOf(winID, before.groups),
            groupsOf(winID, groups)
          ))
      )
        event(winID, 'Change')
    }
    const winIDs = new Set(wins.map(win => win.id))
    for (const win of before.wins) {
      if (winIDs.has(win.id)) continue
      event(win.id, win.id === closing?.id ? 'WinClosing' : 'Change')
      this.#fire(async () => await watch.onRemoved(win.id))
    }
  }

  /** the worker, or a new one if it was stopped. */
  #wake(): Worker {
    if (this.#worker) return this.#worker
    const sync = this.env.restartWorker(settleMillis)
    const poll = new FocusPoll({
      focusedWinID: async () => await Promise.resolve(this.#focusedWinID()),
      autoSyncFile: async () => await sync.autoSyncFile(),
      onFocusChanged: async winID => await sync.onFocusChanged(winID),
      checkFile: async file => await sync.checkFile(file),
      sleep: async millis =>
        await new Promise(resolve => setTimeout(resolve, millis)),
      reportError: err => this.wrongs.push(`reported ${String(err)}`)
    })
    const watch = new WinWatch({
      getAll: async () =>
        await globalThis.browser.windows.getAll({windowTypes: winTypes}),
      onBrowserEvent: async () => await sync.onBrowserEvent(),
      onTabCreated: () => sync.onTabCreated(),
      onTabURL: async (tabID, url) => await sync.onTabURL(tabID, url),
      onWinClosing: () => sync.onWinClosing(),
      onWinRemoved: async winID => await sync.onWinRemoved(winID)
    })
    setTimeout(
      () =>
        this.#fire(async () => {
          try {
            await sync.resume()
          } finally {
            void poll.run()
          }
        }),
      resumeDelayMillis
    )
    this.#worker = {sync, poll, watch}
    this.#waking = 'Woke'
    return this.#worker
  }

  /** has the worker's calls to obj wait their turn. */
  #wrap(
    obj: object,
    objName: string,
    keys: readonly string[],
    make: (
      name: string,
      call: () => Promise<unknown>,
      args: readonly unknown[]
    ) => Promise<unknown> = async (_, call) => await call()
  ): void {
    const fns = obj as Fns
    for (const key of keys) {
      const fn = fns[key]!.bind(obj)
      const name = `${objName}.${key}()`
      fns[key] = async (...args) => {
        if (this.#isDirect) return await fn(...args)
        await new Promise<void>(go => this.#calls.push({name, go}))
        return await make(name, async () => await fn(...args), args)
      }
    }
  }

  #wrapBrowser(): void {
    const {browser: fake} = this.env
    const {extension, tabGroups, tabs, windows} = globalThis.browser
    this.#wrap(extension, 'extension', ['isAllowedFileSchemeAccess'])
    this.#wrap(windows, 'windows', ['getAll'])
    this.#wrap(tabGroups, 'tabGroups', ['query'])
    this.#wrap(tabs, 'tabs', ['get', 'query'])
    const change = async (
      name: string,
      call: () => Promise<unknown>,
      args: readonly unknown[]
    ): Promise<unknown> => {
      if (this.isDragging && !name.endsWith('.create()'))
        throw Error(
          'Tabs cannot be edited right now (user may be dragging a tab).'
        )
      const {url} = (args[0] ?? {}) as {url?: string}
      if (url?.startsWith('javascript:')) throw Error(`can't open ${url}`)
      this.#checkChange(name, args)
      const before = copyStrip(fake)
      try {
        return await call()
      } finally {
        this.#report(before, undefined)
      }
    }
    this.#wrap(windows, 'windows', ['create'], change)
    this.#wrap(tabGroups, 'tabGroups', ['move', 'update'], change)
    this.#wrap(
      tabs,
      'tabs',
      ['create', 'update', 'move', 'group', 'ungroup', 'remove'],
      change
    )
  }
}

export function closeWin(browser: Env['browser'], win: FakeWin): void {
  void browser.closeTabs(win.tabs.map(tab => tab.id))
}

/** the browser's windows as the file would have them. */
export function formatBrowser(browser: Env['browser']): string {
  const {groups, wins} = browser
  return formatFile(
    wins
      .filter(win => !win.incognito)
      .map(win => {
        const ret: (FileGroup & {id: unknown})[] = []
        for (const tab of win.tabs) {
          const id = tab.pinned ? 'pin' : tab.groupID
          const line = {text: tab.url, notes: []}
          if (ret.at(-1)?.id === id) ret.at(-1)!.tabs.push(line)
          else {
            const title = groups.get(tab.groupID)?.title
            const heading = tab.pinned
              ? 'pin'
              : title === 'pin'
                ? '\\pin'
                : title
            ret.push({id, heading, tabs: [line]})
          }
        }
        return ret
      })
  )
}

export function formatFile(wins: readonly (readonly FileGroup[])[]): string {
  let text = ''
  for (const win of wins) {
    const groups = win.filter(group => group.tabs.length)
    if (groups.length && text) text += '\n'
    for (const [i, {heading, tabs}] of groups.entries()) {
      if (heading) text += `${heading}\n`
      else if (heading === '' && (i || text)) text += '\n'
      const indent = heading == null ? '' : '  '
      for (const tab of tabs)
        text += [tab.text, ...tab.notes.map(note => `  ${note}`)]
          .map(ln => `${indent}${ln}\n`)
          .join('')
    }
  }
  return text
}

/** each URL and comment in text that the world tells apart. */
export function readTokens(text: string): string[] {
  return text.match(tokenPattern) ?? []
}

/** each window's tabs and groups in order, whatever order the windows are. */
export function readLayout(text: string): string[] | undefined {
  const result = parse(text)
  if (result.type === 'Failed') return
  return result.wins
    .map(win =>
      win.nodes
        .map(node =>
          node.type === 'Tab'
            ? readURL(node)
            : `${node.pinned ? 'pinned' : JSON.stringify(node.name)}[${node.tabs.map(readURL).join(' ')}]`
        )
        .join(' ')
    )
    .toSorted()
}

function copyStrip(strip: Readonly<Strip>): Strip {
  return structuredClone({wins: strip.wins, groups: strip.groups})
}

/** lets everything but the worker's next call, or a timer, finish. */
async function drain(): Promise<void> {
  await new Promise(resolve => setRealImmediate(resolve))
}

function fmtMaps(val: unknown): string {
  return JSON.stringify(val, (_, val: unknown) =>
    val instanceof Map ? [...val] : val
  )
}

function groupsOf(
  winID: number,
  groups: ReadonlyMap<number, {title: string; winID: number}>
): (readonly [id: number, title: string])[] {
  return [...groups].flatMap(([id, group]) =>
    group.winID === winID ? [[id, group.title] as const] : []
  )
}

/** whole, since `note1` is in `note12`. */
function hasToken(text: string, token: string): boolean {
  return readTokens(text).includes(token)
}

function hashText(text: string): string {
  return new Bun.CryptoHasher('sha256').update(text).digest('hex')
}

/** any new tab page is the same one. */
function readURL(tab: Readonly<Tab>): string {
  return isNewTab(tab.url) ? 'new tab' : tab.url
}
