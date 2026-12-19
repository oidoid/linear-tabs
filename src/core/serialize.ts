import type {Doc, Line} from './model.ts'
import {isNewTab} from './url.ts'

/** writes raw lines; see the `round-trip:` and `empty-files:` tests. */
export function serialize(doc: Readonly<Doc>): string {
  if (isEmptyState(doc)) return ''
  const lines: Line[] = []
  for (const [i, win] of doc.wins.entries()) {
    if (i) lines.push(...win.gap)
    for (const node of win.nodes) {
      const tabs = node.type === 'Tab' ? [node] : node.tabs
      if (node.type === 'Group' && node.header) lines.push(node.header)
      for (const tab of tabs)
        lines.push(tab.line, ...tab.comments.map(comment => comment.line))
    }
  }
  const text = lines.map(ln => ln.indent + ln.text).join(doc.eol)
  return doc.eof ? text + doc.eol : text
}

/**
 * whether the doc is one window holding one ungrouped new tab with no
 * comments, which is written as an empty file.
 */
function isEmptyState(doc: Readonly<Doc>): boolean {
  const [win] = doc.wins
  const [node] = win?.nodes ?? []
  return (
    doc.wins.length === 1 &&
    win!.nodes.length === 1 &&
    node?.type === 'Tab' &&
    isNewTab(node.url) &&
    !node.comments.length
  )
}
