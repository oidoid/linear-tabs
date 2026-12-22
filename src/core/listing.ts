import type {Matching} from './match.ts'
import {match, tabsOf} from './match.ts'
import {escapeGroupName, escapeTitle, tabLineText} from './merge.ts'
import type {Doc, Snap, Tab, TabSnap, Win, WinSnap} from './model.ts'
import {noGroupID} from './model.ts'
import {trimName} from './parse.ts'
import {collapseDiff, diffLines, lineEndingsNote} from './text-diff.ts'

/**
 * one line of a confirm's unified diff: a window, tab, or tab group in .tabs
 * form, marked as closing (-), opening (+), moving here from another window
 * (→), or unchanged context; a gap where an unchanged run is collapsed; or,
 * for a Write File…'s diff of its text, a line of the file as is. a closing
 * window, or a closing or moving tab, carries the IDs a click shows it by.
 */
export type ListLine = {indent: string; text: string} & (
  | {mark: '-'; kind: 'Window'; winID: number}
  | {mark: '-' | '→'; kind: 'Tab'; winID: number; tabID: number}
  | {mark: '-'; kind: 'Group'}
  | {mark: '+' | ' '; kind: 'Window' | 'Group' | 'Tab'}
  | {mark: '-' | '+' | ' '; kind: 'Gap' | 'Text'}
)

/** unchanged lines kept on each side of a change. */
export const ctxLines: number = 1

/** the format's indent. */
const unit: string = '  '

/** a list as the plaintext it shows, one line each. */
export function listText(lines: readonly ListLine[]): string {
  return lines.map(ln => `${ln.mark} ${ln.indent}${ln.text}`).join('\n')
}

/**
 * what a file edit changes, as one diff in the order the browser ends up in,
 * the file's. each affected window is a block headed by its title: a reused
 * window's from its active tab, a new one's from its first tab, and a closing
 * one's from its active tab. tabs that open are marked + in place; tabs that
 * close are marked - where they were, after the tab they followed in the
 * browser; and tabs that change window are marked → where they end up only, so
 * a tab that stays open never looks like it closes.
 */
export function listChanges(
  snap: Readonly<Snap>,
  doc: Readonly<Doc>
): ListLine[] {
  const matching = match(doc, snap)
  const matchedTabs = new Set(matching.tabs.values())
  const docWinBySnap = new Map(
    [...matching.wins].map(([win, snapWin]) => [snapWin, win])
  )
  const keptGroupIDs = readKeptGroupIDs(matching)
  const winIDsByTab = new Map(
    snap.wins.flatMap(snapWin =>
      snapWin.tabs.map(tab => [tab, snapWin.id] as const)
    )
  )
  const blocks = doc.wins.map(win => {
    const snapWin = matching.wins.get(win)
    return snapWin
      ? reusedWin(snap, win, snapWin, matching.tabs, keptGroupIDs, winIDsByTab)
      : newWin(win, matching.tabs, winIDsByTab)
  })
  // a closing window goes after the block of the browser window before it.
  let at = 0
  const placed: {after: number; lines: ListLine[]}[] = []
  for (const snapWin of snap.wins) {
    const win = docWinBySnap.get(snapWin)
    if (win) at = doc.wins.indexOf(win) + 1
    else
      placed.push({
        after: at,
        lines: closingWin(snap, snapWin, matchedTabs, keptGroupIDs)
      })
  }
  const lines: ListLine[] = []
  for (let i = 0; i <= blocks.length; i++) {
    for (const block of placed)
      if (block.after === i) lines.push(...collapse(block.lines))
    const block = blocks[i]
    if (block?.some(ln => ln.mark !== ' ')) lines.push(...collapse(block))
  }
  return lines
}

/**
 * a window the file reuses: the file's lines, with the browser's closing tabs
 * placed beside their pin or group mates that stay, after the one before or
 * else before the one after; a pin or group closing whole is its own block,
 * after the tab before it.
 */
function reusedWin(
  snap: Readonly<Snap>,
  win: Readonly<Win>,
  snapWin: Readonly<WinSnap>,
  tabMatches: ReadonlyMap<unknown, TabSnap>,
  keptGroupIDs: ReadonlySet<number>,
  winIDsByTab: ReadonlyMap<TabSnap, number>
): ListLine[] {
  const matchedTabs = new Set(tabMatches.values())
  // undefined for a window with no tab a snap could read, eg all loading.
  const active: TabSnap | undefined =
    snapWin.tabs.find(tab => tab.id === snapWin.activeTabID) ?? snapWin.tabs[0]
  const after = new Map<TabSnap | undefined, ListLine[]>()
  const before = new Map<TabSnap, ListLine[]>()
  const add = (
    map: Map<TabSnap | undefined, ListLine[]>,
    key: Readonly<TabSnap> | undefined,
    lines: readonly ListLine[]
  ): void => void map.set(key, [...(map.get(key) ?? []), ...lines])
  // a mate counts only while it's still in a pin or group in the file.
  const blockedInFile = new Set<TabSnap>()
  for (const node of win.nodes)
    if (node.type === 'Group')
      for (const tab of node.tabs) {
        const snapTab = tabMatches.get(tab)
        if (snapTab) blockedInFile.add(snapTab)
      }
  // tabs listed in this window, which a closing tab can follow; one that moves
  // is listed elsewhere, so a tab placed after it would be left out.
  const staying = new Set(tabsOf(win).map(tab => tabMatches.get(tab)))
  const tabs = snapWin.tabs
  for (let at = 0; at < tabs.length;) {
    const tab = tabs[at]!
    if (matchedTabs.has(tab)) {
      at++
      continue
    }
    const key = blockKey(tab)
    // a closing run within one block.
    let end = at + 1
    while (
      end < tabs.length &&
      !matchedTabs.has(tabs[end]!) &&
      blockKey(tabs[end]!) === key
    )
      end++
    const run = tabs.slice(at, end)
    const mates =
      key == null
        ? []
        : tabs.filter(
            other =>
              blockKey(other) === key &&
              matchedTabs.has(other) &&
              blockedInFile.has(other)
          )
    const prevMate = mates.findLast(mate => tabs.indexOf(mate) < at)
    const nextMate = mates.find(mate => tabs.indexOf(mate) >= end)
    const indentLvl = key == null ? 1 : 2
    const lines = run.map(closing => closingTab(snapWin, closing, indentLvl))
    if (prevMate) add(after, prevMate, lines)
    else if (nextMate) add(before, nextMate, lines)
    else {
      const prev = tabs.slice(0, at).findLast(other => staying.has(other))
      add(
        after,
        prev,
        key == null ? lines : [closingGroup(snap, tab, keptGroupIDs), ...lines]
      )
    }
    at = end
  }
  const lines: ListLine[] = [
    {
      mark: ' ',
      indent: '',
      kind: 'Window',
      text: `Window - ${active ? escapeTitle(active.title) || active.url : ''}`
    },
    ...(after.get(undefined) ?? [])
  ]
  const pushTab = (
    text: string,
    snapTab: Readonly<TabSnap> | undefined,
    indentLvl: number
  ): void => {
    if (snapTab) lines.push(...(before.get(snapTab) ?? []))
    lines.push(fileTab(text, snapTab, snapWin.id, winIDsByTab, indentLvl))
    if (snapTab) lines.push(...(after.get(snapTab) ?? []))
  }
  for (const node of win.nodes) {
    if (node.type === 'Tab') {
      pushTab(node.line.text, tabMatches.get(node), 1)
      continue
    }
    const opens = node.tabs.every(tab => !tabMatches.has(tab))
    lines.push(fileGroup(node.pinned, node.heading?.text, node.name, opens))
    for (const tab of node.tabs) pushTab(tab.line.text, tabMatches.get(tab), 2)
  }
  return lines
}

/**
 * a tab's pin or group block in the browser; undefined when it's in neither.
 */
function blockKey(tab: Readonly<TabSnap>): string | undefined {
  return tab.pinned
    ? 'pin'
    : tab.groupID !== noGroupID
      ? `${tab.groupID}`
      : undefined
}

/**
 * the line over a pin's or group's closing tabs: closing too, unless some of its
 * tabs keep it in another window.
 */
function closingGroup(
  snap: Readonly<Snap>,
  tab: Readonly<TabSnap>,
  keptGroupIDs: ReadonlySet<number>
): ListLine {
  const title = snap.groups.find(group => group.id === tab.groupID)?.title ?? ''
  return {
    mark: !tab.pinned && keptGroupIDs.has(tab.groupID) ? ' ' : '-',
    indent: unit,
    kind: 'Group',
    text: tab.pinned ? 'pin' : escapeGroupName(title)
  }
}

/** a window the file opens, and any tabs that move to it. */
function newWin(
  win: Readonly<Win>,
  tabMatches: ReadonlyMap<unknown, TabSnap>,
  winIDsByTab: ReadonlyMap<TabSnap, number>
): ListLine[] {
  const first = tabsOf(win)[0]
  const lines: ListLine[] = [
    {
      mark: '+',
      indent: '',
      kind: 'Window',
      text: `Window - ${first ? first.title || first.url : ''}`
    }
  ]
  const pushTab = (tab: Readonly<Tab>, indentLvl: number): void =>
    void lines.push(
      fileTab(
        tab.line.text,
        tabMatches.get(tab),
        undefined,
        winIDsByTab,
        indentLvl
      )
    )
  for (const node of win.nodes) {
    if (node.type === 'Tab') {
      pushTab(node, 1)
      continue
    }
    const opens = node.tabs.every(tab => !tabMatches.has(tab))
    lines.push(fileGroup(node.pinned, node.heading?.text, node.name, opens))
    for (const tab of node.tabs) pushTab(tab, 2)
  }
  return lines
}

/**
 * a browser window nothing in the file reuses: it and its closing tabs, in
 * browser order. a tab that moves to another window is listed there.
 */
function closingWin(
  snap: Readonly<Snap>,
  snapWin: Readonly<WinSnap>,
  matchedTabs: ReadonlySet<TabSnap>,
  keptGroupIDs: ReadonlySet<number>
): ListLine[] {
  const active =
    snapWin.tabs.find(tab => tab.id === snapWin.activeTabID) ?? snapWin.tabs[0]
  const lines: ListLine[] = [
    {
      mark: '-',
      indent: '',
      kind: 'Window',
      text: `Window - ${active ? escapeTitle(active.title) || active.url : ''}`,
      winID: snapWin.id
    }
  ]
  let block: string | undefined
  for (const tab of snapWin.tabs) {
    if (matchedTabs.has(tab)) continue
    const key = blockKey(tab)
    if (key !== block && key != null)
      lines.push(closingGroup(snap, tab, keptGroupIDs))
    block = key
    lines.push(closingTab(snapWin, tab, key == null ? 1 : 2))
  }
  return lines
}

function closingTab(
  snapWin: Readonly<WinSnap>,
  tab: Readonly<TabSnap>,
  indentLvl: number
): ListLine {
  return {
    mark: '-',
    indent: unit.repeat(indentLvl),
    kind: 'Tab',
    text: tabLineText(tab.url, tab.title),
    winID: snapWin.id,
    tabID: tab.id
  }
}

/** a file's tab, by the browser tab it matches, if any, and its new window. */
function fileTab(
  text: string,
  snapTab: Readonly<TabSnap> | undefined,
  /** undefined for a window that opens. */
  toWinID: number | undefined,
  winIDsByTab: ReadonlyMap<TabSnap, number>,
  indentLvl: number
): ListLine {
  const line = {
    indent: unit.repeat(indentLvl),
    kind: 'Tab',
    text: text.trim()
  } as const
  if (!snapTab) return {...line, mark: '+'}
  // every matched tab is in a snap window.
  const winID = winIDsByTab.get(snapTab)!
  return winID === toWinID
    ? {...line, mark: ' '}
    : {...line, mark: '→', winID, tabID: snapTab.id}
}

function fileGroup(
  pinned: boolean,
  heading: string | undefined,
  name: string,
  opens: boolean
): ListLine {
  return {
    mark: opens ? '+' : ' ',
    indent: unit,
    kind: 'Group',
    // the file's own spelling, eg Pin; a heading the merge adds reads pin.
    text:
      heading == null
        ? pinned
          ? 'pin'
          : escapeGroupName(name)
        : trimName(heading)
  }
}

/** the browser's groups that some tab stays in. */
function readKeptGroupIDs(matching: Readonly<Matching>): Set<number> {
  const ids = new Set<number>()
  for (const [group, groupSnap] of matching.groups)
    if (
      group.tabs.some(tab => matching.tabs.get(tab)?.groupID === groupSnap.id)
    )
      ids.add(groupSnap.id)
  return ids
}

/**
 * keeps a window's heading, each change with its context, and the group line
 * over any kept tab; each other unchanged run of two or more becomes one …
 * line.
 */
function collapse(span: readonly ListLine[]): ListLine[] {
  const keep = new Set([0])
  for (const [i, line] of span.entries()) {
    if (line.mark === ' ') continue
    for (let near = i - ctxLines; near <= i + ctxLines; near++)
      if (near >= 0 && near < span.length) keep.add(near)
  }
  for (const i of [...keep]) {
    if (span[i]!.kind !== 'Tab' || span[i]!.indent.length < 4) continue
    for (let up = i - 1; up > 0; up--)
      if (span[up]!.kind === 'Group') {
        keep.add(up)
        break
      }
  }
  const lines: ListLine[] = []
  for (const [i, line] of span.entries()) {
    // a … for one line saves nothing, so the line shows.
    if (
      keep.has(i) ||
      (keep.has(i - 1) && (i + 1 === span.length || keep.has(i + 1)))
    )
      lines.push(line)
    else if (keep.has(i - 1))
      lines.push({mark: ' ', indent: line.indent, kind: 'Gap', text: '…'})
  }
  return lines
}

/**
 * a Write File…'s diff: the file's lines it would drop (-) and add (+), with
 * unchanged runs collapsed as the backups' Diff does; [] when the text
 * wouldn't change, and one note when only its line endings would.
 */
export function listTextChanges(oldText: string, newText: string): ListLine[] {
  const lines = diffLines(oldText, newText)
  const shown = lines.every(ln => ln.mark === ' ')
    ? oldText === newText
      ? []
      : [lineEndingsNote]
    : collapseDiff(lines, ctxLines)
  return shown.map(ln => ({
    mark: ln.mark,
    indent: '',
    kind: ln.kind === 'Gap' ? 'Gap' : 'Text',
    text: ln.text
  }))
}
