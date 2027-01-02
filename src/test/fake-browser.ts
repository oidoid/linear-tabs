// every method is async without awaiting, to keep `TabStrip`'s promise
// signatures, so require-await is off for the whole file.
/* eslint-disable @typescript-eslint/require-await */
import type {Snap, TabStrip} from '../core/model.ts'
import {noGroupID} from '../core/model.ts'
import {parse} from '../core/parse.ts'

export type FakeTab = {
  id: number
  url: string
  title: string
  pinned: boolean
  groupID: number
  /** still loading, so FakeChrome reports only a pending URL, and no title. */
  loading?: boolean
}

/** what Chromium reports for a tab opened with no URL. */
const newTabPageURL: string = 'chrome://newtab/'

export type FakeWin = {
  id: number
  tabs: FakeTab[]
  /** an incognito window, which only FakeChrome reports. */
  incognito?: boolean
  /** normal unless given; only FakeChrome reports another type, eg a popup. */
  type?: string
}

/**
 * an in-memory tab strip that enforces Chromium's rules: pinned tabs first,
 * groups contiguous, no index inside another group, and empty groups and
 * windows removed.
 */
export class FakeBrowser implements TabStrip {
  /**
   * a browser holding the windows, tabs, and tab groups a `.tabs` file reads as.
   */
  static of(text: string): FakeBrowser {
    const browser = new FakeBrowser()
    browser.add(text, false)
    return browser
  }

  /** where a URL opened in a new tab lands at once, like a fast redirect. */
  readonly redirects: Map<string, string> = new Map()
  /** every tab ID ever closed. */
  readonly closed: number[] = []
  wins: FakeWin[] = []
  /** the "Allow access to file URLs" setting. */
  allowsFileURLs: boolean = true
  readonly groups: Map<number, {title: string; winID: number}> = new Map()
  #nextID: number = 1

  async opensFileURLs(): Promise<boolean> {
    return await Promise.resolve(this.allowsFileURLs)
  }

  /** adds the windows a `.tabs` text reads as, private ones if incognito. */
  add(text: string, incognito: boolean): void {
    const result = parse(text)
    if (result.type === 'Failed')
      throw Error(`fixture doesn't parse: ${JSON.stringify(result.errors)}`)
    for (const win of result.wins) {
      const fake: FakeWin = {
        id: this.#newID(),
        tabs: [],
        ...(incognito && {incognito})
      }
      this.wins.push(fake)
      for (const node of win.nodes) {
        let groupID: number = noGroupID
        if (node.type === 'Group' && !node.pinned) {
          groupID = this.#newID()
          this.groups.set(groupID, {
            title: node.name,
            winID: fake.id
          })
        }
        const pinned = node.type === 'Group' && node.pinned
        for (const tab of node.type === 'Tab' ? [node] : node.tabs)
          fake.tabs.push({
            id: this.#newID(),
            url: tab.url,
            title: tab.title,
            pinned,
            groupID
          })
      }
    }
  }

  /**
   * opens windows a quit closed, with new IDs, as Chromium restores them.
   * groups are those the windows had.
   */
  reopen(
    wins: readonly Readonly<FakeWin>[],
    groups: ReadonlyMap<number, Readonly<{title: string}>>
  ): void {
    for (const win of wins) {
      const winID = this.#newID()
      const groupIDs = new Map<number, number>()
      for (const {groupID} of win.tabs) {
        if (groupID === noGroupID || groupIDs.has(groupID)) continue
        const id = this.#newID()
        groupIDs.set(groupID, id)
        this.groups.set(id, {title: groups.get(groupID)?.title ?? '', winID})
      }
      const tabs = win.tabs.map(tab => ({
        ...tab,
        id: this.#newID(),
        groupID: groupIDs.get(tab.groupID) ?? noGroupID
      }))
      this.wins.push({...win, id: winID, tabs})
    }
  }

  async querySnap(): Promise<Snap> {
    return {
      wins: this.wins.map(win => ({
        id: win.id,
        tabs: win.tabs.map(tab => ({...tab})),
        activeTabID: undefined
      })),
      groups: [...this.groups].map(([id, group]) => ({id, ...group}))
    }
  }

  async queryTab(tabID: number): Promise<{winID: number; index: number}> {
    const {win, index} = this.#find(tabID)
    return {winID: win.id, index}
  }

  async queryGroup(
    groupID: number
  ): Promise<{winID: number; first: number; last: number}> {
    const group = this.groups.get(groupID)
    if (!group) throw Error(`no group ${groupID}`)
    const win = this.#win(group.winID)
    return {
      winID: win.id,
      first: win.tabs.findIndex(tab => tab.groupID === groupID),
      last: win.tabs.findLastIndex(tab => tab.groupID === groupID)
    }
  }

  async createWin(
    seed: {readonly tabID: number} | {readonly url: string | undefined}
  ): Promise<{winID: number; tabID: number}> {
    const win: FakeWin = {id: this.#newID(), tabs: []}
    let tab: FakeTab
    if ('tabID' in seed) {
      tab = this.#remove(seed.tabID)
      tab.groupID = noGroupID
    } else
      tab = {
        id: this.#newID(),
        url: this.#land(seed.url),
        title: '',
        pinned: false,
        groupID: noGroupID
      }
    win.tabs.push(tab)
    this.wins.push(win)
    this.#tidy()
    return {winID: win.id, tabID: tab.id}
  }

  async createTab(winID: number, url: string | undefined): Promise<number> {
    const tab: FakeTab = {
      id: this.#newID(),
      url: this.#land(url),
      title: '',
      pinned: false,
      groupID: noGroupID
    }
    this.#win(winID).tabs.push(tab)
    return tab.id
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
    winID: number,
    index: number
  ): Promise<void> {
    const group = this.groups.get(groupID)
    if (!group) throw Error(`no group ${groupID}`)
    const from = this.#win(group.winID)
    const block = from.tabs.filter(tab => tab.groupID === groupID)
    const fromTabs = from.tabs
    from.tabs = from.tabs.filter(tab => tab.groupID !== groupID)
    const to = this.#win(winID)
    const at = Math.max(pinnedCount(to), Math.min(index, to.tabs.length))
    try {
      this.#assertNotInsideGroup(to, at, groupID)
    } catch (err) {
      from.tabs = fromTabs
      throw err
    }
    to.tabs.splice(at, 0, ...block)
    group.winID = winID
    this.#tidy()
  }

  async moveTab(tabID: number, winID: number, index: number): Promise<void> {
    const {win: from, index: fromIndex} = this.#find(tabID)
    const to = this.#win(winID)
    const tab = this.#remove(tabID)
    const pinned = pinnedCount(to)
    const at = tab.pinned
      ? Math.min(index, pinned)
      : Math.max(pinned, Math.min(index, to.tabs.length))
    try {
      this.#assertNotInsideGroup(to, at, tab.groupID)
    } catch (err) {
      // a failed move leaves the tab where it was, as Chromium does.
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
    winID: number
  ): Promise<number> {
    if (groupID == null) {
      groupID = this.#newID()
      this.groups.set(groupID, {title: '', winID})
    }
    const group = this.groups.get(groupID)
    if (!group) throw Error(`no group ${groupID}`)
    const win = this.#win(group.winID)
    // Chromium keeps strip order, whatever order the IDs come in.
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
      this.#remove(tab.id)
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

  /** the URL a new tab shows. */
  #land(url: string | undefined): string {
    return url == null ? newTabPageURL : (this.redirects.get(url) ?? url)
  }

  #newID(): number {
    return this.#nextID++
  }

  #win(winID: number): FakeWin {
    const win = this.wins.find(win => win.id === winID)
    if (!win) throw Error(`no window ${winID}`)
    return win
  }

  #find(tabID: number): {win: FakeWin; tab: FakeTab; index: number} {
    for (const win of this.wins) {
      const index = win.tabs.findIndex(tab => tab.id === tabID)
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
   * Chromium joins a tab moved inside another group in its own window, and
   * fails a move inside a group in another window (see
   * src/test/e2e/group-edges.e2e.ts). diff never wants either, so the fake
   * fails both, and a test catches a diff that would.
   */
  #assertNotInsideGroup(
    win: Readonly<FakeWin>,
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
    this.wins = this.wins.filter(win => win.tabs.length)
    for (const [groupID, group] of this.groups) {
      const win = this.wins.find(win =>
        win.tabs.some(tab => tab.groupID === groupID)
      )
      if (!win) this.groups.delete(groupID)
      else group.winID = win.id
    }
    for (const win of this.wins) {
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

function pinnedCount(win: Readonly<FakeWin>): number {
  return win.tabs.filter(tab => tab.pinned).length
}
