/**
 * what the worker reads of a window, as windows.getAll() and onCreated give it.
 */
export type WinInfo = {
  /** Chromium's own optional, though a live window always has one. */
  id?: number | undefined
  /** normal, popup, app, DevTools, or panel; only normal syncs. */
  type?: string | undefined
  incognito: boolean
}

/** where a tab that went to another URL is. */
export type TabPlace = {windowId: number; incognito: boolean}

/** what the worker reads of the prompt window's tab. */
export type TabInfo = {
  id?: number | undefined
  url?: string | undefined
  /** where it's going, until the page commits. */
  pendingUrl?: string | undefined
}

/**
 * every window type, for windows.getAll() and its events, which otherwise
 * report only normal and popup windows: an app or DevTools window never
 * reported is never ignored, so its tab changes would count.
 */
export const winTypes: `${chrome.windows.WindowType}`[] = [
  'normal',
  'popup',
  'panel',
  'app',
  'devtools'
]

export type WinWatchDeps = {
  getAll(): Promise<WinInfo[]>
  onBrowserEvent(): Promise<void>
  /** a tab opened, before its browser change, so a later sync can tell. */
  onTabCreated(): void
  /** a tab went to another URL, which is stored. */
  onTabURL(tabID: number, url: string): Promise<void>
  /** a window is closing, before its browser change, so its write waits. */
  onWinClosing(): void
  /**
   * a window closed: cancels the question if it was the prompt window, and
   * returns whether it was.
   */
  onWinRemoved(winID: number): Promise<boolean>
}

/**
 * tracks the popup, app, DevTools, and incognito windows Linear Tabs ignores
 * (readme: Use), so the prompt window opening isn't a browser change. the
 * worker stops when idle and forgets them, so a new worker rebuilds the set
 * from the open windows, and a confirm closed meanwhile is caught by its
 * stored window ID, not the set.
 */
export class WinWatch {
  readonly #deps: WinWatchDeps
  readonly #ignored: Set<number> = new Set()
  readonly #ready: Promise<void>

  constructor(deps: Readonly<WinWatchDeps>) {
    this.#deps = deps
    this.#ready = (async () => {
      for (const win of await deps.getAll())
        if (isIgnoredWin(win) && win.id != null) this.#ignored.add(win.id)
    })()
  }

  /**
   * a tab or group change in a window, unless the window is ignored: changing
   * an incognito window never writes the file (readme: Use).
   */
  async onWinEvent(
    winID: number,
    kind: 'Change' | 'TabCreated' | 'WinClosing'
  ): Promise<void> {
    if (await this.#isIgnored(winID)) return
    if (kind === 'TabCreated') this.#deps.onTabCreated()
    if (kind === 'WinClosing') this.#deps.onWinClosing()
    await this.#deps.onBrowserEvent()
  }

  /**
   * a tab's new URL, unless its window is ignored: nothing of a private tab is
   * ever stored (readme: Incognito).
   */
  async onTabURL(
    tabID: number,
    url: string,
    tab: Readonly<TabPlace>
  ): Promise<void> {
    // the tab itself says it's private, even if its window isn't known yet.
    if (tab.incognito || (await this.#isIgnored(tab.windowId))) return
    await this.#deps.onTabURL(tabID, url)
  }

  async onCreated(win: Readonly<WinInfo>): Promise<void> {
    await this.#ready
    if (isIgnoredWin(win)) {
      if (win.id != null) this.#ignored.add(win.id)
      return
    }
    await this.#deps.onBrowserEvent()
  }

  async onRemoved(winID: number): Promise<void> {
    await this.#ready
    const ignored = this.#ignored.delete(winID)
    // the prompt popup is no browser change either, even to a worker that
    // never saw it open.
    if (await this.#deps.onWinRemoved(winID)) return
    if (!ignored) await this.#deps.onBrowserEvent()
  }

  async #isIgnored(winID: number): Promise<boolean> {
    await this.#ready
    return this.#ignored.has(winID)
  }
}

/**
 * the prompt window's tab when it no longer shows the prompt page: disabling
 * the extension leaves the window open on a new tab page.
 */
export function findLostTab(
  tabs: readonly Readonly<TabInfo>[],
  promptURL: string
): number | undefined {
  const tab = tabs[0]
  // a tab on its way elsewhere still has the old page's URL.
  return (tab?.pendingUrl ?? tab?.url) === promptURL ? undefined : tab?.id
}

function isIgnoredWin(win: Readonly<WinInfo>): boolean {
  return win.type !== 'normal' || win.incognito
}
