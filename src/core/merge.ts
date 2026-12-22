import {match, withURLs} from './match.ts'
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
import {readIndent, startsWithURL, trimEnd} from './parse.ts'
import {isNewTab, isScheme, isURL, newTabURL} from './url.ts'

/** what a session remembers about the file, by browser ID. */
export type Session = {
  commentsByTabID: ReadonlyMap<number, Comment[]>
  gapsByWinID: ReadonlyMap<number, Line[]>
  /** each tab's URL when last seen, to tell a reused ID from the same tab. */
  urlsByTabID: ReadonlyMap<number, string>
}

const blankLine: Readonly<Line> = {indent: '', text: ''}

/**
 * builds the doc from browser state, keeping the raw lines of whatever still
 * matches (the `writing:` tests).
 */
export function merge(
  prev: Readonly<Doc> | undefined,
  snap: Readonly<Snap>,
  commentsByTabID: ReadonlyMap<number, readonly Comment[]>,
  gapsByWinID: ReadonlyMap<number, readonly Line[]>
): Doc {
  const matching = prev ? match(prev, snap) : undefined
  const prevWins = new Map<WinSnap, Win>()
  const prevTabs = new Map<number, {tab: Tab; indentLvl: number}>()
  const prevGroups = new Map<number, Group>()
  if (prev && matching) {
    for (const [win, winSnap] of matching.wins) prevWins.set(winSnap, win)
    for (const win of prev.wins)
      for (const node of win.nodes)
        for (const tab of node.type === 'Tab' ? [node] : node.tabs) {
          const tabSnap = matching.tabs.get(tab)
          if (tabSnap)
            prevTabs.set(tabSnap.id, {
              tab,
              indentLvl: node.type === 'Tab' ? 0 : 1
            })
        }
    for (const [group, groupSnap] of matching.groups)
      prevGroups.set(groupSnap.id, group)
  }
  const unit = prev?.indent ?? '  '
  const titles = new Map(snap.groups.map(group => [group.id, group.title]))

  // keep the file's window order; new windows go last.
  const ordered = [
    ...(prev?.wins ?? []).flatMap(win => {
      const winSnap = matching?.wins.get(win)
      return winSnap ? [winSnap] : []
    }),
    ...snap.wins.filter(winSnap => !prevWins.has(winSnap))
  ].filter(winSnap => winSnap.tabs.length)

  const wins = ordered.map((winSnap, i): Win => {
    const prevWin = prevWins.get(winSnap)
    const nodes: Node[] = []
    const newTab = (tabSnap: Readonly<TabSnap>, indentLvl: number): Tab =>
      writeTab(
        tabSnap,
        indentLvl,
        unit,
        prevTabs.get(tabSnap.id),
        commentsByTabID.get(tabSnap.id)
      )

    const pinned = winSnap.tabs.filter(tab => tab.pinned)
    if (pinned.length) {
      const prevPin = prevWin?.nodes[0]
      const heading =
        prevPin?.type === 'Group' && prevPin.pinned
          ? prevPin.heading
          : undefined
      nodes.push({
        type: 'Group',
        heading: heading ?? {indent: '', text: 'pin'},
        name: heading ? trimEnd(heading.text) : 'pin',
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
      // takes the group's run of tabs, advancing the outer loop's j past it.
      for (; unpinned[j]?.groupID === groupID; j++)
        tabs.push(newTab(unpinned[j]!, 1))
      const name = titles.get(groupID) ?? ''
      const opensFile = i === 0 && !nodes.length
      nodes.push({
        type: 'Group',
        heading: writeGroupHeading(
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
    const gap = gapsByWinID.get(winSnap.id) ?? prevWin?.gap ?? []
    return {gap: i && !gap.length ? [blankLine] : [...gap], nodes}
  })

  return {
    type: 'Doc',
    wins: markLoneNewTab(wins, unit),
    eol: prev?.eol ?? '\n',
    indent: unit,
    eof: prev?.eof ?? true
  }
}

/**
 * remembers comments and gaps by browser ID, for the next merge.
 * appliedURLsByTabID is `apply()`'s, so a tab redirected meanwhile keeps its
 * comments; empty when nothing was just applied.
 */
export function readSession(
  doc: Readonly<Doc>,
  snap: Readonly<Snap>,
  appliedURLsByTabID: ReadonlyMap<number, string>
): Session {
  const matching = match(doc, withURLs(snap, appliedURLsByTabID))
  const commentsByTabID = new Map<number, Comment[]>()
  for (const [tab, tabSnap] of matching.tabs)
    commentsByTabID.set(tabSnap.id, tab.comments)
  const urlsByTabID = new Map<number, string>()
  const matchedIDs = new Set([...matching.tabs.values()].map(tab => tab.id))
  // the URLs shown now, not those applied, for `forgetStaleTabs()`.
  for (const tab of snap.wins.flatMap(win => win.tabs))
    if (matchedIDs.has(tab.id)) urlsByTabID.set(tab.id, tab.url)
  const gapsByWinID = new Map<number, Line[]>()
  for (const [win, winSnap] of matching.wins)
    gapsByWinID.set(winSnap.id, win.gap)
  return {commentsByTabID, gapsByWinID, urlsByTabID}
}

/**
 * keeps only the saved tab IDs whose tab still shows the URL saved with it. a
 * worker that missed tab events, eg the extension disabled across a browser
 * restart, which reuses tab IDs, would otherwise give comments to unrelated
 * tabs.
 */
export function forgetStaleTabs(
  session: Readonly<Pick<Session, 'commentsByTabID' | 'urlsByTabID'>>,
  snap: Readonly<Snap>
): Pick<Session, 'commentsByTabID' | 'urlsByTabID'> {
  const live = new Map(
    snap.wins.flatMap(win => win.tabs.map(tab => [tab.id, tab.url] as const))
  )
  const isLive = (tabID: number): boolean => {
    const url = live.get(tabID)
    const saved = session.urlsByTabID.get(tabID)
    return url != null && saved != null && sameTabURL(saved, url)
  }
  return {
    commentsByTabID: new Map(
      [...session.commentsByTabID].filter(([tabID]) => isLive(tabID))
    ),
    urlsByTabID: new Map(
      [...session.urlsByTabID].filter(([tabID]) => isLive(tabID))
    )
  }
}

/**
 * Chromium reports chrome://newtab/ while a new tab loads, then its real new
 * tab page, so any two new-tab URLs are the same page.
 */
function sameTabURL(l: string, r: string): boolean {
  return l === r || (isNewTab(l) && isNewTab(r))
}

/**
 * writes a group name so it reads back exactly (the `writing: group escapes:`
 * tests). outer whitespace would otherwise read as an indent, be trimmed, or
 * make the line blank.
 */
export function escapeGroupName(name: string): string {
  let text = escapeEOLs(name.replaceAll('\\', '\\\\')).replace(
    /^\s|\s$/g,
    '\\$&'
  )
  const word = /^[^ \t]*/.exec(text)![0]
  // a group always has a tab under it, so `Work:` reads back as a name.
  if (isURL(word) && !isScheme(word))
    text = word.replaceAll(':', '\\:') + text.slice(word.length)
  return text.toLowerCase() === 'pin' ? `\\${text}` : text
}

/**
 * a browser of one window holding one pinned or grouped new tab, with no
 * comments, is written with the tab as about:blank, since an empty file would
 * lose the pin or group.
 */
function markLoneNewTab(wins: Win[], unit: string): Win[] {
  const [win] = wins
  const [node] = win?.nodes ?? []
  const [tab] = node?.type === 'Group' ? node.tabs : []
  if (
    wins.length !== 1 ||
    win!.nodes.length !== 1 ||
    node?.type !== 'Group' ||
    node.tabs.length !== 1 ||
    !tab ||
    !isNewTab(tab.url) ||
    tab.comments.length
  )
    return wins
  const marked: Tab = {
    ...tab,
    line: {indent: unit, text: newTabURL},
    title: ''
  }
  return [{...win!, nodes: [{...node, tabs: [marked]}]}]
}

/** a tab's line as the file writes it: the URL, then its escaped title. */
export function tabLineText(url: string, title: string): string {
  const text = fileTitle(url, title)
  return text ? `${url} ${text}` : url
}

/** untitled if the URL is only a scheme, since `data: Title` is a group. */
function fileTitle(url: string, title: string): string {
  return isScheme(url) ? '' : escapeTitle(title)
}

/**
 * fits a title on a line, without its outer whitespace. a backslash stays as
 * is, since titles are only for humans and never read back.
 */
export function escapeTitle(title: string): string {
  return escapeEOLs(title.trim())
}

function escapeEOLs(text: string): string {
  return text.replaceAll('\n', '\\n').replaceAll('\r', '\\r')
}

function writeTab(
  tabSnap: Readonly<TabSnap>,
  indentLvl: number,
  unit: string,
  prev: {tab: Tab; indentLvl: number} | undefined,
  comments: readonly Comment[] | undefined
): Tab {
  const same = prev && sameTabURL(prev.tab.url, tabSnap.url)
  const newTitle = fileTitle(tabSnap.url, tabSnap.title)
  // a tab with no title yet, eg one still loading, keeps its line's.
  const title = newTitle || (same ? prev.tab.title : '')
  const indent = unit.repeat(indentLvl)
  const kept = same && prev.tab.title === title
  const line: Line = kept
    ? {
        indent: prev.indentLvl === indentLvl ? prev.tab.line.indent : indent,
        text: prev.tab.line.text
      }
    : {indent, text: tabLineText(tabSnap.url, tabSnap.title)}
  return {
    type: 'Tab',
    line,
    url: tabSnap.url,
    title,
    comments: (comments ?? prev?.tab.comments ?? []).map(comment =>
      writeComment(
        isScheme(tabSnap.url) ? escapeComment(comment) : comment,
        indentLvl + 1,
        unit
      )
    )
  }
}

/**
 * starts a URL with a backslash, since under a tab that's only a scheme, eg
 * `data:`, it'd make the tab a group (the `writing: comment escapes:` test).
 */
function escapeComment(comment: Readonly<Comment>): Comment {
  if (!startsWithURL(comment.text)) return comment
  const escape = (text: string): string => text.replace(/^[ \t]*/, '$&\\')
  return {
    line: {...comment.line, text: escape(comment.line.text)},
    text: escape(comment.text)
  }
}

/**
 * keeps a comment's raw line if it's at the indent level required, else
 * re-indents it.
 */
function writeComment(
  comment: Readonly<Comment>,
  indentLvl: number,
  unit: string
): Comment {
  const raw = comment.line.indent + comment.line.text
  const levels = readIndent(raw, indentLvl)
  if (
    levels.indentLvl === indentLvl &&
    raw.slice(levels.indent.length) === comment.text
  )
    return comment
  return {
    line: {indent: unit.repeat(indentLvl), text: comment.text},
    text: comment.text
  }
}

function writeGroupHeading(
  name: string,
  prev: Readonly<Group> | undefined,
  first: boolean,
  opensFile: boolean
): Line | undefined {
  if (!name) {
    if (opensFile) return
    return prev?.heading && !prev.heading.text ? prev.heading : blankLine
  }
  const heading = prev?.heading
  // an existing heading is kept if it reads back as the same group here.
  if (
    prev?.name === name &&
    heading?.text &&
    !(first && trimEnd(heading.text).toLowerCase() === 'pin')
  )
    return {indent: '', text: heading.text}
  return {indent: '', text: escapeGroupName(name)}
}
