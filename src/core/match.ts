import type {
  Doc,
  Group,
  GroupSnap,
  Snap,
  Tab,
  TabSnap,
  Win,
  WinSnap
} from './model.ts'
import {noGroupID} from './model.ts'
import {isNewTab, newTabURL} from './url.ts'

/** how the file's windows, tabs, and groups correlate with the browser's. */
export type Matching = {
  windows: ReadonlyMap<Win, WinSnap>
  tabs: ReadonlyMap<Tab, TabSnap>
  groups: ReadonlyMap<Group, GroupSnap>
}

/** see the readme: Tab and Group Reuse. */
export function match(doc: Readonly<Doc>, snap: Readonly<Snap>): Matching {
  const windows = matchWindows(doc, snap)
  let tabs = matchTabs(doc, snap, windows)
  if (pairLeftoverWindows(doc, snap, windows, tabs))
    tabs = matchTabs(doc, snap, windows)
  return {windows, tabs, groups: matchGroups(doc, snap, windows, tabs)}
}

/** a window's tabs in order, pinned first. */
export function tabsOf(win: Readonly<Win>): Tab[] {
  return win.nodes.flatMap(node => (node.type === 'Tab' ? [node] : node.tabs))
}

/** the file's groups, excluding pinned sections, in order. */
export function groupsOf(doc: Readonly<Doc>): Group[] {
  return doc.wins.flatMap(win =>
    win.nodes.filter(node => node.type === 'Group' && !node.pinned)
  ) as Group[]
}

/**
 * cleans a title or group name so a line can hold it and read it back the
 * same (the `writing: cleaning:` tests).
 */
export function cleanName(text: string): string {
  return text.replace(/[\r\n\t]/g, ' ').trim()
}

/** compares every new tab URL as equal. */
function keyOf(url: string): string {
  return isNewTab(url) ? newTabURL : url
}

function countKeys(urls: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const url of urls)
    counts.set(keyOf(url), (counts.get(keyOf(url)) ?? 0) + 1)
  return counts
}

function matchWindows(
  doc: Readonly<Doc>,
  snap: Readonly<Snap>
): Map<Win, WinSnap> {
  const pairs: {
    fileIndex: number
    snapIndex: number
    overlap: number
    aligned: number
  }[] = []
  for (const [fileIndex, win] of doc.wins.entries()) {
    const fileTabs = tabsOf(win)
    const fileCounts = countKeys(fileTabs.map(tab => tab.url))
    const pinned = new Set(
      win.nodes.flatMap(node =>
        node.type === 'Group' && node.pinned ? node.tabs : []
      )
    )
    const grouped = new Set(
      win.nodes.flatMap(node =>
        node.type === 'Group' && !node.pinned ? node.tabs : []
      )
    )
    for (const [snapIndex, winSnap] of snap.windows.entries()) {
      let overlap = 0
      for (const [key, count] of countKeys(winSnap.tabs.map(tab => tab.url)))
        overlap += Math.min(count, fileCounts.get(key) ?? 0)
      if (!overlap) continue
      // breaks ties between windows of the same URLs, so a browser already
      // like the file matches it as is.
      const aligned = fileTabs.filter((tab, i) => {
        const tabSnap = winSnap.tabs[i]
        return (
          tabSnap &&
          keyOf(tabSnap.url) === keyOf(tab.url) &&
          tabSnap.pinned === pinned.has(tab) &&
          (tabSnap.groupID !== noGroupID) === grouped.has(tab)
        )
      }).length
      pairs.push({fileIndex, snapIndex, overlap, aligned})
    }
  }
  pairs.sort(
    (l, r) =>
      r.overlap - l.overlap ||
      r.aligned - l.aligned ||
      l.fileIndex - r.fileIndex ||
      l.snapIndex - r.snapIndex
  )
  const windows = new Map<Win, WinSnap>()
  const used = new Set<WinSnap>()
  for (const pair of pairs) {
    const win = doc.wins[pair.fileIndex]!
    const winSnap = snap.windows[pair.snapIndex]!
    if (windows.has(win) || used.has(winSnap)) continue
    windows.set(win, winSnap)
    used.add(winSnap)
  }
  // reuse windows holding only new tabs, such as the one Chrome opens at
  // startup, instead of asking to close them.
  const blanks = snap.windows.filter(
    winSnap =>
      !used.has(winSnap) && winSnap.tabs.every(tab => isNewTab(tab.url))
  )
  for (const win of doc.wins) {
    if (windows.has(win)) continue
    const winSnap = blanks.shift()
    if (!winSnap) break
    windows.set(win, winSnap)
  }
  return windows
}

/**
 * pairs file windows left unmatched with browser windows left unmatched, in
 * order, so a window whose tabs all changed is reused rather than closed and
 * recreated. a browser window qualifies only if it lives until the file
 * window's tabs arrive: the file window opens a tab, which comes before any
 * move, or it holds a tab that closes and won't leave first, being ungrouped
 * or in a group none of whose tabs is kept, which can't move as a block.
 * returns whether it paired any.
 */
function pairLeftoverWindows(
  doc: Readonly<Doc>,
  snap: Readonly<Snap>,
  windows: Map<Win, WinSnap>,
  tabs: ReadonlyMap<Tab, TabSnap>
): boolean {
  const matchedTabs = new Set(tabs.values())
  const keptGroupIDs = new Set([...matchedTabs].map(tab => tab.groupID))
  const stays = (tab: Readonly<TabSnap>): boolean =>
    !matchedTabs.has(tab) &&
    (tab.groupID === noGroupID || !keptGroupIDs.has(tab.groupID))
  const used = new Set(windows.values())
  const leftovers = snap.windows.filter(winSnap => !used.has(winSnap))
  let paired = false
  for (const win of doc.wins) {
    if (windows.has(win)) continue
    const opens = tabsOf(win).some(tab => !tabs.has(tab))
    const index = leftovers.findIndex(
      winSnap => opens || winSnap.tabs.some(stays)
    )
    if (index === -1) continue
    windows.set(win, leftovers.splice(index, 1)[0]!)
    paired = true
  }
  return paired
}

function matchTabs(
  doc: Readonly<Doc>,
  snap: Readonly<Snap>,
  windows: ReadonlyMap<Win, WinSnap>
): Map<Tab, TabSnap> {
  const tabs = new Map<Tab, TabSnap>()
  for (const [win, winSnap] of windows)
    pairTabs(tabs, tabsOf(win), winSnap.tabs)
  // then across windows, so a tab that changes window moves instead of
  // reloading.
  const matched = new Set(tabs.values())
  pairTabs(
    tabs,
    doc.wins.flatMap(tabsOf).filter(tab => !tabs.has(tab)),
    snap.windows
      .flatMap(winSnap => winSnap.tabs)
      .filter(tab => !matched.has(tab))
  )
  return tabs
}

/** pairs the k-th occurrence of a URL on each side. */
function pairTabs(
  tabs: Map<Tab, TabSnap>,
  fileTabs: readonly Tab[],
  snapTabs: readonly TabSnap[]
): void {
  const queues = Map.groupBy(snapTabs, tab => keyOf(tab.url))
  for (const tab of fileTabs) {
    const tabSnap = queues.get(keyOf(tab.url))?.shift()
    if (tabSnap) tabs.set(tab, tabSnap)
  }
}

function matchGroups(
  doc: Readonly<Doc>,
  snap: Readonly<Snap>,
  windows: ReadonlyMap<Win, WinSnap>,
  tabs: ReadonlyMap<Tab, TabSnap>
): Map<Group, GroupSnap> {
  const groups = groupsOf(doc)
  const pairs: {
    group: Group
    groupSnap: GroupSnap
    fileIndex: number
    snapIndex: number
    shared: number
    sameName: boolean
  }[] = []
  for (const [fileIndex, group] of groups.entries()) {
    for (const [snapIndex, groupSnap] of snap.groups.entries()) {
      const shared = group.tabs.filter(
        tab => tabs.get(tab)?.groupID === groupSnap.groupID
      ).length
      if (!shared) continue
      const sameName = cleanName(group.name) === cleanName(groupSnap.title)
      pairs.push({group, groupSnap, fileIndex, snapIndex, shared, sameName})
    }
  }
  pairs.sort(
    (l, r) =>
      r.shared - l.shared ||
      Number(r.sameName) - Number(l.sameName) ||
      l.fileIndex - r.fileIndex ||
      l.snapIndex - r.snapIndex
  )
  const matched = new Map<Group, GroupSnap>()
  const used = new Set<GroupSnap>()
  for (const pair of pairs) {
    if (matched.has(pair.group) || used.has(pair.groupSnap)) continue
    matched.set(pair.group, pair.groupSnap)
    used.add(pair.groupSnap)
  }
  pairLeftoverGroups(doc, snap, windows, tabs, matched, used)
  return matched
}

/**
 * pairs groups left unmatched within each matched window, by name and then
 * in order, so a group whose tabs all changed is kept and renamed rather than
 * replaced. a browser group qualifies only if it holds a tab that closes:
 * Chrome removes a group once it's empty, before the new tabs could join.
 */
function pairLeftoverGroups(
  doc: Readonly<Doc>,
  snap: Readonly<Snap>,
  windows: ReadonlyMap<Win, WinSnap>,
  tabs: ReadonlyMap<Tab, TabSnap>,
  matched: Map<Group, GroupSnap>,
  used: Set<GroupSnap>
): void {
  const matchedTabs = new Set(tabs.values())
  for (const win of doc.wins) {
    const winSnap = windows.get(win)
    if (!winSnap) continue
    const closingGroupIDs = new Set(
      winSnap.tabs.filter(tab => !matchedTabs.has(tab)).map(tab => tab.groupID)
    )
    const leftovers = snap.groups.filter(
      groupSnap =>
        groupSnap.windowID === winSnap.windowID &&
        !used.has(groupSnap) &&
        closingGroupIDs.has(groupSnap.groupID)
    )
    const groups = win.nodes.filter(
      (node): node is Group =>
        node.type === 'Group' && !node.pinned && !matched.has(node)
    )
    for (const sameName of [true, false])
      for (const group of groups) {
        if (matched.has(group)) continue
        const index = leftovers.findIndex(
          groupSnap =>
            !sameName || cleanName(groupSnap.title) === cleanName(group.name)
        )
        if (index === -1) continue
        const groupSnap = leftovers.splice(index, 1)[0]!
        matched.set(group, groupSnap)
        used.add(groupSnap)
      }
  }
}
