import type {Doc, Line} from './model.ts'
import {readIndent} from './parse.ts'
import {isNewTab} from './url.ts'

/**
 * writes raw lines, with each line ending and indent level in the doc's
 * style; see the `round-trip:` and `empty-files:` tests.
 */
export function serialize(doc: Readonly<Doc>): string {
  if (isEmptyState(doc)) return ''
  const text = linesOf(doc)
    .map(ln => writeIndent(ln, doc.indent) + ln.text)
    .join(doc.eol)
  return doc.eof ? text + doc.eol : text
}

/** the doc's lines in order: the file's, without leading and trailing blanks. */
export function linesOf(doc: Readonly<Doc>): Line[] {
  const lines: Line[] = []
  for (const [i, win] of doc.wins.entries()) {
    if (i) lines.push(...win.gap)
    for (const node of win.nodes) {
      const tabs = node.type === 'Tab' ? [node] : node.tabs
      if (node.type === 'Group' && node.heading) lines.push(node.heading)
      for (const tab of tabs)
        lines.push(tab.line, ...tab.comments.map(comment => comment.line))
    }
  }
  return lines
}

/** a blank line keeps its whitespace; it has no levels to rewrite. */
function writeIndent(ln: Readonly<Line>, indent: string): string {
  if (!ln.text) return ln.indent
  return indent.repeat(readIndent(ln.indent, Infinity).indentLvl)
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
