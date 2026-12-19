import {cleanName, match, tabsOf} from './match.ts'
import {escapeGroupName, tabLineText} from './merge.ts'
import type {Doc, Snap, TabSnap, Win, WinSnap} from './model.ts'
import {noGroupID} from './model.ts'
import {collapseDiff, diffLines, lineEndingsNote} from './text-diff.ts'

/**
 * one line of a confirm's unified diff: a window, group, or tab in .tabs
 * form, marked as closing (-), opening (+), or unchanged context; or a gap
 * where an unchanged run is collapsed.
 */
export type ListLine = {
  mark: '-' | '+' | ' '
  indent: string
  /** Text: a line of the file as is, for a Write File…'s diff of its text. */
  kind: 'Window' | 'Group' | 'Tab' | 'Gap' | 'Text'
  text: string
  /** a closing line's, so a click can show it. */
  windowID?: number | undefined
  /** a closing line's, so a click can show it. */
  tabID?: number | undefined
}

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
    [...matching.windows].map(([win, snapWin]) => [snapWin, win])
  )
  const blocks: ListLine[][] = []
  for (const win of doc.wins) {
    const snapWin = matching.windows.get(win)
    const lines = snapWin
      ? reusedWindow(snap, win, snapWin, matching.tabs, matchedTabs)
      : newWindow(win)
    blocks.push(lines)
  }
  // a closing window goes after the block of the browser window before it.
  let at = 0
  const placed: {after: number; lines: ListLine[]}[] = []
  for (const snapWin of snap.windows) {
    const win = docWinBySnap.get(snapWin)
    if (win) at = doc.wins.indexOf(win) + 1
    else placed.push({after: at, lines: closingWindow(snap, snapWin)})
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
function reusedWindow(
  snap: Readonly<Snap>,
  win: Readonly<Win>,
  snapWin: Readonly<WinSnap>,
  tabMatches: ReadonlyMap<unknown, TabSnap>,
  matchedTabs: ReadonlySet<TabSnap>
): ListLine[] {
  // undefined for a window with no tab a snap could read, eg all loading.
  const active: TabSnap | undefined =
    snapWin.tabs.find(tab => tab.tabID === snapWin.activeTabID) ??
    snapWin.tabs[0]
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
    const depth = key == null ? 1 : 2
    const lines = run.map(closing => closingTab(snapWin, closing, depth))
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
    depth: number
  ): void => {
    if (snapTab) lines.push(...(before.get(snapTab) ?? []))
    lines.push(fileTab(text, snapTab ? ' ' : '+', depth))
    if (snapTab) lines.push(...(after.get(snapTab) ?? []))
  }
  for (const node of win.nodes) {
    if (node.type === 'Tab') {
      pushTab(node.line.text, tabMatches.get(node), 1)
      continue
    }
    const opens = node.tabs.every(tab => !tabMatches.has(tab))
    lines.push(fileGroup(node.pinned, node.header?.text, node.name, opens))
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
  const title =
    snap.groups.find(group => group.groupID === tab.groupID)?.title ?? ''
  return {
    mark: '-',
    indent: unit,
    kind: 'Group',
    text: tab.pinned ? 'pin' : escapeGroupName(cleanName(title))
  }
}

/** a window the file opens: every line marked +. */
function newWindow(win: Readonly<Win>): ListLine[] {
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
    lines.push(fileGroup(node.pinned, node.header?.text, node.name, true))
    for (const tab of node.tabs) lines.push(fileTab(tab.line.text, '+', 2))
  }
  return lines
}

/**
 * a browser window nothing in the file reuses: every line marked -, in browser
 * order.
 */
function closingWindow(
  snap: Readonly<Snap>,
  snapWin: Readonly<WinSnap>
): ListLine[] {
  const active =
    snapWin.tabs.find(tab => tab.tabID === snapWin.activeTabID) ??
    snapWin.tabs[0]
  const lines: ListLine[] = [
    {
      mark: '-',
      indent: '',
      kind: 'Window',
      text: `Window - ${active ? cleanName(active.title) || active.url : ''}`,
      windowID: snapWin.windowID
    }
  ]
  let block: string | undefined
  for (const tab of snapWin.tabs) {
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
  depth: number
): ListLine {
  return {
    mark: '-',
    indent: unit.repeat(depth),
    kind: 'Tab',
    text: tabLineText(tab.url, tab.title),
    windowID: snapWin.windowID,
    tabID: tab.tabID
  }
}

function fileTab(text: string, mark: '+' | ' ', depth: number): ListLine {
  return {mark, indent: unit.repeat(depth), kind: 'Tab', text: text.trim()}
}

function fileGroup(
  pinned: boolean,
  header: string | undefined,
  name: string,
  opens: boolean
): ListLine {
  return {
    mark: opens ? '+' : ' ',
    indent: unit,
    kind: 'Group',
    // the file's own spelling, eg Pin; a header the merge adds reads pin.
    text: header?.trim() ?? (pinned ? 'pin' : escapeGroupName(name))
  }
}

/**
 * keeps a window's heading, each change with its context, and the group line
 * over any kept tab; each other unchanged run of two or more becomes one …
 * line.
 */
function collapse(window: readonly ListLine[]): ListLine[] {
  const keep = new Set([0])
  for (const [i, line] of window.entries()) {
    if (line.mark === ' ') continue
    for (let near = i - ctxLines; near <= i + ctxLines; near++)
      if (near >= 0 && near < window.length) keep.add(near)
  }
  for (const i of [...keep]) {
    if (window[i]!.kind !== 'Tab' || window[i]!.indent.length < 4) continue
    for (let up = i - 1; up > 0; up--)
      if (window[up]!.kind === 'Group') {
        keep.add(up)
        break
      }
  }
  const lines: ListLine[] = []
  for (const [i, line] of window.entries()) {
    // a … for one line saves nothing, so the line shows.
    if (
      keep.has(i) ||
      (keep.has(i - 1) && (i + 1 === window.length || keep.has(i + 1)))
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
