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

/** how the file's windows, tabs, and tab groups correlate with the browser's. */
export type Matching = {
  wins: ReadonlyMap<Win, WinSnap>
  tabs: ReadonlyMap<Tab, TabSnap>
  groups: ReadonlyMap<Group, GroupSnap>
}

/** see the readme: .tabs ↔ Browser Sync. */
export function match(doc: Readonly<Doc>, snap: Readonly<Snap>): Matching {
  const wins = matchWins(doc, snap)
  let tabs = matchTabs(doc, snap, wins)
  if (pairLeftoverWins(doc, snap, wins, tabs)) tabs = matchTabs(doc, snap, wins)
  return {wins, tabs, groups: matchGroups(doc, snap, wins, tabs)}
}

/** the snap with each tab in urlsByTabID showing that URL instead. */
export function withURLs(
  snap: Readonly<Snap>,
  urlsByTabID: ReadonlyMap<number, string>
): Snap {
  return {
    ...snap,
    wins: snap.wins.map(win => ({
      ...win,
      tabs: win.tabs.map(tab => ({
        ...tab,
        url: urlsByTabID.get(tab.id) ?? tab.url
      }))
    }))
  }
}

/** a window's tabs in order, pinned first. */
export function tabsOf(win: Readonly<Win>): Tab[] {
  return win.nodes.flatMap(node => (node.type === 'Tab' ? [node] : node.tabs))
}

/** the file's groups, excluding pinned groups, in order. */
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

function matchWins(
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
    for (const [snapIndex, winSnap] of snap.wins.entries()) {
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
  const wins = new Map<Win, WinSnap>()
  const used = new Set<WinSnap>()
  for (const pair of pairs) {
    const win = doc.wins[pair.fileIndex]!
    const winSnap = snap.wins[pair.snapIndex]!
    if (wins.has(win) || used.has(winSnap)) continue
    wins.set(win, winSnap)
    used.add(winSnap)
  }
  // reuse windows holding only new tabs, such as the one Chromium opens at
  // startup, instead of asking to close them.
  const blanks = snap.wins.filter(
    winSnap =>
      !used.has(winSnap) && winSnap.tabs.every(tab => isNewTab(tab.url))
  )
  for (const win of doc.wins) {
    if (wins.has(win)) continue
    const winSnap = blanks.shift()
    if (!winSnap) break
    wins.set(win, winSnap)
  }
  return wins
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
function pairLeftoverWins(
  doc: Readonly<Doc>,
  snap: Readonly<Snap>,
  wins: Map<Win, WinSnap>,
  tabs: ReadonlyMap<Tab, TabSnap>
): boolean {
  const matchedTabs = new Set(tabs.values())
  const keptGroupIDs = new Set([...matchedTabs].map(tab => tab.groupID))
  const stays = (tab: Readonly<TabSnap>): boolean =>
    !matchedTabs.has(tab) &&
    (tab.groupID === noGroupID || !keptGroupIDs.has(tab.groupID))
  const used = new Set(wins.values())
  const leftovers = snap.wins.filter(winSnap => !used.has(winSnap))
  let paired = false
  for (const win of doc.wins) {
    if (wins.has(win)) continue
    const opens = tabsOf(win).some(tab => !tabs.has(tab))
    const index = leftovers.findIndex(
      winSnap => opens || winSnap.tabs.some(stays)
    )
    if (index === -1) continue
    wins.set(win, leftovers.splice(index, 1)[0]!)
    paired = true
  }
  return paired
}

function matchTabs(
  doc: Readonly<Doc>,
  snap: Readonly<Snap>,
  wins: ReadonlyMap<Win, WinSnap>
): Map<Tab, TabSnap> {
  const tabs = new Map<Tab, TabSnap>()
  for (const [win, winSnap] of wins) pairTabs(tabs, tabsOf(win), winSnap.tabs)
  // then across windows, so a tab that changes window moves instead of
  // reloading.
  const matched = new Set(tabs.values())
  pairTabs(
    tabs,
    doc.wins.flatMap(tabsOf).filter(tab => !tabs.has(tab)),
    snap.wins.flatMap(winSnap => winSnap.tabs).filter(tab => !matched.has(tab))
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
  wins: ReadonlyMap<Win, WinSnap>,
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
        tab => tabs.get(tab)?.groupID === groupSnap.id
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
  pairLeftoverGroups(doc, snap, wins, tabs, matched, used)
  return matched
}

/**
 * pairs groups left unmatched within each matched window, by name and then
 * in order, so a group whose tabs all changed is kept and renamed rather than
 * replaced. a browser group qualifies only if it holds a tab that closes:
 * Chromium removes a group once it's empty, before the new tabs could join.
 */
function pairLeftoverGroups(
  doc: Readonly<Doc>,
  snap: Readonly<Snap>,
  wins: ReadonlyMap<Win, WinSnap>,
  tabs: ReadonlyMap<Tab, TabSnap>,
  matched: Map<Group, GroupSnap>,
  used: Set<GroupSnap>
): void {
  const matchedTabs = new Set(tabs.values())
  for (const win of doc.wins) {
    const winSnap = wins.get(win)
    if (!winSnap) continue
    const closingGroupIDs = new Set(
      winSnap.tabs.filter(tab => !matchedTabs.has(tab)).map(tab => tab.groupID)
    )
    const leftovers = snap.groups.filter(
      groupSnap =>
        groupSnap.winID === winSnap.id &&
        !used.has(groupSnap) &&
        closingGroupIDs.has(groupSnap.id)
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
