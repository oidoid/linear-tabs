import {isSameTabs} from '../core/diff.ts'
import {apply} from '../core/execute.ts'
import type {TabStrip} from '../core/model.ts'
import {parseURL} from '../core/url.ts'
import {ClosedComments} from './closed-comments.ts'
import type {
  Apply,
  Effect,
  Job,
  Look,
  LookAt,
  Reask,
  SyncEvent
} from './decide.ts'
import {
  cancelUnlinks,
  decide,
  isAuto,
  isNewBrowser,
  isNewPick,
  manualReadOrigin,
  maxRefusals
} from './decide.ts'
import type {FileRead} from './file.ts'
import type {StartKind} from './start.ts'
import type {Stamp, Status, Store, StoredValues} from './store.ts'
import {Throttle} from './throttle.ts'

/** the synced file, over a `FileSystemFileHandle` at runtime. */
export type SyncFile = {
  name: string
  hasAccess(): Promise<boolean>
  /** a cheap stat: whether the file may differ from the stamp. */
  readChanged(stamp: Stamp | undefined): Promise<boolean>
  readText(): Promise<FileRead>
  /** replaces the version over stamps, or nothing if another was saved since. */
  writeText(text: string, over: Stamp): Promise<Stamp | undefined>
}

export type SyncStore = Pick<
  Store,
  | 'update'
  | 'getSession'
  | 'addBackup'
  | 'newestBackup'
  | 'queryBackups'
  | 'clearBackups'
>

/** badge, open pages, and the prompt window, which shows the pending question. */
export type SyncUI = {
  /** on the badge. none for an error that can't be stored. */
  showStatus(stat: Status | undefined): Promise<void>
  /** opens a prompt window, and returns its ID. */
  openPrompt(): Promise<number | undefined>
  /**
   * shows the prompt window again, brought forward or left where it is; false
   * when it's gone, eg closed by its X.
   */
  showPrompt(winID: number, reask: Reask): Promise<boolean>
  /** has open pages read what's stored again. */
  refreshPages(): Promise<void>
}

/** how long after restore's last new tab to sync; ten times that at most. */
export const settleMillis: number = 1_000
/**
 * how long to wait before re-reading a file that doesn't parse: many editors
 * save by truncating and then writing, so a read between sees a broken file.
 */
export const parseRecheckMillis: number = 300

export const noWinID: typeof chrome.windows.WINDOW_ID_NONE = -1

/** what no page shows, since every navigation changes it. */
const tabKeys: ReadonlySet<keyof StoredValues> = new Set([
  'commentsByTabID',
  'gapsByWinID',
  'urlsByTabID'
])

/**
 * runs what `decide()` says, one event at a time: stores the decision, does its
 * one effect, and decides again on what came of it. each decision is stored
 * whole before its effect begins, so a worker can stop anywhere, and the next
 * only has to look again.
 */
export class Sync {
  readonly #store: SyncStore
  readonly #strip: TabStrip
  readonly #ui: SyncUI
  readonly #openFile: () => Promise<SyncFile | undefined>
  readonly #recheckMillis: number
  readonly #settleMillis: number
  readonly #lock: Lock = new Lock()
  /** when browser changes are written. */
  readonly #throttle: Throttle
  /** in memory only, never stored. */
  #closedComments: ClosedComments = new ClosedComments()
  /** the file last looked at, so a write goes to the one decided on. */
  #file: SyncFile | undefined
  /** the focused window, or -1 for none; undefined until an event says. */
  #focusedWinID: number | undefined
  /** whether this worker has asked if it's another browser than the last's. */
  #hasMetBrowser: boolean = false
  /** the job to run once no window is closing, if it's more than a Change. */
  #heldJob: Job | undefined
  /**
   * whether the badge shows an error that couldn't be stored. undefined until
   * this worker's first sync, since the last one may have left it.
   */
  #isUnstored: boolean | undefined
  /**
   * a start waits for Chromium to restore its tabs, then syncs. until then,
   * nothing syncs on its own, so a half-restored browser never overwrites the
   * file.
   */
  #isStarting: boolean = false
  /** the last tab's, or this worker's start, since it may have missed some. */
  #lastCreatedAt: number = Date.now()
  /**
   * the stored stamp as last read, so a poll of an unchanged file reads no
   * store. a page changes it only by picking a file, and says so.
   */
  #stamp: {val: Stamp | undefined} | undefined

  constructor(
    store: SyncStore,
    strip: Readonly<TabStrip>,
    ui: Readonly<SyncUI>,
    openFile: () => Promise<SyncFile | undefined>,
    recheckMillis: number = parseRecheckMillis,
    /** short in tests, so they don't wait for a real restore. */
    restoreSettleMillis: number = settleMillis
  ) {
    this.#store = store
    this.#strip = strip
    this.#ui = ui
    this.#openFile = openFile
    this.#recheckMillis = recheckMillis
    this.#settleMillis = restoreSettleMillis
    this.#throttle = new Throttle(async () => await this.flush())
  }

  /** file to browser if the file changed, or always when forced. */
  async readFromFile(
    force: 'Force' | 'IfChanged',
    reask: 'Focus' | 'Check' = 'Focus'
  ): Promise<void> {
    await this.#begin({
      type: force === 'Force' ? 'Start' : reask === 'Focus' ? 'Return' : 'Check'
    })
  }

  /** Read File…, in manual sync: makes the browser match the file. */
  async read(): Promise<void> {
    await this.#begin({type: 'Read'})
  }

  /** Write File…, in manual sync: writes the browser to the file. */
  async write(): Promise<void> {
    await this.#begin({type: 'Write'})
  }

  /**
   * turning off manual sync: the file wins, so this asks when the browser would
   * change, and the setting turns off only once it's applied; Cancel keeps
   * manual sync on. with no file linked, it just turns off, and without access
   * to it, stays on.
   */
  async endManualSync(): Promise<void> {
    await this.#begin({type: 'EndManualSync'})
  }

  /** Unlink File: forgets the file, which stays, as do its backups. */
  async unlinkFile(): Promise<void> {
    await this.#run({type: 'Unlink'})
  }

  /**
   * Open File…'s regained access: merges, as a reload does, so browser and
   * file changes since access was lost both count. lost since the browser
   * started, it's a browser start. in manual sync, only matches comments again.
   */
  async regranted(): Promise<void> {
    await this.#begin({type: 'Start'})
  }

  /** a page linked a file, picked or created. */
  async switchFile(): Promise<void> {
    await this.#run({type: 'Pick'})
  }

  /** a backup's Restore…: makes the file, then the browser, match it. */
  async restore(backupID: number): Promise<void> {
    await this.#begin({type: 'Restore', backupID})
  }

  /** Clear Backups…: deletes them all. */
  async clearBackups(): Promise<void> {
    await this.#begin({type: 'ClearBackups'})
  }

  /** the prompt page's Apply or Cancel, naming the question it showed. */
  async answer(key: string, ok: boolean): Promise<void> {
    await this.#run({type: 'Answer', key, ok})
  }

  /**
   * the options page's Show Question: brings the waiting question's window
   * forward, or opens another if it's gone, so the question can always be
   * answered. with none waiting, has the page catch up.
   */
  async showQuestion(): Promise<void> {
    await this.#run({type: 'ShowQuestion'})
    await this.#ui.refreshPages()
  }

  /**
   * a window closed: the prompt window's X cancels its question, even for a
   * worker that never saw it open. returns whether it was the prompt window.
   */
  async onWinRemoved(winID: number): Promise<boolean> {
    // a store read, not the lock, for each window closing.
    if ((await this.#store.getSession('promptWinID')) !== winID) return false
    // quitting closes it too, which isn't its X. the worker stops before this
    // ends, and the next start asks again.
    const waiting = await this.#store.getSession('pendingConfirm')
    if (waiting && cancelUnlinks(waiting.origin))
      await this.#throttle.waitForHold()
    await this.#run({type: 'WinRemoved', winID})
    return true
  }

  /** a browser change. */
  async onBrowserEvent(): Promise<void> {
    await this.#throttle.onChange()
  }

  /**
   * a tab's new URL, saved at once, since a worker stopped before writing it
   * would otherwise see the tab as another at resume().
   */
  async onTabURL(tabID: number, url: string): Promise<void> {
    const parsed = parseURL(url)
    if (parsed != null) await this.#run({type: 'TabURL', tabID, url: parsed})
  }

  onTabCreated(): void {
    this.#lastCreatedAt = Date.now()
  }

  /**
   * a window is closing, maybe since Chromium is quitting: until none has for a
   * while, nothing syncs on its own, so the file keeps the window's lines if the
   * rest close too.
   */
  onWinClosing(): void {
    this.#throttle.onWinClosing()
  }

  /**
   * losing focus writes now; any window gaining it checks the file, even one
   * focused already, as when an event trails the poll that saw the change
   * (see `FocusPoll`), or another Chromium window's. the check is a stat
   * unless the file changed (readme: File Access).
   */
  async onFocusChanged(winID: number): Promise<void> {
    const prev = this.#focusedWinID
    this.#focusedWinID = winID
    if (winID === noWinID) return await this.#throttle.onFocusLost()
    // a pending confirm is brought back on returning from another app, but
    // not on moving between Chromium windows, as showing a closing line does.
    const isReturn = prev == null || prev === noWinID
    await this.#begin({type: isReturn ? 'Return' : 'Check'})
  }

  /**
   * the file sync runs on by itself now, which `FocusPoll` polls with: linked
   * and allowed, outside manual sync unless a file was just picked or a question
   * about reading the file waits, whose list `checkFile()` keeps current. lost
   * access is reported, as a read would, since nothing may read again until Open
   * File….
   */
  async autoSyncFile(): Promise<SyncFile | undefined> {
    let state
    try {
      state = (await this.#store.update(vals => ({state: vals}))).state
    } catch (err) {
      await this.#showUnstored()
      throw err
    }
    this.#stamp = {val: state.stamp}
    // the store works again, so this tries what failed.
    if (this.#isUnstored) await this.flush()
    if (state.manualSyncOnly && !manualReadOrigin(state) && !isNewPick(state))
      return
    const file = await this.#openFile()
    if (!file || (await file.hasAccess())) return file
    await this.#begin({type: 'Check'})
    return undefined
  }

  /**
   * reads the file if a save landed since the last sync, as `FocusPoll` asks
   * while Chromium has focus, with the file `autoSyncFile()` just found: a
   * stat and no store reads or writes unless it changed.
   */
  async checkFile(file: Readonly<SyncFile>): Promise<void> {
    // 'Check', since a pending question already shows: polls don't focus it.
    if (!this.#stamp || (await readChangedQuietly(file, this.#stamp.val)))
      await this.#begin({type: 'Check'})
  }

  /**
   * the worker's first run, once Chromium's restore settles. a browser start
   * forgets the last browser, so the file wins if it changed since the last sync,
   * and the browser if not. a reload merges; one Chromium reports beside its own
   * start is that start.
   */
  async start(kind: StartKind, cleared: Promise<void>): Promise<void> {
    const isFirst = !this.#isStarting
    // from the first moment, before any await.
    this.#isStarting = true
    this.#lastCreatedAt = Date.now()
    try {
      await cleared
      // before the wait, so whatever syncs first knows it's a browser start, eg
      // the next worker if this one is stopped.
      if (kind === 'Startup') await this.#run({type: 'Startup'})
      // a page restored with the browser may show the last session's question.
      await this.#ui.refreshPages()
      if (isFirst) await this.#settle()
    } finally {
      if (isFirst) this.#isStarting = false
    }
    // a start already waiting syncs for both.
    if (isFirst) await this.#begin({type: 'Start'})
  }

  /**
   * a new worker's first run, unless Chromium reported a start: finishes
   * whatever a stopped one left. nothing says what that was, or needs to.
   */
  async resume(): Promise<void> {
    await this.#begin({type: 'Resume'})
  }

  /** browser to file, if the browser changed. */
  async flush(): Promise<void> {
    this.#throttle.onFlush()
    const job = this.#heldJob ?? {type: 'Change'}
    this.#heldJob = undefined
    await this.#begin(job)
  }

  /**
   * keeps text about to be replaced, unless the newest backup already holds it.
   */
  async #backup(filename: string, text: string): Promise<void> {
    if ((await this.#store.newestBackup())?.text !== text)
      await this.#store.addBackup(filename, text)
  }

  async #begin(job: Readonly<Job>): Promise<void> {
    await this.#run({type: 'Begin', job})
  }

  /**
   * the last check before changing the browser, with nothing between it and the
   * change: whether the tabs differ from those the edit was decided on, or may be
   * closing. at the limit, applies anyway, since `apply()` closes only the tabs
   * the edit was decided to close, and leaves alone any opened or closed since.
   */
  async #isPast(effect: Readonly<Apply>): Promise<boolean> {
    const {job, look} = effect
    const snap = await this.#strip.querySnap()
    return (
      this.#waits(job) ||
      (look.refusals < maxRefusals && !isSameTabs(look.snap, snap))
    )
  }

  /** both sides now, or undefined with nothing to do, or not yet. */
  async #look(effect: Readonly<LookAt>): Promise<SyncEvent | undefined> {
    const {job, last, settles} = effect
    if (last) await sleep(this.#recheckMillis)
    // a start waiting syncs for every job meanwhile.
    if (settles && !this.#isStarting) await this.#settle()
    const [snap, opensFileURLs] = await Promise.all([
      this.#strip.querySnap(),
      this.#strip.opensFileURLs()
    ])
    // after the snapshot, so no window can close unseen between them.
    if (this.#waits(job)) {
      if (this.#isStarting) return
      // nothing else begins these again, as focus and polls do a read. a Resume
      // does what a Start since would.
      if (job.type === 'Start' || job.type === 'Resume') this.#heldJob ??= job
      // not awaited, since its flush waits on this run.
      void this.#throttle.onChange()
      return
    }
    // the last window closing counts even if the file can't be read.
    const isBrowserOnly =
      job.type === 'ClearBackups' ||
      ((job.type === 'Change' || job.type === 'Resume') && !snap.wins.length)
    const file = isBrowserOnly
      ? {file: undefined, lostFilename: undefined}
      : await this.#lookFile(effect)
    if (!file) return
    const look = {
      ...file,
      at: Date.now(),
      num: (last?.num ?? 0) + 1,
      refusals: last?.refusals ?? 0,
      snap,
      opensFileURLs,
      backups: isAuto(job) ? [] : await this.#store.queryBackups()
    }
    return {type: 'Looked', effect, look}
  }

  /** undefined when the job needs no more of an unchanged file. */
  async #lookFile(
    effect: Readonly<LookAt>
  ): Promise<Pick<Look, 'file' | 'lostFilename'> | undefined> {
    const {job, known, last} = effect
    const file = await this.#openFile()
    this.#file = file
    if (!file) return {file, lostFilename: undefined}
    const {name} = file
    if (!(await file.hasAccess())) return {file: undefined, lostFilename: name}
    if (known && !(await file.readChanged(known))) return
    const read = await file.readText()
    // only a Restore… replaces it, since anything else would write back damage.
    if (read.text == null && job.type !== 'Restore')
      throw Error(`${name} isn't UTF-8. Save it as UTF-8 to sync it.`)
    const isStill = last?.file?.text === read.text
    return {file: {...read, name, isStill}, lostFilename: undefined}
  }

  /** what came of an effect, or undefined with nothing left to decide. */
  async #perform(effect: Readonly<Effect>): Promise<SyncEvent | undefined> {
    switch (effect.type) {
      case 'Look':
        return await this.#look(effect)
      case 'Apply': {
        const {backup, doc, look} = effect
        // one already past is backed up once it's decided anew.
        if (backup != null && !(await this.#isPast(effect)))
          await this.#backup(look.file.name, backup)
        if (await this.#isPast(effect)) return {type: 'Refused', effect}
        const applied = await apply(doc, this.#strip, look.snap)
        return {type: 'Applied', effect, applied, at: Date.now()}
      }
      case 'Write': {
        const {backup, job, look, text} = effect
        if (backup != null) await this.#backup(look.file.name, backup)
        const stamp = this.#waits(job)
          ? undefined
          : await this.#file?.writeText(text, look.file.stamp)
        if (!stamp) return {type: 'Refused', effect}
        this.#throttle.onWrite()
        return {type: 'Written', effect, stamp}
      }
      case 'Prompt': {
        const {reask, winID} = effect
        if (winID == null)
          return {type: 'Opened', winID: await this.#ui.openPrompt()}
        const isShown = await this.#ui.showPrompt(winID, reask)
        return isShown ? undefined : {type: 'Refused', effect}
      }
      case 'ClearBackups':
        await this.#store.clearBackups()
        return
    }
  }

  /** one event to its end, each effect decided on what came of the last. */
  async #run(first: Readonly<SyncEvent>): Promise<void> {
    await this.#lock.run(async () => {
      let ev: SyncEvent | undefined = first
      let isStale = false
      let stat: Status | undefined
      while (ev) {
        const {type} = ev
        let effect: Effect | undefined
        try {
          const step = await this.#step(ev)
          isStale ||= step.changed.some(key => !tabKeys.has(key))
          stat = step.stat
          effect = step.effect
          ev = effect && (await this.#perform(effect))
        } catch (err) {
          if (first.type === 'Begin' && isAuto(first.job))
            this.#throttle.onFail()
          // even the error can't be stored.
          if (type === 'Failed' && !effect) {
            await this.#showUnstored()
            throw err
          }
          const msg = err instanceof Error ? err.message : String(err)
          ev = {type: 'Failed', effect, msg}
        }
      }
      // nor while a change that failed waits, though a look at the file works.
      const isCaughtUp = this.#isUnstored !== false && !this.#throttle.isDirty()
      if (stat && isCaughtUp) {
        isStale ||= this.#isUnstored === true
        this.#isUnstored = false
        await this.#ui.showStatus(stat)
      }
      // not before, since the prompt page closes once no question waits, as
      // between an answer and asking again.
      if (isStale) await this.#ui.refreshPages()
    })
  }

  /** shows that something couldn't be read or stored, until a sync works. */
  async #showUnstored(): Promise<void> {
    if (this.#isUnstored) return
    this.#isUnstored = true
    await this.#ui.showStatus(undefined)
    await this.#ui.refreshPages()
  }

  /**
   * waits until Chromium stops restoring tabs, and isn't quitting again already,
   * or the most to wait.
   */
  async #settle(): Promise<void> {
    const startedAt = Date.now()
    while (
      (Date.now() - this.#lastCreatedAt < this.#settleMillis ||
        this.#throttle.isHeld()) &&
      Date.now() - startedAt < this.#settleMillis * 10
    )
      await sleep(this.#settleMillis)
    // a tab still opening after the most to wait isn't restore's.
    this.#lastCreatedAt = 0
  }

  /** decides on an event, stores the decision, and shows its status. */
  async #step(ev: Readonly<SyncEvent>): Promise<{
    changed: (keyof StoredValues)[]
    effect: Effect | undefined
    stat: Status
  }> {
    // Chromium may have restarted since the last worker with no start event.
    const snap =
      this.#hasMetBrowser || ev.type === 'Failed'
        ? undefined
        : await this.#strip.querySnap()
    const {changed, effect, state} = await this.#store.update(vals => {
      const given = {...vals, closedComments: this.#closedComments}
      if (!snap || !isNewBrowser(vals, snap)) return decide(given, ev)
      // a question's window went with the last browser.
      const unasked = {...given, pendingConfirm: undefined}
      return decide(decide(unasked, {type: 'Startup'}).state, ev)
    })
    if (snap) this.#hasMetBrowser = true
    this.#closedComments = state.closedComments
    this.#stamp = {val: state.stamp}
    const stat = state.status ?? {
      filename: undefined,
      lastSyncAt: undefined,
      problems: []
    }
    if (changed.includes('status')) await this.#ui.showStatus(stat)
    return {changed, effect, stat}
  }

  /**
   * whether a job on its own is left for later: to the sync a start is about to
   * run, or until Chromium turns out not to be quitting, so the file keeps a
   * closed window's lines if the rest close too.
   */
  #waits(job: Readonly<Job>): boolean {
    return isAuto(job) && (this.#isStarting || this.#throttle.isHeld())
  }
}

/** runs work one at a time, in call order. */
export class Lock {
  #tail: Promise<void> = Promise.resolve()

  /**
   * the tail always resolves, so one failure, eg a report that can't be
   * saved, never skips the work queued after it; this caller still sees it.
   */
  async run(work: () => Promise<void>): Promise<void> {
    const prev = this.#tail
    let release = (): void => {}
    this.#tail = new Promise(resolve => (release = resolve))
    try {
      await prev
      await work()
    } finally {
      release()
    }
  }
}

/**
 * a stat for `checkFile()`: whether the file may differ from the stamp. a
 * file gone, eg moved, reads as unchanged, since a read on returning to the
 * browser or writing reports it, rather than one every poll.
 */
async function readChangedQuietly(
  file: Readonly<SyncFile>,
  stamp: Readonly<Stamp> | undefined
): Promise<boolean> {
  try {
    return await file.readChanged(stamp)
  } catch {
    return false
  }
}

async function sleep(millis: number): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, millis))
}
