import type {
  Comment,
  Doc,
  EOL,
  Group,
  Line,
  Node,
  ParseError,
  ParseErrorCode,
  ParseResult,
  Tab,
  Win
} from './model.ts'
import {emptyFileURL, isURL, looksLikeHost, parseURL} from './url.ts'

/** a line of the file, with its indent read. */
type RawLine = {
  /** 1-based. */
  num: number
  /** without its line ending. */
  rawText: string
  ending: 'LF' | 'CRLF' | undefined
  /** true if empty or only whitespace. */
  blank: boolean
  /** whole levels, plus .5 when a stray space or tab follows them. */
  indentLevel: number
  line: Line
}

type TabLine = {url: string; title: string}

/** what an indented line belongs to. */
type Context =
  /** nothing open, as at a window's start: an indented line can't come here. */
  | {type: 'Top'}
  /** a tab outside any group: an indented line is its comment. */
  | {type: 'TopTab'; comments: Comment[]}
  /** a group of any kind: an indented line is a tab or a comment. */
  | {
      type: 'Group'
      header: RawLine | undefined
      name: string
      tabs: Tab[]
      /** the last tab's, or undefined before the first tab. */
      comments: Comment[] | undefined
      hasLines: boolean
    }

/**
 * a group's first line holding only this is a new tab: how a browser of one
 * pinned or grouped new tab is written, since an empty file would lose the
 * pin or group.
 */
export const newTabMark: string = '\\'

/**
 * added to E1 and E2 messages when the line starts with what looks like a
 * host, since `example.com` without `https://` reads as a group name or junk.
 */
const hostHint: string = '; URLs need a scheme, eg https://example.com'

export function parse(text: string): ParseResult {
  const lines = readLines(text)
  const eol = detectEOL(lines)
  const first = lines.findIndex(ln => !ln.blank)
  if (first === -1) return {type: 'Parsed', doc: newEmptyDoc(eol)}
  const last = lines.findLastIndex(ln => !ln.blank)
  const parser = new Parser()
  if (lines[first]!.indentLevel) parser.openUnnamed(undefined)
  for (let i = first; i <= last; i++) {
    const ln = lines[i]!
    if (!ln.blank) {
      parser.readLine(ln)
      continue
    }
    let next = i
    while (lines[next]!.blank) next++
    parser.readBlanks(lines.slice(i, next), lines[next]!)
    i = next - 1
  }
  const wins = parser.end()
  if (parser.errors.length)
    return {
      type: 'Failed',
      errors: parser.errors.toSorted((l, r) => l.line - r.line)
    }
  return {
    type: 'Parsed',
    doc: {wins, eol, eof: lines[last]!.ending !== undefined}
  }
}

/** reads non-blank lines and runs of blank lines into windows. */
class Parser {
  readonly errors: ParseError[] = []
  readonly #wins: Win[] = []
  #gap: Line[] = []
  #nodes: Node[] = []
  #context: Context = {type: 'Top'}

  /** blanks followed by the next non-blank line. */
  readBlanks(blanks: readonly RawLine[], next: Readonly<RawLine>): void {
    this.#close()
    if (!next.indentLevel) return this.#newWindow(blanks)
    // one blank line opens an unnamed group in the same window; more start a
    // window that opens with one.
    if (blanks.length > 1) this.#newWindow(blanks.slice(0, -1))
    this.openUnnamed(blanks.at(-1))
  }

  readLine(ln: Readonly<RawLine>): void {
    if (!ln.indentLevel) return this.#readTopLine(ln)
    const context = this.#context
    if (context.type === 'TopTab') {
      if (ln.indentLevel < 1)
        return this.#report(
          ln,
          'E3',
          'indented line under a tab with no whole indent level'
        )
      context.comments.push(newComment(ln, 1))
      return
    }
    if (context.type === 'Top')
      throw Error('indented line outside a group or tab')

    context.hasLines = true
    if (ln.indentLevel >= 2) {
      if (context.comments) context.comments.push(newComment(ln, 2))
      else this.#report(ln, 'E3', "comment before the group's first tab")
      return
    }
    const first = context.comments == null
    // a line that should be a tab but isn't still counts as one, so the lines
    // under it read as its comments.
    context.comments = []
    if (!Number.isInteger(ln.indentLevel))
      return this.#report(
        ln,
        'E3',
        'uneven indent: a level is two spaces or one tab'
      )
    const tabLine =
      first && trimEnd(ln.line.text) === newTabMark
        ? {url: emptyFileURL, title: ''}
        : readTabLine(ln.line.text)
    if (!tabLine) {
      const hint = looksLikeHost(firstWord(ln.line.text)) ? hostHint : ''
      return this.#report(
        ln,
        'E2',
        `expected a tab in a group: a URL, then an optional title${hint}`
      )
    }
    context.tabs.push({
      type: 'Tab',
      line: ln.line,
      ...tabLine,
      comments: context.comments
    })
  }

  openUnnamed(header: Readonly<RawLine> | undefined): void {
    this.#context = {
      type: 'Group',
      header,
      name: '',
      tabs: [],
      comments: undefined,
      hasLines: false
    }
  }

  end(): Win[] {
    this.#close()
    this.#wins.push({gap: this.#gap, nodes: this.#nodes})
    return this.#wins
  }

  #readTopLine(ln: Readonly<RawLine>): void {
    this.#close()
    const tabLine = readTabLine(ln.rawText)
    if (tabLine) {
      const comments: Comment[] = []
      this.#nodes.push({type: 'Tab', line: ln.line, ...tabLine, comments})
      this.#context = {type: 'TopTab', comments}
      return
    }
    this.#context = {
      type: 'Group',
      header: ln,
      name: readGroupName(ln.rawText),
      tabs: [],
      comments: undefined,
      hasLines: false
    }
  }

  #close(): void {
    const context = this.#context
    this.#context = {type: 'Top'}
    if (context.type !== 'Group') return
    if (!context.hasLines && context.header) {
      const hint = looksLikeHost(firstWord(context.header.rawText))
        ? hostHint
        : ''
      this.#report(
        context.header,
        'E1',
        `group "${context.name}" has no indented tab after it${hint}`
      )
    }
    this.#nodes.push(newGroup(context, this.#nodes.length === 0))
  }

  #newWindow(blanks: readonly RawLine[]): void {
    this.#wins.push({gap: this.#gap, nodes: this.#nodes})
    this.#gap = blanks.map(ln => ln.line)
    this.#nodes = []
  }

  #report(ln: Readonly<RawLine>, code: ParseErrorCode, message: string): void {
    this.errors.push({line: ln.num, code, message})
  }
}

/** reads one level at a time: a tab, or two spaces. */
export function readIndent(
  raw: string,
  maxLevels: number
): {indentLevel: number; indent: string} {
  let i = 0
  let indentLevel = 0
  while (indentLevel < maxLevels) {
    if (raw[i] === '\t') i++
    else if (raw[i] === ' ' && raw[i + 1] === ' ') i += 2
    else break
    indentLevel++
  }
  return {indentLevel, indent: raw.slice(0, i)}
}

/** reads a group header's name: trailing whitespace dropped, escapes read. */
function readGroupName(raw: string): string {
  return trimEnd(raw).replace(/\\(.)/gs, '$1')
}

export function trimEnd(text: string): string {
  return text.replace(/[ \t]+$/, '')
}

function readLines(text: string): RawLine[] {
  const pieces = text.split('\n')
  // a final LF ends the last line rather than starting another.
  if (pieces.at(-1) === '') pieces.pop()
  return pieces.map((piece, i) => {
    const lf = i < pieces.length - 1 || text.endsWith('\n')
    const crlf = lf && piece.endsWith('\r')
    const rawText = crlf ? piece.slice(0, -1) : piece
    const blank = /^[ \t]*$/.test(rawText)
    const {indentLevel, indent} = readIndent(rawText, Infinity)
    const rest = rawText.slice(indent.length)
    return {
      num: i + 1,
      rawText,
      ending: crlf ? 'CRLF' : lf ? 'LF' : undefined,
      blank,
      indentLevel: blank ? 0 : indentLevel + (/^[ \t]/.test(rest) ? 0.5 : 0),
      line: blank ? {indent: rawText, text: ''} : {indent, text: rest}
    }
  })
}

function detectEOL(lines: readonly RawLine[]): EOL {
  let lf = 0
  let crlf = 0
  for (const ln of lines) {
    if (ln.ending === 'LF') lf++
    else if (ln.ending === 'CRLF') crlf++
  }
  return crlf > lf ? '\r\n' : '\n'
}

function newEmptyDoc(eol: EOL): Doc {
  const tab: Tab = {
    type: 'Tab',
    line: {indent: '', text: emptyFileURL},
    url: emptyFileURL,
    title: '',
    comments: []
  }
  // a new file ends with a line ending.
  return {wins: [{gap: [], nodes: [tab]}], eol, eof: true}
}

function readTabLine(text: string): TabLine | undefined {
  const word = firstWord(text)
  if (!isURL(word)) return
  const url = parseURL(word)
  if (url == null) return
  return {url, title: trimEnd(text.slice(word.length).replace(/^[ \t]+/, ''))}
}

function firstWord(text: string): string {
  return /^[^ \t]*/.exec(text)![0]
}

function newComment(ln: Readonly<RawLine>, levels: number): Comment {
  return {
    line: ln.line,
    text: ln.rawText.slice(readIndent(ln.rawText, levels).indent.length)
  }
}

function newGroup(
  context: Readonly<Extract<Context, {type: 'Group'}>>,
  first: boolean
): Group {
  const header = context.header?.rawText
  return {
    type: 'Group',
    header: context.header?.line,
    name: context.name,
    pinned: first && header != null && trimEnd(header).toLowerCase() === 'pin',
    tabs: context.tabs
  }
}
