import {cleanName, match, tabsOf} from './match.ts'
import {escapeGroupName, tabLineText} from './merge.ts'
import type {Doc, Snap, TabSnap, Win, WinSnap} from './model.ts'
import {noGroupID} from './model.ts'
import {collapseDiff, diffLines, lineEndingsNote} from './text-diff.ts'

/**
 * one line of a confirm's unified diff: a window, tab, or tab group in .tabs
 * form, marked as closing (-), opening (+), or unchanged context; a gap
 * where an unchanged run is collapsed; or, for a Write File…'s diff of its
 * text, a line of the file as is. a closing window or tab carries the IDs a
 * click shows it by.
 */
export type ListLine = {indent: string; text: string} & (
  | {mark: '-'; kind: 'Window'; winID: number}
  | {mark: '-'; kind: 'Tab'; winID: number; tabID: number}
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
 * the file's (readme: Safety). each affected window is a block headed by
 * its title: a reused window's from its active tab, a new one's from its
 * first tab, and a closing one's from its active tab. tabs that open are
 * marked + in place; tabs that close are marked - where they were, after
 * the tab they followed in the browser.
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
  const blocks: ListLine[][] = []
  for (const win of doc.wins) {
    const snapWin = matching.wins.get(win)
    const lines = snapWin
      ? reusedWin(snap, win, snapWin, matching.tabs, matchedTabs)
      : newWin(win)
    blocks.push(lines)
  }
  // a closing window goes after the block of the browser window before it.
  let at = 0
  const placed: {after: number; lines: ListLine[]}[] = []
  for (const snapWin of snap.wins) {
    const win = docWinBySnap.get(snapWin)
    if (win) at = doc.wins.indexOf(win) + 1
    // Linear Tabs' own pages stay, so they never list (`TabSnap.own`).
    else if (snapWin.tabs.some(tab => !tab.own))
      placed.push({after: at, lines: closingWin(snap, snapWin)})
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
  matchedTabs: ReadonlySet<TabSnap>
): ListLine[] {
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
  const tabs = snapWin.tabs
  for (let at = 0; at < tabs.length;) {
    const tab = tabs[at]!
    if (tab.own || matchedTabs.has(tab)) {
      at++
      continue
    }
    const key = blockKey(tab)
    // a closing run within one block.
    let end = at + 1
    while (
      end < tabs.length &&
      !tabs[end]!.own &&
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
      const prev = tabs.slice(0, at).findLast(other => matchedTabs.has(other))
      add(
        after,
        prev,
        key == null ? lines : [closingGroup(snap, tab), ...lines]
      )
    }
    at = end
  }
  const lines: ListLine[] = [
    {
      mark: ' ',
      indent: '',
      kind: 'Window',
      text: `Window - ${active ? cleanName(active.title) || active.url : ''}`
    },
    ...(after.get(undefined) ?? [])
  ]
  const pushTab = (
    text: string,
    snapTab: Readonly<TabSnap> | undefined,
    indentLvl: number
  ): void => {
    if (snapTab) lines.push(...(before.get(snapTab) ?? []))
    lines.push(fileTab(text, snapTab ? ' ' : '+', indentLvl))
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

/** a closing pin or group's line. */
function closingGroup(snap: Readonly<Snap>, tab: Readonly<TabSnap>): ListLine {
  const title = snap.groups.find(group => group.id === tab.groupID)?.title ?? ''
  return {
    mark: '-',
    indent: unit,
    kind: 'Group',
    text: tab.pinned ? 'pin' : escapeGroupName(cleanName(title))
  }
}

/** a window the file opens: every line marked +. */
function newWin(win: Readonly<Win>): ListLine[] {
  const first = tabsOf(win)[0]
  const lines: ListLine[] = [
    {
      mark: '+',
      indent: '',
      kind: 'Window',
      text: `Window - ${first ? first.title || first.url : ''}`
    }
  ]
  for (const node of win.nodes) {
    if (node.type === 'Tab') {
      lines.push(fileTab(node.line.text, '+', 1))
      continue
    }
    lines.push(fileGroup(node.pinned, node.heading?.text, node.name, true))
    for (const tab of node.tabs) lines.push(fileTab(tab.line.text, '+', 2))
  }
  return lines
}

/**
 * a browser window nothing in the file reuses: every line marked -, in browser
 * order, but for Linear Tabs' own pages, which keep the window open.
 */
function closingWin(
  snap: Readonly<Snap>,
  snapWin: Readonly<WinSnap>
): ListLine[] {
  const active =
    snapWin.tabs.find(tab => tab.id === snapWin.activeTabID) ?? snapWin.tabs[0]
  const text = `Window - ${active ? cleanName(active.title) || active.url : ''}`
  const lines: ListLine[] = [
    snapWin.tabs.some(tab => tab.own)
      ? {mark: ' ', indent: '', kind: 'Window', text}
      : {mark: '-', indent: '', kind: 'Window', text, winID: snapWin.id}
  ]
  let block: string | undefined
  for (const tab of snapWin.tabs) {
    if (tab.own) continue
    const key = blockKey(tab)
    if (key !== block && key != null) lines.push(closingGroup(snap, tab))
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

function fileTab(text: string, mark: '+' | ' ', indentLvl: number): ListLine {
  return {mark, indent: unit.repeat(indentLvl), kind: 'Tab', text: text.trim()}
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
    text: heading?.trim() ?? (pinned ? 'pin' : escapeGroupName(name))
  }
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
