import {cleanName, match} from './match.ts'
import type {
  Comment,
  Doc,
  Group,
  Line,
  Node,
  Snap,
  Tab,
  TabSnap,
  Win,
  WinSnap
} from './model.ts'
import {noGroupID} from './model.ts'
import {readIndent, trimEnd} from './parse.ts'
import {isNewTab, isURL, newTabURL} from './url.ts'

/** what a session remembers about the file, by browser ID (readme: Storage). */
export type Session = {
  commentsByTabID: ReadonlyMap<number, Comment[]>
  gapsByWindowID: ReadonlyMap<number, Line[]>
}

const blankLine: Line = {indent: '', text: ''}

/**
 * builds the doc from browser state, keeping the raw lines of whatever still
 * matches (the `writing:` tests).
 */
export function merge(
  prev: Readonly<Doc> | undefined,
  snap: Readonly<Snap>,
  commentsByTabID: ReadonlyMap<number, readonly Comment[]>,
  gapsByWindowID: ReadonlyMap<number, readonly Line[]>
): Doc {
  const matching = prev ? match(prev, snap) : undefined
  const prevWins = new Map<WinSnap, Win>()
  const prevTabs = new Map<number, {tab: Tab; depth: number}>()
  const prevGroups = new Map<number, Group>()
  if (prev && matching) {
    for (const [win, winSnap] of matching.windows) prevWins.set(winSnap, win)
    for (const win of prev.wins)
      for (const node of win.nodes)
        for (const tab of node.type === 'Tab' ? [node] : node.tabs) {
          const tabSnap = matching.tabs.get(tab)
          if (tabSnap)
            prevTabs.set(tabSnap.tabID, {
              tab,
              depth: node.type === 'Tab' ? 0 : 1
            })
        }
    for (const [group, groupSnap] of matching.groups)
      prevGroups.set(groupSnap.groupID, group)
  }
  const unit = prev?.indent ?? '  '
  const titles = new Map(
    snap.groups.map(group => [group.groupID, cleanName(group.title)])
  )

  // keep the file's window order; new windows go last.
  const ordered = [
    ...(prev?.wins ?? []).flatMap(win => {
      const winSnap = matching?.windows.get(win)
      return winSnap ? [winSnap] : []
    }),
    ...snap.windows.filter(winSnap => !prevWins.has(winSnap))
  ].filter(winSnap => winSnap.tabs.length)

  const windows = ordered.map((winSnap, i): Win => {
    const prevWin = prevWins.get(winSnap)
    const nodes: Node[] = []
    const newTab = (tabSnap: Readonly<TabSnap>, depth: number): Tab =>
      writeTab(
        tabSnap,
        depth,
        unit,
        prevTabs.get(tabSnap.tabID),
        commentsByTabID.get(tabSnap.tabID)
      )

    const pinned = winSnap.tabs.filter(tab => tab.pinned)
    if (pinned.length) {
      const prevPin = prevWin?.nodes[0]
      const header =
        prevPin?.type === 'Group' && prevPin.pinned ? prevPin.header : undefined
      nodes.push({
        type: 'Group',
        header: header ?? {indent: '', text: 'pin'},
        name: header ? trimEnd(header.text) : 'pin',
        pinned: true,
        tabs: pinned.map(tab => newTab(tab, 1))
      })
    }
    const unpinned = winSnap.tabs.filter(tab => !tab.pinned)
    for (let j = 0; j < unpinned.length;) {
      const groupID = unpinned[j]!.groupID
      if (groupID === noGroupID) {
        nodes.push(newTab(unpinned[j]!, 0))
        j++
        continue
      }
      const tabs: Tab[] = []
      for (; unpinned[j]?.groupID === groupID; j++)
        tabs.push(newTab(unpinned[j]!, 1))
      const name = titles.get(groupID) ?? ''
      const opensFile = i === 0 && !nodes.length
      nodes.push({
        type: 'Group',
        header: writeGroupHeader(
          name,
          prevGroups.get(groupID),
          !nodes.length,
          opensFile
        ),
        name,
        pinned: false,
        tabs
      })
    }
    const gap = gapsByWindowID.get(winSnap.windowID) ?? prevWin?.gap ?? []
    return {gap: i && !gap.length ? [blankLine] : [...gap], nodes}
  })

  return {
    type: 'Doc',
    wins: markLoneNewTab(windows, unit),
    eol: prev?.eol ?? '\n',
    indent: unit,
    eof: prev?.eof ?? true
  }
}

/** remembers comments and gaps by browser ID, for the next merge. */
export function readSession(doc: Readonly<Doc>, snap: Readonly<Snap>): Session {
  const matching = match(doc, snap)
  const commentsByTabID = new Map<number, Comment[]>()
  for (const [tab, tabSnap] of matching.tabs)
    commentsByTabID.set(tabSnap.tabID, tab.comments)
  const gapsByWindowID = new Map<number, Line[]>()
  for (const [win, winSnap] of matching.windows)
    gapsByWindowID.set(winSnap.windowID, win.gap)
  return {commentsByTabID, gapsByWindowID}
}

/**
 * writes a group name so it reads back the same (the `writing: group escapes:`
 * tests).
 */
export function escapeGroupName(name: string): string {
  let text = name.replaceAll('\\', '\\\\')
  const word = /^[^ \t]*/.exec(text)![0]
  if (isURL(word)) text = word.replaceAll(':', '\\:') + text.slice(word.length)
  return text.toLowerCase() === 'pin' ? `\\${text}` : text
}

/**
 * a browser of one window holding one pinned or grouped new tab, with no
 * comments, is written with the tab as about:blank, since an empty file would
 * lose the pin or group.
 */
function markLoneNewTab(windows: Win[], unit: string): Win[] {
  const [win] = windows
  const [node] = win?.nodes ?? []
  const [tab] = node?.type === 'Group' ? node.tabs : []
  if (
    windows.length !== 1 ||
    win!.nodes.length !== 1 ||
    node?.type !== 'Group' ||
    node.tabs.length !== 1 ||
    !tab ||
    !isNewTab(tab.url) ||
    tab.comments.length
  )
    return windows
  const marked: Tab = {
    ...tab,
    line: {indent: unit, text: newTabURL},
    title: ''
  }
  return [{...win!, nodes: [{...node, tabs: [marked]}]}]
}

/** a tab's line as the file writes it: the URL, then its cleaned title. */
export function tabLineText(url: string, title: string): string {
  const name = cleanName(title)
  return name ? `${url} ${name}` : url
}

function writeTab(
  tabSnap: Readonly<TabSnap>,
  depth: number,
  unit: string,
  prev: {tab: Tab; depth: number} | undefined,
  comments: readonly Comment[] | undefined
): Tab {
  const title = cleanName(tabSnap.title)
  const indent = unit.repeat(depth)
  const kept =
    prev &&
    // Chromium reports chrome://newtab/ while a new tab loads, then its real
    // new tab page, so any new-tab URL keeps the line.
    (prev.tab.url === tabSnap.url ||
      (isNewTab(prev.tab.url) && isNewTab(tabSnap.url))) &&
    prev.tab.title === title
  const line: Line = kept
    ? {
        indent: prev.depth === depth ? prev.tab.line.indent : indent,
        text: prev.tab.line.text
      }
    : {indent, text: tabLineText(tabSnap.url, tabSnap.title)}
  return {
    type: 'Tab',
    line,
    url: tabSnap.url,
    title,
    comments: (comments ?? prev?.tab.comments ?? []).map(comment =>
      writeComment(comment, depth + 1, unit)
    )
  }
}

/**
 * keeps a comment's raw line if it's at the depth required, else re-indents it.
 */
function writeComment(
  comment: Readonly<Comment>,
  depth: number,
  unit: string
): Comment {
  const raw = comment.line.indent + comment.line.text
  const levels = readIndent(raw, depth)
  if (
    levels.indentLvl === depth &&
    raw.slice(levels.indent.length) === comment.text
  )
    return comment
  return {
    line: {indent: unit.repeat(depth), text: comment.text},
    text: comment.text
  }
}

function writeGroupHeader(
  name: string,
  prev: Readonly<Group> | undefined,
  first: boolean,
  opensFile: boolean
): Line | undefined {
  if (!name) {
    if (opensFile) return
    return prev?.header && !prev.header.text ? prev.header : blankLine
  }
  const header = prev?.header
  // an existing header is kept if it reads back as the same group here.
  if (
    prev?.name === name &&
    header?.text &&
    !(first && trimEnd(header.text).toLowerCase() === 'pin')
  )
    return {indent: '', text: header.text}
  return {indent: '', text: escapeGroupName(name)}
}
