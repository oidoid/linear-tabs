import {match, tabsOf} from './match.ts'
import type {Doc, Line, Snap, Tab} from './model.ts'
import {isBlank} from './parse.ts'
import {linesOf} from './serialize.ts'
import {sameTabURL} from './url.ts'

/** an open tab and the window it's in. */
export type TabPlace = {winID: number; tabID: number}

/**
 * the file's text in order, cut at its tabs: each stands for its line's text,
 * without the indent or ending, which are in the text around it.
 */
export function splitTabs(text: string, doc: Readonly<Doc>): (string | Tab)[] {
  const rawLines = text.split('\n')
  const first = rawLines.findIndex(ln => !isBlank(ln))
  // a blank file's doc has a tab, but no line for it.
  if (first === -1) return text ? [text] : []
  const tabs = new Map<Line | undefined, Tab>(
    doc.wins.flatMap(tabsOf).map(tab => [tab.line, tab])
  )
  const lines = linesOf(doc)
  const pieces: (string | Tab)[] = []
  let cut = 0
  let lineAt = 0
  for (const [i, raw] of rawLines.entries()) {
    const tab = tabs.get(lines[i - first])
    if (tab) {
      const tabAt = lineAt + tab.line.indent.length
      if (tabAt > cut) pieces.push(text.slice(cut, tabAt))
      pieces.push(tab)
      cut = tabAt + tab.line.text.length
    }
    lineAt += raw.length + 1
  }
  if (cut < text.length) pieces.push(text.slice(cut))
  return pieces
}

/**
 * where each of the file's tabs is open, paired as sync pairs them, so copies
 * of a URL each get their own.
 * @arg prev the same doc's last places. each tab keeps its own while that's
 *   still open at its URL, and only the rest pair again, or once a copy closed,
 *   its line would get the next copy's tab.
 */
export function findTabs(
  doc: Readonly<Doc>,
  snap: Readonly<Snap>,
  prev: ReadonlyMap<Tab, Readonly<TabPlace>>
): Map<Tab, TabPlace> {
  const open = new Map(
    snap.wins.flatMap(win =>
      win.tabs.map(tab => [tab.id, {url: tab.url, winID: win.id}] as const)
    )
  )
  const places = new Map<Tab, TabPlace>()
  const keptIDs = new Set<number>()
  for (const [tab, {tabID}] of prev) {
    const now = open.get(tabID)
    if (!now || !sameTabURL(now.url, tab.url)) continue
    places.set(tab, {winID: now.winID, tabID})
    keptIDs.add(tabID)
  }
  const isLeft = (tab: Readonly<Tab>): boolean => !places.has(tab)
  const rest = match(
    {
      ...doc,
      wins: doc.wins.map(win => ({
        ...win,
        nodes: win.nodes
          .filter(node => node.type === 'Group' || isLeft(node))
          .map(node =>
            node.type === 'Group'
              ? {...node, tabs: node.tabs.filter(isLeft)}
              : node
          )
      }))
    },
    {
      ...snap,
      wins: snap.wins.map(win => ({
        ...win,
        tabs: win.tabs.filter(tab => !keptIDs.has(tab.id))
      }))
    }
  )
  for (const [tab, {id}] of rest.tabs)
    places.set(tab, {winID: open.get(id)!.winID, tabID: id})
  return places
}
