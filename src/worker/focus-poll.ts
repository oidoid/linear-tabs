import type {SyncFile} from './sync.ts'
import {Lock, noWinID} from './sync.ts'

/** what the poll reads of `windows.getLastFocused()`. */
export type LastFocused = {focused: boolean; id?: number | undefined}

export type FocusPollDeps = {
  /** the focused window's ID, or -1 when no Chromium window has focus. */
  focusedWinID: () => Promise<number>
  /**
   * the file sync runs on by itself: linked and allowed, outside manual sync.
   * once there's none, polling goes on only while `checkQuestion()` says so.
   */
  autoSyncFile: () => Promise<SyncFile | undefined>
  onFocusChanged: (winID: number) => Promise<void>
  /** reads the file if a save landed since the last sync. */
  checkFile: (file: Readonly<SyncFile>) => Promise<void>
  /**
   * in manual sync, updates the waiting question of Read File…, or of turning
   * manual sync off, if a save landed since. false when neither waits.
   */
  checkQuestion: () => Promise<boolean>
  sleep: (millis: number) => Promise<void>
  /** an error polling survives, eg a failed stat. */
  reportError: (err: unknown) => void
}

/**
 * how soon a return to Chromium, or a save after it, applies. each poll costs
 * CPU, so not sooner (readme: The Focus Loop).
 */
export const focusPollMillis: number = 1_000

/**
 * polls in a row that reuse the file `autoSyncFile()` found, since each find
 * reads the store, which costs Chromium CPU. so manual sync begun on the
 * options page, which sends no message, stops polling within this many polls;
 * a message or lost access finds the file again at the next poll.
 */
export const reuseFilePolls: number = 10

/**
 * the focused window as `getLastFocused()` reports it, which is right even
 * when `windows.onFocusChanged` misses a change. none when the query fails,
 * eg with no window open.
 */
export async function readFocusedWinID(
  getLastFocused: () => Promise<Readonly<LastFocused>>
): Promise<number> {
  try {
    const win = await getLastFocused()
    return win.focused && win.id != null ? win.id : noWinID
  } catch {
    return noWinID
  }
}

/**
 * polls Chromium's focus while a file syncs, since `windows.onFocusChanged`
 * misses it whenever a page, not the toolbar, has focus: leaving for another
 * app reports no -1, so the return reports nothing either
 * (https://issues.chromium.org/issues/41116352, open since 2014). a change
 * works as the event does: leaving writes pending changes, and returning
 * reads the file. while Chromium has focus, each poll also stats the file,
 * so a save landing just after the return, eg an editor saving as it loses
 * focus, applies too. the event stays as the fast path where it fires.
 *
 * in manual sync, it polls only while the question of Read File…, or of
 * turning manual sync off, waits, for a save its list should show, whichever
 * app has focus.
 *
 * TODO: delete the poll once Chromium's fix ships, in 162 at the earliest
 * (https://chromium-review.googlesource.com/c/chromium/src/+/9005018).
 */
export class FocusPoll {
  readonly #deps: FocusPollDeps
  /** polls and events, one at a time, so neither acts on stale focus. */
  readonly #lock: Lock = new Lock()
  /**
   * the focused window as last polled or reported, or -1 for none;
   * undefined until a run's first poll, which only notes it.
   */
  #last: number | undefined
  #running: boolean = false
  /** run() was called while polling, so polling checks once more on stopping. */
  #again: boolean = false
  /** the file the last find returned, reused for a few polls. */
  #file: SyncFile | undefined
  /** polls since the file was found. */
  #filePolls: number = 0
  /** run() calls, so a find that raced one, eg Unlink File, isn't reused. */
  #runs: number = 0

  constructor(deps: Readonly<FocusPollDeps>) {
    this.#deps = deps
  }

  /**
   * polls until sync stops running on its own, eg on Unlink File, and
   * `checkQuestion()` finds no question. a call while polling makes the poll
   * check once more before it stops, so sync turned back on just as it stopped
   * still polls. the next poll finds the file again, since a call follows each
   * message, which may change it. never rejects.
   */
  async run(): Promise<void> {
    this.#runs++
    this.#file = undefined
    this.#again = true
    if (this.#running) return
    this.#running = true
    try {
      while (this.#again) {
        this.#again = false
        // focus went untracked while stopped, so the first poll only notes it.
        this.#last = undefined
        while (await this.tick()) await this.#deps.sleep(focusPollMillis)
      }
    } catch (err) {
      // from autoSyncFile() or checkQuestion(): whether to poll is unknown, so
      // polling stops until the next run(), at the latest when the worker
      // starts again.
      this.#deps.reportError(err)
    } finally {
      this.#running = false
    }
  }

  /**
   * one poll, while sync runs on its own: a focus change works as the event
   * does; otherwise, with Chromium focused, the file is checked. returns
   * whether sync runs on its own or a question waits, so polling goes on. a
   * failed focus query or check is reported, and polling goes on.
   */
  async tick(): Promise<boolean> {
    const file = await this.#findFile()
    if (!file) return await this.#pollQuestion()
    await this.#lock.run(async () => {
      try {
        const winID = await this.#deps.focusedWinID()
        const last = this.#last
        this.#last = winID
        if (last != null && winID !== last)
          return await this.#deps.onFocusChanged(winID)
        if (winID !== noWinID) await this.#deps.checkFile(file)
      } catch (err) {
        this.#deps.reportError(err)
      }
    })
    return true
  }

  /**
   * `windows.onFocusChanged`, where it fires. a -1 counts only if Chromium
   * really lost focus, since clicking from the address bar into the page
   * sends one too (https://issues.chromium.org/issues/437345488).
   */
  async onFocusEvent(winID: number): Promise<void> {
    await this.#lock.run(async () => {
      const now = winID === noWinID ? await this.#deps.focusedWinID() : winID
      if (winID === noWinID && now === this.#last) return
      this.#last = now
      await this.#deps.onFocusChanged(now)
    })
  }

  /** one poll in manual sync. returns whether a question waits. */
  async #pollQuestion(): Promise<boolean> {
    if (!(await this.#deps.checkQuestion())) return false
    // only so the worker stays up: Chromium stops one that calls no extension
    // API for 30 s, and the store and file aren't one.
    await this.#deps.focusedWinID()
    return true
  }

  /**
   * the file sync runs on by itself, reused from the last find for
   * reuseFilePolls polls while access holds, since a find reads the store.
   * lost access finds it again, which reports the loss.
   */
  async #findFile(): Promise<SyncFile | undefined> {
    const kept = this.#file
    if (kept && this.#filePolls < reuseFilePolls && (await kept.hasAccess())) {
      this.#filePolls++
      return kept
    }
    const runs = this.#runs
    const file = await this.#deps.autoSyncFile()
    if (runs === this.#runs) {
      this.#file = file
      this.#filePolls = 1
    }
    return file
  }
}
