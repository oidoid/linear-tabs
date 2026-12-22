import type {Matching} from './match.ts'
import {match, tabsOf} from './match.ts'
import {escapeGroupName, escapeTitle, tabLineText} from './merge.ts'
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
import {trimName} from './parse.ts'
import {collapseDiff, diffLines, lineEndingsNote} from './text-diff.ts'

/**
 * one line of a confirm's unified diff: a window, tab, or tab group in .tabs
 * form, marked as closing (-), opening (+), moving into this window, group, or
 * pin (→), coming from another group or pin (↔), leaving its group or pin (←),
 * or unchanged context; a gap where an unchanged run is collapsed; or, for a
 * Write File…'s diff of its text, a line of the file as is. a closing window, or
 * a closing or moving tab, carries the IDs a click shows it by.
 */
export type ListLine = {indent: string; text: string} & (
  | {mark: '-'; kind: 'Window'; winID: number}
  | {mark: '-' | '→' | '↔' | '←'; kind: 'Tab'; winID: number; tabID: number}
  | {mark: '-'; kind: 'Group'}
  | {mark: '+' | ' '; kind: 'Window' | 'Group' | 'Tab'}
  | {mark: '-' | '+' | ' '; kind: 'Gap' | 'Text'}
)

/** a pin; a browser group, by its ID; or a group that opens. */
type Block = 'Pin' | 'New' | number

/** the file and browser, paired up. */
type Pairs = {
  tabs: ReadonlyMap<Tab, TabSnap>
  /** where the file puts each browser tab that stays open. */
  spots: ReadonlyMap<TabSnap, {win: Win; block: Block | undefined}>
  /** each file group that keeps some tab of its browser group. */
  groups: ReadonlyMap<Group, GroupSnap>
  /** each browser tab's window. */
  winIDs: ReadonlyMap<TabSnap, number>
  groupsByID: ReadonlyMap<number, GroupSnap>
}

/**
 * a window's tabs, side by side in one pin or group or in none, that close; or
 * none, for a pin or group that goes though its tabs all moved to other windows.
 */
type Run = {
  /** in the browser window's tabs. */
  index: number
  block: Block | undefined
  tabs: TabSnap[]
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
 * the file's. each affected window is a block headed by its title: a reused
 * window's from its active tab, a new one's from its first tab, and a closing
 * one's from its active tab. tabs that open are marked + in place; tabs that
 * close are marked - where they were, after the tab they followed in the
 * browser; and tabs that change window, group, or pin are marked →, ↔, or ←
 * where they end up only, so a tab that stays open never looks like it closes.
 */
export function listChanges(
  snap: Readonly<Snap>,
  doc: Readonly<Doc>
): ListLine[] {
  const matching = match(doc, snap)
  const pairs = pair(snap, doc, matching)
  const docWinBySnap = new Map(
    [...matching.wins].map(([win, snapWin]) => [snapWin, win])
  )
  const blocks = doc.wins.map(win =>
    listWin(pairs, win, matching.wins.get(win))
  )
  // a closing window goes after the block of the browser window before it.
  let at = 0
  const placed: {after: number; lines: ListLine[]}[] = []
  for (const snapWin of snap.wins) {
    const win = docWinBySnap.get(snapWin)
    if (win) at = doc.wins.indexOf(win) + 1
    else
      placed.push({
        after: at,
        lines: closingWin(pairs, snapWin)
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

function pair(
  snap: Readonly<Snap>,
  doc: Readonly<Doc>,
  matching: Readonly<Matching>
): Pairs {
  const groups = new Map(
    [...matching.groups].filter(([group, groupSnap]) =>
      group.tabs.some(tab => matching.tabs.get(tab)?.groupID === groupSnap.id)
    )
  )
  const spots = new Map<TabSnap, {win: Win; block: Block | undefined}>()
  for (const win of doc.wins)
    for (const node of win.nodes) {
      const block =
        node.type === 'Tab'
          ? undefined
          : node.pinned
            ? 'Pin'
            : (groups.get(node)?.id ?? 'New')
      for (const tab of node.type === 'Tab' ? [node] : node.tabs) {
        const snapTab = matching.tabs.get(tab)
        if (snapTab) spots.set(snapTab, {win, block})
      }
    }
  return {
    tabs: matching.tabs,
    spots,
    groups,
    winIDs: new Map(
      snap.wins.flatMap(snapWin =>
        snapWin.tabs.map(tab => [tab, snapWin.id] as const)
      )
    ),
    groupsByID: new Map(snap.groups.map(group => [group.id, group]))
  }
}

/**
 * a window in the file, which the browser reuses or opens: the file's lines,
 * with the browser's closing tabs in place. a pin or group that goes has its -
 * line over the first of its tabs.
 */
function listWin(
  pairs: Readonly<Pairs>,
  win: Readonly<Win>,
  snapWin: Readonly<WinSnap> | undefined
): ListLine[] {
  const runs = placeRuns(pairs, win, snapWin)
  const first = tabsOf(win)[0]
  const lines: ListLine[] = [
    snapWin
      ? {mark: ' ', indent: '', kind: 'Window', text: winText(snapWin)}
      : {
          mark: '+',
          indent: '',
          kind: 'Window',
          text: `Window - ${first ? first.title || first.url : ''}`
        }
  ]
  // the pins and groups that go whose line is shown, and the one the last line
  // is of, so its next closing tab needs no line of its own.
  const shown = new Set<Block>()
  let last: Block | undefined
  const pushed = new Set<Run>()
  const pushRun = (run: Readonly<Run>, placed: 'Beside' | 'Apart'): void => {
    if (pushed.has(run)) return
    pushed.add(run)
    if (run.block != null && placed === 'Apart' && run.block !== last)
      lines.push(blockLine(pairs, run.block, snapWin!))
    for (const tab of run.tabs) lines.push(closingTab(pairs, tab))
    if (placed === 'Beside' || run.block == null) return
    shown.add(run.block)
    last = run.block
  }
  for (const run of runs.first) pushRun(run, 'Apart')
  for (const node of win.nodes) {
    const tabs = node.type === 'Tab' ? [node] : node.tabs
    for (const tab of tabs) {
      const block = goneBlock(pairs, pairs.tabs.get(tab), snapWin)
      if (block == null || shown.has(block)) continue
      lines.push(blockLine(pairs, block, snapWin!))
      shown.add(block)
      if (node.type === 'Tab') continue
      // its tabs that stay open join this group, so those that close go here,
      // not after it under a second line.
      last = block
      for (const run of [...runs.apart.values()].flat())
        if (run.block === block) pushRun(run, 'Apart')
    }
    if (node.type === 'Group') lines.push(...groupLines(pairs, node))
    for (const tab of tabs) {
      const snapTab = pairs.tabs.get(tab)
      for (const run of (snapTab && runs.before.get(snapTab)) ?? [])
        pushRun(run, 'Beside')
      lines.push(fileTab(pairs, tab, snapWin, node.type === 'Tab' ? 1 : 2))
      last =
        node.type === 'Tab' ? goneBlock(pairs, snapTab, snapWin) : undefined
      for (const run of (snapTab && runs.after.get(snapTab)) ?? [])
        pushRun(run, 'Beside')
    }
    for (const run of runs.apart.get(node) ?? []) pushRun(run, 'Apart')
  }
  return lines
}

/**
 * where a reused window's closing tabs go: beside their pin or group mates that
 * stay in it, after the one before or else before the one after; or else apart,
 * after the file's tab, pin, or group that has the tab before them, or first.
 */
function placeRuns(
  pairs: Readonly<Pairs>,
  win: Readonly<Win>,
  snapWin: Readonly<WinSnap> | undefined
): {
  first: Run[]
  before: Map<TabSnap, Run[]>
  after: Map<TabSnap, Run[]>
  apart: Map<Win['nodes'][number], Run[]>
} {
  const places = {
    first: [] as Run[],
    before: new Map<TabSnap, Run[]>(),
    after: new Map<TabSnap, Run[]>(),
    apart: new Map<Win['nodes'][number], Run[]>()
  }
  if (!snapWin) return places
  // a tab that moves is listed in its new window, so nothing is placed by it.
  const here = snapWin.tabs.filter(tab => pairs.spots.get(tab)?.win === win)
  const nodes = new Map(
    win.nodes.flatMap(node =>
      (node.type === 'Tab' ? [node] : node.tabs).map(
        tab => [pairs.tabs.get(tab), node] as const
      )
    )
  )
  for (const run of readRuns(pairs, snapWin, here)) {
    const mates = here.filter(
      tab =>
        run.block != null &&
        blockOf(tab) === run.block &&
        pairs.spots.get(tab)!.block === run.block
    )
    const isBefore = (tab: Readonly<TabSnap>): boolean =>
      snapWin.tabs.indexOf(tab) < run.index
    const prevMate = mates.findLast(isBefore)
    const prev = here.findLast(isBefore)
    if (prevMate) push(places.after, prevMate, run)
    else if (mates[0]) push(places.before, mates[0], run)
    else if (prev) push(places.apart, nodes.get(prev)!, run)
    else places.first.push(run)
  }
  return places
}

/** a window's closing tabs, and its pins and groups that go, in order. */
function readRuns(
  pairs: Readonly<Pairs>,
  snapWin: Readonly<WinSnap>,
  /** the window's tabs that stay in it. */
  here: readonly TabSnap[]
): Run[] {
  const runs: Run[] = []
  // each listed by its closing tabs, or by one that stays in the window.
  const listed = new Set(
    [...here, ...snapWin.tabs.filter(tab => !pairs.spots.has(tab))].map(blockOf)
  )
  let run: Run | undefined
  for (const [index, tab] of snapWin.tabs.entries()) {
    const block = blockOf(tab)
    if (pairs.spots.has(tab)) {
      run = undefined
      if (listed.has(block) || goneBlock(pairs, tab, snapWin) == null) continue
      listed.add(block)
      runs.push({index, block, tabs: []})
      continue
    }
    if (!run || run.block !== block) {
      run = {index, block, tabs: []}
      runs.push(run)
    }
    run.tabs.push(tab)
  }
  return runs
}

/** a browser tab's pin or group; undefined when it's in neither. */
function blockOf(tab: Readonly<TabSnap>): Block | undefined {
  if (tab.pinned) return 'Pin'
  return tab.groupID === noGroupID ? undefined : tab.groupID
}

/**
 * a tab's pin or group in this browser window, if it goes: none of its tabs is
 * in it in the file.
 */
function goneBlock(
  pairs: Readonly<Pairs>,
  tab: Readonly<TabSnap> | undefined,
  snapWin: Readonly<WinSnap> | undefined
): Block | undefined {
  if (!tab || !snapWin?.tabs.includes(tab)) return
  const block = blockOf(tab)
  return block != null && !isKept(pairs, block, snapWin) ? block : undefined
}

/** whether some tab of a browser window's pin or group is in it in the file. */
function isKept(
  pairs: Readonly<Pairs>,
  block: Block,
  snapWin: Readonly<WinSnap>
): boolean {
  return snapWin.tabs.some(
    tab => blockOf(tab) === block && pairs.spots.get(tab)?.block === block
  )
}

/** a browser window's pin or group: going, or kept, eg in another window. */
function blockLine(
  pairs: Readonly<Pairs>,
  block: Block,
  snapWin: Readonly<WinSnap>
): ListLine {
  return {
    mark: isKept(pairs, block, snapWin) ? ' ' : '-',
    indent: unit,
    kind: 'Group',
    text:
      typeof block === 'number'
        ? groupText(pairs.groupsByID.get(block)?.title ?? '')
        : 'pin'
  }
}

/** a file's pin or group: kept or opening, or for a new name, both names. */
function groupLines(
  pairs: Readonly<Pairs>,
  group: Readonly<Group>
): ListLine[] {
  const {heading, name, pinned, tabs} = group
  const groupSnap = pairs.groups.get(group)
  const renamed = groupSnap && groupSnap.title !== name
  const kept = pinned
    ? tabs.some(tab => pairs.tabs.get(tab)?.pinned)
    : groupSnap && !renamed
  const line = {indent: unit, kind: 'Group'} as const
  return [
    ...(renamed
      ? [{...line, mark: '-', text: groupText(groupSnap.title)} as const]
      : []),
    {
      ...line,
      mark: kept ? ' ' : '+',
      // the file's own spelling, eg Pin; a heading the merge adds reads pin.
      text:
        (heading && trimName(heading.text)) ||
        (pinned ? 'pin' : groupText(name))
    }
  ]
}

function groupText(name: string): string {
  return name ? escapeGroupName(name) : '(unnamed group)'
}

/**
 * a browser window nothing in the file reuses: it, its closing tabs, and its
 * pins and groups that go, in browser order. a tab that moves to another window
 * is listed there.
 */
function closingWin(
  pairs: Readonly<Pairs>,
  snapWin: Readonly<WinSnap>
): ListLine[] {
  const lines: ListLine[] = [
    {
      mark: '-',
      indent: '',
      kind: 'Window',
      text: winText(snapWin),
      winID: snapWin.id
    }
  ]
  let last: Block | undefined
  for (const run of readRuns(pairs, snapWin, [])) {
    if (run.block != null && run.block !== last)
      lines.push(blockLine(pairs, run.block, snapWin))
    last = run.block
    for (const tab of run.tabs) lines.push(closingTab(pairs, tab))
  }
  return lines
}

/** a browser window's heading, by its active tab. */
function winText(snapWin: Readonly<WinSnap>): string {
  // undefined for a window with no tab a snap could read, eg all loading.
  const active: TabSnap | undefined =
    snapWin.tabs.find(tab => tab.id === snapWin.activeTabID) ?? snapWin.tabs[0]
  return `Window - ${active ? escapeTitle(active.title) || active.url : ''}`
}

function closingTab(pairs: Readonly<Pairs>, tab: Readonly<TabSnap>): ListLine {
  return {
    mark: '-',
    indent: unit.repeat(blockOf(tab) == null ? 1 : 2),
    kind: 'Tab',
    text: tabLineText(tab.url, tab.title),
    winID: pairs.winIDs.get(tab)!,
    tabID: tab.id
  }
}

function fileTab(
  pairs: Readonly<Pairs>,
  tab: Readonly<Tab>,
  snapWin: Readonly<WinSnap> | undefined,
  indentLvl: number
): ListLine {
  const line = {
    indent: unit.repeat(indentLvl),
    kind: 'Tab',
    text: tab.line.text.trim()
  } as const
  const snapTab = pairs.tabs.get(tab)
  if (!snapTab) return {...line, mark: '+'}
  const ids = {winID: pairs.winIDs.get(snapTab)!, tabID: snapTab.id}
  const {block} = pairs.spots.get(snapTab)!
  if (ids.winID !== snapWin?.id) return {...line, ...ids, mark: '→'}
  const from = blockOf(snapTab)
  if (block === from) return {...line, mark: ' '}
  if (block == null) return {...line, ...ids, mark: '←'}
  return {...line, ...ids, mark: from == null ? '→' : '↔'}
}

function push<K, V>(map: Map<K, V[]>, key: K, val: V): void {
  map.set(key, [...(map.get(key) ?? []), val])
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
