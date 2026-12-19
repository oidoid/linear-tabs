// mirrors Chrome's async API.
/* eslint-disable @typescript-eslint/require-await */
import type {TabStrip} from '../core/execute.ts'
import type {Snap} from '../core/model.ts'
import {noGroupID} from '../core/model.ts'
import {parse} from '../core/parse.ts'

export type FakeTab = {
  tabID: number
  url: string
  title: string
  pinned: boolean
  groupID: number
}

/** what Chrome reports for a tab opened with no URL. */
const newTabPageURL: string = 'chrome://newtab/'

export type FakeWindow = {
  windowID: number
  tabs: FakeTab[]
  /** a private window, which only chromeAPI() reports. */
  incognito?: boolean
}

/**
 * an in-memory tab strip that enforces Chrome's rules: pinned tabs first,
 * groups contiguous, no index inside another group, and empty groups and
 * windows removed.
 */
export class FakeBrowser implements TabStrip {
  /** every tab ID ever closed. */
  readonly closed: number[] = []
  windows: FakeWindow[] = []
  readonly groups: Map<number, {title: string; windowID: number}> = new Map()
  #nextID = 1

  /**
   * a browser holding the windows, tabs, and groups a `.tabs` file reads as.
   */
  static of(text: string): FakeBrowser {
    const browser = new FakeBrowser()
    browser.add(text, false)
    return browser
  }

  /** adds the windows a `.tabs` text reads as, private ones if incognito. */
  add(text: string, incognito: boolean): void {
    const result = parse(text)
    if (result.type === 'Failed')
      throw Error(`fixture doesn't parse: ${JSON.stringify(result.errors)}`)
    for (const win of result.wins) {
      const fake: FakeWindow = {
        windowID: this.#newID(),
        tabs: [],
        ...(incognito && {incognito})
      }
      this.windows.push(fake)
      for (const node of win.nodes) {
        let groupID = noGroupID
        if (node.type === 'Group' && !node.pinned) {
          groupID = this.#newID()
          this.groups.set(groupID, {
            title: node.name,
            windowID: fake.windowID
          })
        }
        const pinned = node.type === 'Group' && node.pinned
        for (const tab of node.type === 'Tab' ? [node] : node.tabs)
          fake.tabs.push({
            tabID: this.#newID(),
            url: tab.url,
            title: tab.title,
            pinned,
            groupID
          })
      }
    }
  }

  async querySnap(): Promise<Snap> {
    return {
      windows: this.windows.map(win => ({
        windowID: win.windowID,
        tabs: win.tabs.map(tab => ({...tab}))
      })),
      groups: [...this.groups].map(([groupID, group]) => ({groupID, ...group}))
    }
  }

  async queryTab(tabID: number): Promise<{windowID: number; index: number}> {
    const {win, index} = this.#find(tabID)
    return {windowID: win.windowID, index}
  }

  async queryGroup(
    groupID: number
  ): Promise<{windowID: number; first: number; last: number}> {
    const group = this.groups.get(groupID)
    if (!group) throw Error(`no group ${groupID}`)
    const win = this.#window(group.windowID)
    return {
      windowID: win.windowID,
      first: win.tabs.findIndex(tab => tab.groupID === groupID),
      last: win.tabs.findLastIndex(tab => tab.groupID === groupID)
    }
  }

  async createWindow(
    seed: {readonly tabID: number} | {readonly url: string | undefined}
  ): Promise<{windowID: number; tabID: number}> {
    const win: FakeWindow = {windowID: this.#newID(), tabs: []}
    let tab: FakeTab
    if ('tabID' in seed) {
      tab = this.#remove(seed.tabID)
      tab.groupID = noGroupID
    } else
      tab = {
        tabID: this.#newID(),
        url: seed.url ?? newTabPageURL,
        title: '',
        pinned: false,
        groupID: noGroupID
      }
    win.tabs.push(tab)
    this.windows.push(win)
    this.#tidy()
    return {windowID: win.windowID, tabID: tab.tabID}
  }

  async createTab(windowID: number, url: string | undefined): Promise<number> {
    const tab: FakeTab = {
      tabID: this.#newID(),
      url: url ?? newTabPageURL,
      title: '',
      pinned: false,
      groupID: noGroupID
    }
    this.#window(windowID).tabs.push(tab)
    return tab.tabID
  }

  async setPinned(tabID: number, pinned: boolean): Promise<void> {
    const {win} = this.#find(tabID)
    const tab = this.#remove(tabID)
    tab.pinned = pinned
    if (pinned) tab.groupID = noGroupID // pinning ungroups (spike S3).
    win.tabs.splice(pinnedCount(win), 0, tab)
    this.#tidy()
  }

  async ungroup(tabIDs: readonly number[]): Promise<void> {
    for (const tabID of tabIDs) {
      const {win, tab} = this.#find(tabID)
      const groupID = tab.groupID
      if (groupID === noGroupID) continue
      tab.groupID = noGroupID
      // a tab leaving the middle of its group goes just past it.
      const last = win.tabs.findLastIndex(other => other.groupID === groupID)
      if (last > win.tabs.indexOf(tab)) {
        win.tabs.splice(win.tabs.indexOf(tab), 1)
        win.tabs.splice(last, 0, tab)
      }
    }
    this.#tidy()
  }

  async moveGroup(
    groupID: number,
    windowID: number,
    index: number
  ): Promise<void> {
    const group = this.groups.get(groupID)
    if (!group) throw Error(`no group ${groupID}`)
    const from = this.#window(group.windowID)
    const block = from.tabs.filter(tab => tab.groupID === groupID)
    const fromTabs = from.tabs
    from.tabs = from.tabs.filter(tab => tab.groupID !== groupID)
    const to = this.#window(windowID)
    const at = Math.max(pinnedCount(to), Math.min(index, to.tabs.length))
    try {
      this.#assertNotInsideGroup(to, at, groupID)
    } catch (err) {
      from.tabs = fromTabs
      throw err
    }
    to.tabs.splice(at, 0, ...block)
    group.windowID = windowID
    this.#tidy()
  }

  async moveTab(tabID: number, windowID: number, index: number): Promise<void> {
    const {win: from, index: fromIndex} = this.#find(tabID)
    const to = this.#window(windowID)
    const tab = this.#remove(tabID)
    const pinned = pinnedCount(to)
    const at = tab.pinned
      ? Math.min(index, pinned)
      : Math.max(pinned, Math.min(index, to.tabs.length))
    try {
      this.#assertNotInsideGroup(to, at, tab.groupID)
    } catch (err) {
      // a failed move leaves the tab where it was, as Chrome does.
      from.tabs.splice(fromIndex, 0, tab)
      throw err
    }
    to.tabs.splice(at, 0, tab)
    // a grouped tab stays grouped only beside its group.
    const besideGroup = [to.tabs[at - 1], to.tabs[at + 1]].some(
      other => other?.groupID === tab.groupID
    )
    if (tab.groupID !== noGroupID && (from !== to || !besideGroup))
      tab.groupID = noGroupID
    this.#tidy()
  }

  async group(
    tabIDs: readonly number[],
    groupID: number | undefined,
    windowID: number
  ): Promise<number> {
    if (groupID == null) {
      groupID = this.#newID()
      this.groups.set(groupID, {title: '', windowID})
    }
    const group = this.groups.get(groupID)
    if (!group) throw Error(`no group ${groupID}`)
    const win = this.#window(group.windowID)
    // Chrome keeps strip order, whatever order the IDs come in.
    const tabs = tabIDs
      .map(tabID => this.#find(tabID))
      .toSorted((l, r) =>
        l.win === r.win
          ? l.index - r.index
          : Number(l.win !== win) - Number(r.win !== win)
      )
      .map(found => found.tab)
    const first = win.tabs.findIndex(tab => tab.groupID === groupID)
    // tabs left of an existing group join at its start, and the rest at its
    // end; a new group forms where its first tab is.
    const left =
      first === -1
        ? []
        : tabs.filter(
            tab => win.tabs.includes(tab) && win.tabs.indexOf(tab) < first
          )
    const right = tabs.filter(tab => !left.includes(tab))
    // the first tab in strip order, so nothing before it moves.
    const formAt = win.tabs.indexOf(tabs[0]!)
    for (const tab of tabs) {
      this.#remove(tab.tabID)
      tab.pinned = false
      tab.groupID = groupID
    }
    const start = win.tabs.findIndex(tab => tab.groupID === groupID)
    if (start === -1) {
      win.tabs.splice(formAt === -1 ? win.tabs.length : formAt, 0, ...tabs)
    } else {
      win.tabs.splice(start, 0, ...left)
      win.tabs.splice(
        win.tabs.findLastIndex(tab => tab.groupID === groupID) + 1,
        0,
        ...right
      )
    }
    this.#tidy()
    return groupID
  }

  async setGroupTitle(groupID: number, title: string): Promise<void> {
    const group = this.groups.get(groupID)
    if (!group) throw Error(`no group ${groupID}`)
    group.title = title
  }

  async closeTabs(tabIDs: readonly number[]): Promise<void> {
    for (const tabID of tabIDs) {
      this.#remove(tabID)
      this.closed.push(tabID)
    }
    this.#tidy()
  }

  #newID(): number {
    return this.#nextID++
  }

  #window(windowID: number): FakeWindow {
    const win = this.windows.find(win => win.windowID === windowID)
    if (!win) throw Error(`no window ${windowID}`)
    return win
  }

  #find(tabID: number): {win: FakeWindow; tab: FakeTab; index: number} {
    for (const win of this.windows) {
      const index = win.tabs.findIndex(tab => tab.tabID === tabID)
      if (index !== -1) return {win, tab: win.tabs[index]!, index}
    }
    throw Error(`no tab ${tabID}`)
  }

  #remove(tabID: number): FakeTab {
    const {win, index, tab} = this.#find(tabID)
    win.tabs.splice(index, 1)
    return tab
  }

  /**
   * Chrome joins a tab moved inside another group in its own window, and
   * fails a move inside a group in another window (see
   * src/test/e2e/group-edges.e2e.ts). diff never wants either, so the fake
   * fails both, and a test catches a diff that would.
   */
  #assertNotInsideGroup(
    win: Readonly<FakeWindow>,
    index: number,
    own: number
  ): void {
    const left = win.tabs[index - 1]?.groupID
    const right = win.tabs[index]?.groupID
    if (left != null && left !== noGroupID && left === right && left !== own)
      throw Error(`index ${index} is inside group ${left}`)
  }

  /** removes empty groups and windows, and checks the strip's rules. */
  #tidy(): void {
    this.windows = this.windows.filter(win => win.tabs.length)
    for (const [groupID, group] of this.groups) {
      const win = this.windows.find(win =>
        win.tabs.some(tab => tab.groupID === groupID)
      )
      if (!win) this.groups.delete(groupID)
      else group.windowID = win.windowID
    }
    for (const win of this.windows) {
      const pinned = pinnedCount(win)
      if (win.tabs.slice(pinned).some(tab => tab.pinned))
        throw Error('pinned tab after unpinned')
      const seen = new Set<number>()
      for (const [i, tab] of win.tabs.entries()) {
        if (
          tab.groupID === noGroupID ||
          win.tabs[i - 1]?.groupID === tab.groupID
        )
          continue
        if (seen.has(tab.groupID))
          throw Error(`group ${tab.groupID} isn't contiguous`)
        seen.add(tab.groupID)
      }
    }
  }
}

function pinnedCount(win: Readonly<FakeWindow>): number {
  return win.tabs.filter(tab => tab.pinned).length
}
