import type {Snap} from '../core/model.ts'
import {isNewTab} from '../core/url.ts'

/**
 * how long after a browser start a copy counts as Chromium's restore: long
 * enough to notice its "Restore pages?" bubble.
 */
export const restoreWaitMillis: number = 5 * 60_000

/** a tab opened for the file, and the copy of it Chromium restored. */
export type Double = {openedID: number; restoredID: number}

/**
 * the tabs a browser start opened for the file, to find the doubles when
 * Chromium then restores its last session too, by its "Restore pages?" bubble
 * after a crash, or Ctrl+Shift+T. an extension is told of neither, only that
 * tabs opened. in memory, since polling focus keeps the worker running, and one
 * stopped anyway closes nothing.
 */
export class OpenedTabs {
  /** opened for the file at the last start. */
  #openedIDs: ReadonlySet<number> = new Set()
  /**
   * those and the pinned tabs, which Chromium opens itself at any start and
   * then restores too, less any used since.
   */
  readonly #unusedIDs: Set<number> = new Set()
  /** each window's active tab, since only a change of tab is a use. */
  #activeIDByWinID: Map<number, number> = new Map()
  /** every tab when last looked, to tell which arrived since. */
  #seenIDs: Set<number> = new Set()
  #startedAt: number = 0

  /** a browser start opened these tabs, and snap is what's open after. */
  onStart(openedIDs: readonly number[], snap: Readonly<Snap>): void {
    this.#openedIDs = new Set(openedIDs)
    this.#unusedIDs.clear()
    for (const tab of snap.wins.flatMap(win => win.tabs))
      if (tab.pinned || this.#openedIDs.has(tab.id)) this.#unusedIDs.add(tab.id)
    this.#activeIDByWinID = new Map(
      snap.wins.flatMap(win =>
        win.activeTabID == null ? [] : [[win.id, win.activeTabID] as const]
      )
    )
    this.#seenIDs = readIDs(snap)
    this.#startedAt = Date.now()
  }

  /**
   * a tab was switched to, so it's in use. the one Chromium showed first isn't
   * until it's switched back to.
   */
  onActivated(winID: number, tabID: number): void {
    if (this.#activeIDByWinID.get(winID) === tabID) return
    this.#activeIDByWinID.set(winID, tabID)
    this.#unusedIDs.delete(tabID)
  }

  /**
   * the doubles among tabs that arrived since the last call. none unless two
   * or more are of tabs opened for the file, as a lone one is more likely a
   * page opened again by hand.
   */
  takeDoubles(snap: Readonly<Snap>): Double[] {
    if (!this.#unusedIDs.size) return []
    if (Date.now() - this.#startedAt > restoreWaitMillis) {
      this.#unusedIDs.clear()
      return []
    }
    const tabs = snap.wins.flatMap(win => win.tabs)
    const arrived = tabs.filter(tab => !this.#seenIDs.has(tab.id))
    this.#seenIDs = readIDs(snap)
    const doubles: Double[] = []
    for (const tab of tabs) {
      if (!this.#unusedIDs.has(tab.id) || isNewTab(tab.url)) continue
      // each copy counts once, as a file can list a page twice.
      const i = arrived.findIndex(copy => copy.url === tab.url)
      if (i === -1) continue
      const [copy] = arrived.splice(i, 1)
      doubles.push({openedID: tab.id, restoredID: copy!.id})
    }
    const opened = doubles.filter(({openedID}) => this.#openedIDs.has(openedID))
    return opened.length > 1 ? doubles : []
  }
}

function readIDs(snap: Readonly<Snap>): Set<number> {
  return new Set(snap.wins.flatMap(win => win.tabs.map(tab => tab.id)))
}
