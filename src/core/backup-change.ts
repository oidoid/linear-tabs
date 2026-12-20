import {diff, readClosing, readOpening} from './diff.ts'
import type {Doc, GroupSnap, Snap, WinSnap} from './model.ts'
import {noGroupID} from './model.ts'
import {parse} from './parse.ts'

export type Count = {wins: number; tabs: number}

/**
 * how a backup differs from the one before it, as the options page's
 * Diff column says it: by tab and window identity, the way sync matches
 * them, not by text lines.
 */
export type BackupChange =
  /** the oldest backup: nothing to compare with. */
  | {type: 'Oldest'}
  /** either text doesn't parse. */
  | {type: 'Errors'}
  | {type: 'None'}
  /** only titles, comments, or blank lines differ. */
  | {type: 'TextOnly'}
  /** the same tabs, moved, pinned, or regrouped. */
  | {type: 'Rearranged'}
  | {type: 'Counts'; opened: Count; closed: Count}

export function readBackupChange(
  older: string | undefined,
  newer: string
): BackupChange {
  if (older == null) return {type: 'Oldest'}
  const before = parse(older)
  const after = parse(newer)
  if (before.type === 'Failed' || after.type === 'Failed')
    return {type: 'Errors'}
  // the older text as a browser, so the newer reads as an edit applied to it.
  const snap = snapOf(before)
  const closing = readClosing(snap, after)
  const opening = readOpening(snap, after)
  // windows by count, not the confirm's: it skips a window of only new tabs,
  // since losing one needs no asking, but here every window is a change. two
  // texts have no window IDs, so a window whose tabs all changed can't be told
  // from one closing as another opens; it reads as staying open.
  const wins = after.wins.length - before.wins.length
  const closed = {wins: Math.max(0, -wins), tabs: closing.tabs.length}
  const opened = {wins: Math.max(0, wins), tabs: opening.tabs.length}
  if (closed.tabs || closed.wins || opened.tabs || opened.wins)
    return {type: 'Counts', opened, closed}
  if (diff(snap, after).length) return {type: 'Rearranged'}
  return older === newer ? {type: 'None'} : {type: 'TextOnly'}
}

/** a browser holding a doc's windows, tabs, and tab groups, with made-up IDs. */
export function snapOf(doc: Readonly<Doc>): Snap {
  let nextID = 1
  const wins: WinSnap[] = []
  const groups: GroupSnap[] = []
  for (const win of doc.wins) {
    const winID = nextID++
    const tabs: WinSnap['tabs'][number][] = []
    for (const node of win.nodes) {
      let groupID: number = noGroupID
      if (node.type === 'Group' && !node.pinned) {
        groupID = nextID++
        groups.push({id: groupID, winID, title: node.name})
      }
      const pinned = node.type === 'Group' && node.pinned
      for (const tab of node.type === 'Tab' ? [node] : node.tabs)
        tabs.push({
          id: nextID++,
          url: tab.url,
          title: tab.title,
          pinned,
          groupID,
          own: false
        })
    }
    wins.push({id: winID, tabs, activeTabID: undefined})
  }
  return {wins, groups}
}
