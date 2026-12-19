import type {ParseResult, Tab} from '../core/model.ts'

/**
 * prints a parse in the reading notation, one node per line, indented two
 * spaces a level: `window`, `tab "<title>" <normalized URL>`,
 * `group "<name>"`, `unnamed` (an unnamed group), `pinned` (a window's
 * pinned tabs), `comment "<text>"` (without its tab's levels), or, for a
 * failed parse, `error <line> <code> "<message>"`. quoted strings escape `"`
 * and `\`, and tests mark a space `␣` and a tab `⇥`.
 */
export function formatReading(result: ParseResult): string {
  if (result.type === 'Failed')
    return result.errors
      .map(err => `error ${err.line} ${err.code} ${quote(err.message)}`)
      .join('\n')
  const lines: string[] = []
  for (const win of result.doc.wins) {
    lines.push('window')
    for (const node of win.nodes) {
      if (node.type === 'Tab') {
        formatTab(lines, node, '  ')
        continue
      }
      lines.push(
        node.pinned
          ? '  pinned'
          : node.name === ''
            ? '  unnamed'
            : `  group ${quote(node.name)}`
      )
      for (const tab of node.tabs) formatTab(lines, tab, '    ')
    }
  }
  return lines.join('\n')
}

function formatTab(lines: string[], tab: Tab, indent: string): void {
  lines.push(`${indent}tab ${quote(tab.title)} ${tab.url}`)
  for (const comment of tab.comments)
    lines.push(`${indent}  comment ${quote(comment.text)}`)
}

function quote(text: string): string {
  return `"${text.replace(/[\\"]/g, '\\$&')}"`
}
