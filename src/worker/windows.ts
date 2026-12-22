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
  /** whether any prompt.html page is open. */
  promptPageOpen(): Promise<boolean>
  /** whether a confirmation waits for an answer, from the session store. */
  confirmPending(): Promise<boolean>
  onBrowserEvent(): Promise<void>
  /** a tab opened, before its browser change, so a later sync can tell. */
  onTabCreated(): void
  /**
   * cancels the question if closed() says the prompt window closed
   * unanswered, and returns whether it did.
   */
  onPromptClosed(closed: () => Promise<boolean>): Promise<boolean>
}

/**
 * tracks the popup, app, DevTools, and incognito windows Linear Tabs ignores
 * (readme: Use), so the prompt window opening isn't a browser change. the
 * worker stops when idle and forgets them, so a new worker rebuilds the set
 * from the open windows, and a confirm closed meanwhile is caught by its
 * pending answer, not the set.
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
    kind: 'Change' | 'TabCreated'
  ): Promise<void> {
    if (await this.#isIgnored(winID)) return
    if (kind === 'TabCreated') this.#deps.onTabCreated()
    await this.#deps.onBrowserEvent()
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
    // eg the confirm popup closed by its X, perhaps by a worker that never
    // saw it open: no prompt page left means no answer, a cancel. checked
    // within onPromptClosed(), so reads racing the check don't ask again.
    if (
      await this.#deps.onPromptClosed(
        async () =>
          (await this.#deps.confirmPending()) &&
          !(await this.#deps.promptPageOpen())
      )
    )
      return
    if (!ignored) await this.#deps.onBrowserEvent()
  }

  async #isIgnored(winID: number): Promise<boolean> {
    await this.#ready
    return this.#ignored.has(winID)
  }
}

function isIgnoredWin(win: Readonly<WinInfo>): boolean {
  return win.type !== 'normal' || win.incognito
}

/**
 * whether a tab shows the page at url. a just-opened window's tab has only a
 * pending URL until it commits, which tabs.query({url}) doesn't match, so a
 * read racing the confirm opening would take it for closed.
 */
export function hasPage(
  tabs: readonly {
    readonly url?: string | undefined
    readonly pendingUrl?: string | undefined
  }[],
  url: string
): boolean {
  return findPage(tabs, url) != null
}

/** the first tab showing the page at url, pending or not, as `hasPage()`. */
export function findPage<
  Tab extends {
    readonly url?: string | undefined
    readonly pendingUrl?: string | undefined
  }
>(tabs: readonly Tab[], url: string): Tab | undefined {
  return tabs.find(tab => (tab.url || tab.pendingUrl) === url)
}
