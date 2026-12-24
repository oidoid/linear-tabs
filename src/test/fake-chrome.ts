import type {FakeBrowser, FakeWin} from './fake-browser.ts'

/**
 * the `browser.*` calls ChromeStrip makes, over a FakeBrowser that, unlike
 * its own querySnap(), reports incognito windows too, as Chromium does to an
 * extension allowed in incognito. touched lists each call that reaches an
 * incognito window, tab, or tab group.
 */
export class FakeChrome {
  readonly touched: string[] = []
  readonly windows: FakeWindows
  readonly tabGroups: FakeTabGroups
  readonly tabs: FakeTabs
  readonly extension: {isAllowedFileSchemeAccess: () => Promise<boolean>}

  constructor(fake: FakeBrowser) {
    const calls = new Calls(fake, this.touched)
    this.windows = new FakeWindows(calls)
    this.tabGroups = new FakeTabGroups(calls)
    this.tabs = new FakeTabs(calls)
    this.extension = {
      isAllowedFileSchemeAccess: async () => await fake.opensFileURLs()
    }
  }

  /** this, as the `browser` global ChromeStrip reads. */
  get api(): typeof browser {
    return this as unknown as typeof browser
  }
}

/** what every namespace shares: the fake, and the incognito check. */
class Calls {
  readonly fake: FakeBrowser
  readonly #touched: string[]

  constructor(fake: FakeBrowser, touched: string[]) {
    this.fake = fake
    this.#touched = touched
  }

  /** records the call when any of the windows is incognito. */
  check(call: string, winIDs: readonly (number | undefined)[]): void {
    const incognito = (id: number | undefined): boolean =>
      this.fake.wins.some(win => win.id === id && win.incognito)
    if (winIDs.some(incognito)) this.#touched.push(call)
  }

  winOfTab(tabID: number): number | undefined {
    return this.fake.wins.find(win => win.tabs.some(tab => tab.id === tabID))
      ?.id
  }

  tabInfo(win: Readonly<FakeWin>, index: number): browser.tabs.Tab {
    const tab = win.tabs[index]!
    return {
      id: tab.id,
      windowId: win.id,
      index,
      url: tab.loading ? '' : tab.url,
      pendingUrl: tab.loading ? tab.url : undefined,
      title: tab.loading ? '' : tab.title,
      pinned: tab.pinned,
      groupId: tab.groupID,
      active: index === 0,
      incognito: win.incognito ?? false
    } as browser.tabs.Tab
  }

  winInfo(win: Readonly<FakeWin>): browser.windows.Window {
    return {
      id: win.id,
      type: win.type ?? 'normal',
      incognito: win.incognito ?? false,
      tabs: win.tabs.map((_, i) => this.tabInfo(win, i))
    } as browser.windows.Window
  }
}

class FakeWindows {
  readonly #calls: Calls

  constructor(calls: Calls) {
    this.#calls = calls
  }

  async getAll(opts: {
    windowTypes: string[]
  }): Promise<browser.windows.Window[]> {
    const {fake} = this.#calls
    return await Promise.resolve(
      fake.wins
        .filter(win => opts.windowTypes.includes(win.type ?? 'normal'))
        .map(win => this.#calls.winInfo(win))
    )
  }

  async create(opts: {
    tabId?: number
    url?: string
    type?: string
  }): Promise<browser.windows.Window> {
    const calls = this.#calls
    calls.check('windows.create', [
      opts.tabId == null ? undefined : calls.winOfTab(opts.tabId)
    ])
    const {winID} = await calls.fake.createWin(
      opts.tabId != null ? {tabID: opts.tabId} : {url: opts.url}
    )
    const win = calls.fake.wins.find(win => win.id === winID)!
    if (opts.type) win.type = opts.type
    return calls.winInfo(win)
  }
}

class FakeTabGroups {
  readonly #calls: Calls

  constructor(calls: Calls) {
    this.#calls = calls
  }

  async query(): Promise<{id: number; windowId: number; title: string}[]> {
    // as Chromium does with only incognito windows open.
    if (this.#calls.fake.wins.every(win => win.incognito))
      throw Error('No current window')
    return await Promise.resolve(
      [...this.#calls.fake.groups].map(([id, group]) => ({
        id,
        windowId: group.winID,
        title: group.title
      }))
    )
  }

  async move(
    groupID: number,
    opts: {windowId: number; index: number}
  ): Promise<void> {
    const {fake} = this.#calls
    this.#calls.check('tabGroups.move', [
      fake.groups.get(groupID)?.winID,
      opts.windowId
    ])
    await fake.moveGroup(groupID, opts.windowId, opts.index)
  }

  async update(groupID: number, opts: {title: string}): Promise<void> {
    const {fake} = this.#calls
    this.#calls.check('tabGroups.update', [fake.groups.get(groupID)?.winID])
    await fake.setGroupTitle(groupID, opts.title)
  }
}

class FakeTabs {
  readonly #calls: Calls

  constructor(calls: Calls) {
    this.#calls = calls
  }

  async get(tabID: number): Promise<browser.tabs.Tab> {
    const {fake} = this.#calls
    const {winID, index} = await fake.queryTab(tabID)
    return this.#calls.tabInfo(
      fake.wins.find(win => win.id === winID)!,
      index
    )
  }

  async query(opts: {groupId: number}): Promise<browser.tabs.Tab[]> {
    return await Promise.resolve(
      this.#calls.fake.wins.flatMap(win =>
        win.tabs.flatMap((tab, i) =>
          tab.groupID === opts.groupId ? [this.#calls.tabInfo(win, i)] : []
        )
      )
    )
  }

  async create(opts: {windowId: number; url?: string}): Promise<{id: number}> {
    this.#calls.check('tabs.create', [opts.windowId])
    return {id: await this.#calls.fake.createTab(opts.windowId, opts.url)}
  }

  async update(tabID: number, opts: {pinned: boolean}): Promise<void> {
    this.#calls.check('tabs.update', [this.#calls.winOfTab(tabID)])
    await this.#calls.fake.setPinned(tabID, opts.pinned)
  }

  async move(
    tabID: number,
    opts: {windowId: number; index: number}
  ): Promise<void> {
    const calls = this.#calls
    calls.check('tabs.move', [calls.winOfTab(tabID), opts.windowId])
    await calls.fake.moveTab(tabID, opts.windowId, opts.index)
  }

  async group(opts: {
    tabIds: number[]
    groupId?: number
    createProperties?: {windowId: number}
  }): Promise<number> {
    const calls = this.#calls
    calls.check('tabs.group', [
      ...opts.tabIds.map(tabID => calls.winOfTab(tabID)),
      opts.createProperties?.windowId,
      opts.groupId == null
        ? undefined
        : calls.fake.groups.get(opts.groupId)?.winID
    ])
    const winID =
      opts.createProperties?.windowId ?? calls.winOfTab(opts.tabIds[0]!)!
    return await calls.fake.group(opts.tabIds, opts.groupId, winID)
  }

  async ungroup(tabIDs: readonly number[]): Promise<void> {
    const calls = this.#calls
    calls.check(
      'tabs.ungroup',
      tabIDs.map(tabID => calls.winOfTab(tabID))
    )
    await calls.fake.ungroup(tabIDs)
  }

  async remove(tabIDs: readonly number[]): Promise<void> {
    const calls = this.#calls
    calls.check(
      'tabs.remove',
      tabIDs.map(tabID => calls.winOfTab(tabID))
    )
    await calls.fake.closeTabs(tabIDs)
  }
}
