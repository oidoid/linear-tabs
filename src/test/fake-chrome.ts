import type {FakeBrowser, FakeWin} from './fake-browser.ts'

/**
 * the `browser.*` calls ChromeStrip makes, over a FakeBrowser that, unlike
 * its own querySnap(), reports incognito windows too, as Chrome does to an
 * extension allowed in incognito. touched lists each call that reaches an
 * incognito window, tab, or group.
 */
export class FakeChrome {
  readonly touched: string[] = []
  readonly api: typeof browser
  readonly #fake: FakeBrowser

  constructor(fake: FakeBrowser) {
    this.#fake = fake
    const check = this.#check.bind(this)
    const winOfTab = this.#winOfTab.bind(this)
    const tabInfo = this.#tabInfo.bind(this)
    const winInfo = this.#winInfo.bind(this)
    const api = {
      windows: {
        getAll: async () => await Promise.resolve(fake.wins.map(winInfo)),
        create: async (opts: {tabId?: number; url?: string}) => {
          check('windows.create', [
            opts.tabId == null ? undefined : winOfTab(opts.tabId)
          ])
          const {winID} = await fake.createWin(
            opts.tabId != null ? {tabID: opts.tabId} : {url: opts.url}
          )
          return winInfo(fake.wins.find(win => win.id === winID)!)
        }
      },
      tabGroups: {
        query: async () =>
          await Promise.resolve(
            [...fake.groups].map(([id, group]) => ({
              id,
              windowId: group.winID,
              title: group.title
            }))
          ),
        move: async (
          groupID: number,
          opts: {windowId: number; index: number}
        ) => {
          check('tabGroups.move', [
            fake.groups.get(groupID)?.winID,
            opts.windowId
          ])
          await fake.moveGroup(groupID, opts.windowId, opts.index)
        },
        update: async (groupID: number, opts: {title: string}) => {
          check('tabGroups.update', [fake.groups.get(groupID)?.winID])
          await fake.setGroupTitle(groupID, opts.title)
        }
      },
      tabs: {
        get: async (tabID: number) => {
          const {winID, index} = await fake.queryTab(tabID)
          return tabInfo(
            fake.wins.find(win => win.id === winID)!,
            index
          )
        },
        query: async (opts: {groupId: number}) =>
          await Promise.resolve(
            fake.wins.flatMap(win =>
              win.tabs.flatMap((tab, i) =>
                tab.groupID === opts.groupId ? [tabInfo(win, i)] : []
              )
            )
          ),
        create: async (opts: {windowId: number; url?: string}) => {
          check('tabs.create', [opts.windowId])
          return {id: await fake.createTab(opts.windowId, opts.url)}
        },
        update: async (tabID: number, opts: {pinned: boolean}) => {
          check('tabs.update', [winOfTab(tabID)])
          await fake.setPinned(tabID, opts.pinned)
        },
        move: async (
          tabID: number,
          opts: {windowId: number; index: number}
        ) => {
          check('tabs.move', [winOfTab(tabID), opts.windowId])
          await fake.moveTab(tabID, opts.windowId, opts.index)
        },
        group: async (opts: {
          tabIds: number[]
          groupId?: number
          createProperties?: {windowId: number}
        }) => {
          check('tabs.group', [
            ...opts.tabIds.map(winOfTab),
            opts.createProperties?.windowId,
            opts.groupId == null
              ? undefined
              : fake.groups.get(opts.groupId)?.winID
          ])
          const winID =
            opts.createProperties?.windowId ?? winOfTab(opts.tabIds[0]!)!
          return await fake.group(opts.tabIds, opts.groupId, winID)
        },
        ungroup: async (tabIDs: readonly number[]) => {
          check('tabs.ungroup', tabIDs.map(winOfTab))
          await fake.ungroup(tabIDs)
        },
        remove: async (tabIDs: readonly number[]) => {
          check('tabs.remove', tabIDs.map(winOfTab))
          await fake.closeTabs(tabIDs)
        }
      }
    }
    this.api = api as unknown as typeof browser
  }

  #check(call: string, winIDs: readonly (number | undefined)[]): void {
    if (winIDs.some(id => id != null && this.#privateWin(id)))
      this.touched.push(call)
  }

  #privateWin(winID: number): boolean {
    return this.#fake.wins.some(win => win.id === winID && win.incognito)
  }

  #winOfTab(tabID: number): number | undefined {
    return this.#fake.wins.find(win => win.tabs.some(tab => tab.id === tabID))
      ?.id
  }

  #tabInfo(win: Readonly<FakeWin>, index: number): browser.tabs.Tab {
    const tab = win.tabs[index]!
    return {
      id: tab.id,
      windowId: win.id,
      index,
      url: tab.url,
      title: tab.title,
      pinned: tab.pinned,
      groupId: tab.groupID,
      active: index === 0,
      incognito: win.incognito ?? false
    } as browser.tabs.Tab
  }

  #winInfo(win: Readonly<FakeWin>): browser.windows.Window {
    return {
      id: win.id,
      type: 'normal',
      incognito: win.incognito ?? false,
      tabs: win.tabs.map((_, i) => this.#tabInfo(win, i))
    } as browser.windows.Window
  }
}
