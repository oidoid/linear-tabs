import type {SyncFile} from './sync.ts'
import {Lock, noWinID} from './sync.ts'

/** what the poll reads of `windows.getLastFocused()`. */
export type LastFocused = {focused: boolean; id?: number | undefined}

export type FocusPollDeps = {
  /** the focused window's ID, or -1 when no Chromium window has focus. */
  focusedWinID: () => Promise<number>
  /**
   * the file sync runs on by itself: linked and allowed, outside manual sync.
   * polling stops once there's none.
   */
  autoSyncFile: () => Promise<SyncFile | undefined>
  onFocusChanged: (winID: number) => Promise<void>
  /** reads the file if a save landed since the last sync. */
  checkFile: (file: Readonly<SyncFile>) => Promise<void>
  sleep: (millis: number) => Promise<void>
  /** an error polling survives, eg a failed stat. */
  reportError: (err: unknown) => void
}

/** how soon a return to Chromium, or a save after it, applies. */
export const focusPollMillis: number = 500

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

  constructor(deps: Readonly<FocusPollDeps>) {
    this.#deps = deps
  }

  /**
   * polls until sync stops running on its own, eg on Unlink File. a call
   * while polling makes the poll check once more before it stops, so sync
   * turned back on just as it stopped still polls. never rejects.
   */
  async run(): Promise<void> {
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
      // from autoSyncFile(): whether to poll is unknown, so polling stops
      // until the next run(), at the latest when the worker starts again.
      this.#deps.reportError(err)
    } finally {
      this.#running = false
    }
  }

  /**
   * one poll, while sync runs on its own: a focus change works as the event
   * does; otherwise, with Chromium focused, the file is checked. returns
   * whether sync runs on its own, so polling goes on. a failed focus query or
   * check is reported, and polling goes on.
   */
  async tick(): Promise<boolean> {
    // found once a poll, for both the check and polling on: each read of it
    // costs Chromium CPU every half second.
    const file = await this.#deps.autoSyncFile()
    if (!file) return false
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
}
