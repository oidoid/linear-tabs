import {cleanName, groupsOf, match, tabsOf} from './match.ts'
import type {Doc, Group, Snap, Tab, TabSnap, Win} from './model.ts'
import {noGroupID} from './model.ts'
import {isNewTab} from './url.ts'

/** a window, tab, or tab group that an earlier op creates. */
export type NewRef = `new-${number}`
export type TabRef = number | NewRef
export type WinRef = number | NewRef
export type GroupRef = number | NewRef

/** where a tab or group goes, resolved against the live browser. */
export type Anchor =
  | {type: 'Start'}
  | {type: 'AfterTab'; tab: TabRef}
  | {type: 'AfterGroup'; groupID: number}

/** what a new window opens with. */
export type Seed =
  | {type: 'Move'; tabID: number}
  | {type: 'Open'; tab: NewRef; url: string}
  /** a placeholder tab, closed at the end, for a window of moved groups. */
  | {type: 'Blank'; tab: NewRef}

export type Op =
  | {
      type: 'CreateWin'
      win: NewRef
      seed: Seed
    }
  | {
      type: 'CreateTab'
      tab: NewRef
      win: WinRef
      url: string
    }
  | {type: 'SetPinned'; tab: TabRef; pinned: boolean}
  | {type: 'Ungroup'; tabIDs: number[]}
  | {
      type: 'MoveGroup'
      groupID: number
      win: WinRef
      after: Anchor
    }
  | {
      type: 'Move'
      tab: TabRef
      win: WinRef
      after: Anchor
    }
  | {
      type: 'Group'
      tabs: TabRef[]
      group: GroupRef
      win: WinRef
    }
  | {
      type: 'SetGroupTitle'
      group: GroupRef
      title: string
    }
  | {type: 'CloseTabs'; tabs: TabRef[]}

/** what a file edit would close, for the confirmation (readme: Safety). */
export type Closing = {
  tabs: TabSnap[]
  wins: WinCount[]
}

/** a window and its tab count, as a confirm counts them. */
export type WinCount = {
  /** 1-based, in the browser or the file. */
  position: number
  tabs: number
  /**
   * of only new tabs: counts in a confirm's heading but doesn't by itself ask
   * (core/ask.ts).
   */
  blank: boolean
}

/**
 * ops that turn the browser into the doc, moving matched tabs instead of
 * reloading them and keeping matched groups (readme: .tabs ↔ Browser Sync).
 */
export function diff(snap: Readonly<Snap>, doc: Readonly<Doc>): Op[] {
  const matching = match(doc, snap)
  let count = 0
  const newRef = (): NewRef => `new-${count++}`
  const winRefs = new Map<Win, WinRef>()
  for (const win of doc.wins)
    winRefs.set(win, matching.wins.get(win)?.id ?? newRef())
  const tabRefs = new Map<Tab, TabRef>()
  for (const tab of doc.wins.flatMap(tabsOf))
    tabRefs.set(tab, matching.tabs.get(tab)?.id ?? newRef())
  const groupRefs = new Map<Group, GroupRef>()
  for (const group of groupsOf(doc))
    groupRefs.set(group, matching.groups.get(group)?.id ?? newRef())

  // tabs already in their matched group, which move with it as a block.
  const staying = new Set<Tab>()
  for (const [group, groupSnap] of matching.groups)
    for (const tab of group.tabs)
      if (matching.tabs.get(tab)?.groupID === groupSnap.id) staying.add(tab)

  const snapTabs = new Map(
    snap.wins.flatMap(win =>
      win.tabs.map(tab => [tab.id, {tab, winID: win.id}] as const)
    )
  )
  const ops: Op[] = []
  const created = new Set<Tab>()
  const blanks: NewRef[] = []
  const seeds = new Set<Tab>()
  // windows whose order an earlier op may change.
  const touched = new Set<WinRef>()

  // 1. new windows.
  for (const win of doc.wins) {
    const winRef = winRefs.get(win)!
    if (matching.wins.has(win)) continue
    touched.add(winRef)
    const tabs = tabsOf(win)
    const moving = tabs.find(tab => matching.tabs.has(tab) && !staying.has(tab))
    const opening = tabs.find(tab => !matching.tabs.has(tab))
    let seed: Seed
    if (moving) {
      seeds.add(moving)
      seed = {type: 'Move', tabID: matching.tabs.get(moving)!.id}
      touched.add(snapTabs.get(seed.tabID)!.winID)
    } else if (opening) {
      created.add(opening)
      seed = {
        type: 'Open',
        tab: tabRefs.get(opening) as NewRef,
        url: opening.url
      }
    } else {
      const tab = newRef()
      blanks.push(tab)
      seed = {type: 'Blank', tab}
    }
    ops.push({type: 'CreateWin', win: winRef as NewRef, seed})
  }

  // 2. new tabs.
  for (const win of doc.wins) {
    for (const tab of tabsOf(win)) {
      if (matching.tabs.has(tab) || created.has(tab)) continue
      created.add(tab)
      touched.add(winRefs.get(win)!)
      ops.push({
        type: 'CreateTab',
        tab: tabRefs.get(tab) as NewRef,
        win: winRefs.get(win)!,
        url: tab.url
      })
    }
  }

  // 3. pins, and 4. tabs leaving their group. pinning also ungroups.
  const ungroup: number[] = []
  for (const win of doc.wins) {
    for (const node of win.nodes) {
      const group = node.type === 'Group' && !node.pinned ? node : undefined
      const pinned = node.type === 'Group' && node.pinned
      for (const tab of node.type === 'Tab' ? [node] : node.tabs) {
        const tabSnap = matching.tabs.get(tab)
        const current = tabSnap ?? {pinned: false, groupID: noGroupID}
        if (current.pinned !== pinned) {
          touched.add(winRefs.get(win)!)
          if (tabSnap) touched.add(snapTabs.get(tabSnap.id)!.winID)
          ops.push({type: 'SetPinned', tab: tabRefs.get(tab)!, pinned})
        }
        const groupID = group && matching.groups.get(group)?.id
        if (
          tabSnap &&
          !pinned &&
          !seeds.has(tab) &&
          tabSnap.groupID !== noGroupID &&
          tabSnap.groupID !== groupID
        ) {
          touched.add(winRefs.get(win)!)
          touched.add(snapTabs.get(tabSnap.id)!.winID)
          ungroup.push(tabSnap.id)
        }
      }
    }
  }
  if (ungroup.length) ops.push({type: 'Ungroup', tabIDs: ungroup})

  // 5 and 6. groups and tabs into place, left to right, each after the one
  // before it, so no tab lands inside another group.
  const targetWins = new Map<number, Win>()
  for (const win of doc.wins)
    for (const tab of tabsOf(win)) {
      const tabSnap = matching.tabs.get(tab)
      if (tabSnap) targetWins.set(tabSnap.id, win)
    }
  const joins: Op[] = []
  const reorders: Op[] = []
  for (const win of doc.wins) {
    const winRef = winRefs.get(win)!
    const groups = win.nodes.filter(
      node => node.type === 'Group' && !node.pinned
    ) as Group[]
    const joiners = new Map(
      groups.map(group => [group, group.tabs.filter(tab => !staying.has(tab))])
    )
    const inPlace =
      !touched.has(winRef) &&
      groups.every(
        group => matching.groups.has(group) && !joiners.get(group)!.length
      ) &&
      sameIDs(
        snap.wins
          .find(winSnap => winSnap.id === winRef)!
          .tabs.filter(tab => targetWins.get(tab.id) === win)
          .map(tab => tab.id),
        tabsOf(win).map(tab => tabRefs.get(tab)!)
      )
    if (inPlace) continue

    let after: Anchor = {type: 'Start'}
    // after the node before, in file order: once that node is in place, a
    // group edge, where an earlier join can't have moved another group.
    let tail: Anchor = {type: 'Start'}
    for (const node of win.nodes) {
      const nodeStart = tail
      const nodeTabs = node.type === 'Tab' ? [node] : node.tabs
      tail = {type: 'AfterTab', tab: tabRefs.get(nodeTabs.at(-1)!)!}
      const groupSnap =
        node.type === 'Group' && !node.pinned
          ? matching.groups.get(node)
          : undefined
      if (node.type === 'Group' && !node.pinned && groupSnap) {
        ops.push({
          type: 'MoveGroup',
          groupID: groupSnap.id,
          win: winRef,
          after
        })
        after = {type: 'AfterGroup', groupID: groupSnap.id}
        const tabs = joiners.get(node)!
        for (const tab of tabs) {
          ops.push({
            type: 'Move',
            tab: tabRefs.get(tab)!,
            win: winRef,
            after
          })
          after = {type: 'AfterTab', tab: tabRefs.get(tab)!}
        }
        if (tabs.length)
          joins.push({
            type: 'Group',
            tabs: tabs.map(tab => tabRefs.get(tab)!),
            group: groupSnap.id,
            win: winRef
          })
        // joining appends to the group, so put its tabs in order after.
        const joined = [
          ...node.tabs
            .filter(tab => staying.has(tab))
            .sort(
              (l, r) =>
                indexOf(snap, l, matching.tabs) -
                indexOf(snap, r, matching.tabs)
            ),
          ...tabs
        ]
        if (joined.some((tab, i) => tab !== node.tabs[i])) {
          let member = nodeStart
          for (const tab of node.tabs) {
            reorders.push({
              type: 'Move',
              tab: tabRefs.get(tab)!,
              win: winRef,
              after: member
            })
            member = {type: 'AfterTab', tab: tabRefs.get(tab)!}
          }
        }
        continue
      }
      const tabs = node.type === 'Tab' ? [node] : node.tabs
      for (const tab of tabs) {
        ops.push({
          type: 'Move',
          tab: tabRefs.get(tab)!,
          win: winRef,
          after
        })
        after = {type: 'AfterTab', tab: tabRefs.get(tab)!}
      }
      if (node.type === 'Group' && !node.pinned)
        joins.push({
          type: 'Group',
          tabs: tabs.map(tab => tabRefs.get(tab)!),
          group: groupRefs.get(node)!,
          win: winRef
        })
    }
  }

  // 7. groups.
  ops.push(...joins, ...reorders)

  // 8. group names, cleaned as the browser's are, so a tab or edge space in
  // the file's name can't rename the group on every pass.
  for (const group of groupsOf(doc)) {
    const groupSnap = matching.groups.get(group)
    const name = cleanName(group.name)
    if (groupSnap ? cleanName(groupSnap.title) === name : name === '') continue
    ops.push({
      type: 'SetGroupTitle',
      group: groupRefs.get(group)!,
      title: name
    })
  }

  // 9. closes. a window closes when its last tab closes or moves.
  const matched = new Set(matching.tabs.values())
  const closing = [
    ...snap.wins.flatMap(win =>
      win.tabs.filter(tab => !tab.own && !matched.has(tab)).map(tab => tab.id)
    ),
    ...blanks
  ]
  if (closing.length) ops.push({type: 'CloseTabs', tabs: closing})
  return ops
}

/**
 * what applying the doc closes: tabs, and windows whose every tab closes. a
 * window whose tabs move elsewhere isn't lost, even if it goes.
 */
export function readClosing(snap: Readonly<Snap>, doc: Readonly<Doc>): Closing {
  const matching = match(doc, snap)
  const matchedTabs = new Set(matching.tabs.values())
  // a window the file reuses stays open, even when all its tabs change.
  const reused = new Set(matching.wins.values())
  const tabs = snap.wins
    .flatMap(win => win.tabs)
    .filter(tab => !tab.own && !matchedTabs.has(tab))
  const wins = snap.wins.flatMap((win, i) =>
    !reused.has(win) && win.tabs.every(tab => !tab.own && !matchedTabs.has(tab))
      ? [
          {
            position: i + 1,
            tabs: win.tabs.length,
            blank: win.tabs.every(tab => isNewTab(tab.url))
          }
        ]
      : []
  )
  return {tabs, wins}
}

/** what a file edit would open: tabs and windows (readme: Safety). */
export type Opening = {
  tabs: Tab[]
  wins: WinCount[]
}

/**
 * file tabs and windows nothing in the browser matches, so the edit opens
 * them. like a closing window, a new window of only new tabs is blank.
 */
export function readOpening(snap: Readonly<Snap>, doc: Readonly<Doc>): Opening {
  const matching = match(doc, snap)
  const tabs = doc.wins.flatMap(tabsOf).filter(tab => !matching.tabs.has(tab))
  const wins = doc.wins.flatMap((win, i) =>
    !matching.wins.has(win)
      ? [
          {
            position: i + 1,
            tabs: tabsOf(win).length,
            blank: tabsOf(win).every(tab => isNewTab(tab.url))
          }
        ]
      : []
  )
  return {tabs, wins}
}

/**
 * the changes a confirm lists as counts: they have no URL list of their own.
 */
export type OtherChanges = {
  /** existing tabs that change place, a moved group's included. */
  moves: number
  /** existing tabs pinned or unpinned. */
  pins: number
  /** tabs grouped or ungrouped, and groups renamed. */
  groups: number
}

/**
 * counts what a change does besides open and close, for a confirm's summary.
 * moves come from the snap and doc, not the ops, since diff moves every tab
 * of a window it touches, even ones already in place.
 */
export function readOtherChanges(
  snap: Readonly<Snap>,
  doc: Readonly<Doc>,
  ops: readonly Op[]
): OtherChanges {
  let pins = 0
  let groups = 0
  for (const op of ops) {
    if (op.type === 'SetPinned' && typeof op.tab === 'number') pins++
    else if (op.type === 'Group') groups += op.tabs.length
    else if (op.type === 'Ungroup') groups += op.tabIDs.length
    else if (op.type === 'SetGroupTitle') groups++
  }
  return {moves: countMoves(snap, doc), pins, groups}
}

/**
 * existing tabs that change place: each that changes window, plus the fewest
 * within a window that must move for the rest to keep their order. opens,
 * closes, and one tab moving past others don't count the others.
 */
function countMoves(snap: Readonly<Snap>, doc: Readonly<Doc>): number {
  const matching = match(doc, snap)
  const was = new Map<TabSnap, {winID: number; index: number}>()
  for (const winSnap of snap.wins)
    for (const [index, tabSnap] of winSnap.tabs.entries())
      was.set(tabSnap, {winID: winSnap.id, index})
  let moves = 0
  for (const win of doc.wins) {
    const winID = matching.wins.get(win)?.id
    const kept: number[] = []
    for (const tab of tabsOf(win)) {
      const tabSnap = matching.tabs.get(tab)
      if (!tabSnap) continue
      // every matched tab is in a snap window, so it has a place.
      const from = was.get(tabSnap)!
      if (from.winID === winID) kept.push(from.index)
      else moves++
    }
    moves += kept.length - longestRising(kept)
  }
  return moves
}

/** the length of the longest strictly rising subsequence. */
function longestRising(nums: readonly number[]): number {
  // tails[i]: the least last num of a rising run of length i + 1.
  const tails: number[] = []
  for (const num of nums) {
    let lo = 0
    let hi = tails.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (tails[mid]! < num) lo = mid + 1
      else hi = mid
    }
    tails[lo] = num
  }
  return tails.length
}

function sameIDs(
  current: readonly number[],
  target: readonly TabRef[]
): boolean {
  return (
    current.length === target.length &&
    current.every((id, i) => id === target[i])
  )
}

function indexOf(
  snap: Readonly<Snap>,
  tab: Readonly<Tab>,
  tabs: ReadonlyMap<Tab, TabSnap>
): number {
  const tabSnap = tabs.get(tab)!
  for (const win of snap.wins) {
    const i = win.tabs.indexOf(tabSnap)
    if (i !== -1) return i
  }
  return -1
}
