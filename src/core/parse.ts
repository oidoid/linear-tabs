import type {
  Comment,
  Doc,
  EOL,
  Group,
  Indent,
  Line,
  Node,
  ParseError,
  ParseErrorCode,
  ParseResult,
  Tab,
  Win
} from './model.ts'
import {isLikeHost, isScheme, isURL, newTabURL, parseURL} from './url.ts'

/** a line of the file, with its indent read. */
type RawLine = {
  /** the line's number, counting from 1. */
  num: number
  /** without its line ending. */
  rawText: string
  /** undefined only for the last line, when the file ends without one. */
  ending: 'LF' | 'CRLF' | undefined
  /** true if empty or only whitespace. */
  blank: boolean
  /** see `readIndentLvl()`. */
  indentLvl: number
  line: Line
}

type TabLine = {url: string; title: string}

/** what an indented line belongs to. */
type Context = TopContext | TopTabContext | GroupContext

/** nothing open, as at a window's start: an indented line can't come here. */
type TopContext = {type: 'Top'}

/** a tab outside any group: an indented line is its comment. */
type TopTabContext = {type: 'TopTab'; comments: Comment[]}

/** a group of any kind: an indented line is a tab or a comment. */
type GroupContext = {
  type: 'Group'
  heading: RawLine | undefined
  name: string
  tabs: Tab[]
  /** the last tab's, or undefined before the first tab. */
  comments: Comment[] | undefined
  hasLines: boolean
}

/**
 * added to E1 and E2 messages when the line starts with what looks like a
 * host, since `example.com` without `https://` reads as a group name or junk.
 */
const hostHint: string = '; URLs need a scheme, eg https://example.com'

export function parse(text: string): ParseResult {
  return new Parser(readLines(text)).parse()
}

/** reads non-blank lines and runs of blank lines into windows. */
class Parser {
  readonly #lines: readonly RawLine[]
  readonly #rawTexts: readonly string[]
  readonly #errors: ParseError[] = []
  readonly #wins: Win[] = []
  #gap: Line[] = []
  #nodes: Node[] = []
  #ctx: Context = {type: 'Top'}

  constructor(lines: readonly RawLine[]) {
    this.#lines = lines
    this.#rawTexts = lines.map(ln => ln.rawText)
  }

  parse(): ParseResult {
    const lines = this.#lines
    const eol = detectEOL(lines)
    const indent = detectIndent(lines)
    const first = lines.findIndex(ln => !ln.blank)
    if (first === -1) return newEmptyDoc(eol)
    const last = lines.findLastIndex(ln => !ln.blank)
    if (lines[first]!.indentLvl) this.#openUnnamedGroup(undefined)
    for (let i = first; i <= last; i++) {
      const ln = lines[i]!
      if (!ln.blank) {
        this.#readLine(ln)
        continue
      }
      let next = i
      while (lines[next]!.blank) next++
      this.#readBlanks(lines.slice(i, next), lines[next]!)
      i = next - 1
    }
    const wins = this.#end()
    if (this.#errors.length)
      return {
        type: 'Failed',
        errors: this.#errors.toSorted((l, r) => l.line - r.line)
      }
    return {
      type: 'Doc',
      wins,
      eol,
      indent,
      eof: lines[last]!.ending !== undefined
    }
  }

  /** blanks followed by the next non-blank line. */
  #readBlanks(blanks: readonly RawLine[], next: Readonly<RawLine>): void {
    this.#close()
    if (!next.indentLvl) return this.#newWin(blanks)
    // one blank line opens an unnamed group in the same window; more start a
    // window that opens with one.
    if (blanks.length > 1) this.#newWin(blanks.slice(0, -1))
    this.#openUnnamedGroup(blanks.at(-1))
  }

  #readLine(ln: Readonly<RawLine>): void {
    if (!ln.indentLvl) return this.#readTopLine(ln)
    const ctx = this.#ctx
    if (ctx.type === 'TopTab') {
      if (ln.indentLvl < 1)
        return this.#report(
          ln,
          'E3',
          'indented line under a tab with no whole indent level'
        )
      ctx.comments.push(newComment(ln, 1))
      return
    }
    if (ctx.type === 'Top') throw Error('indented line outside a group or tab')

    ctx.hasLines = true
    if (ln.indentLvl >= 2) {
      if (ctx.comments) ctx.comments.push(newComment(ln, 2))
      else this.#report(ln, 'E3', "comment before the group's first tab")
      return
    }
    // a line that should be a tab but isn't still counts as one, so the lines
    // under it read as its comments.
    ctx.comments = []
    if (!Number.isInteger(ln.indentLvl))
      return this.#report(
        ln,
        'E3',
        'uneven indent: a level is two spaces or one tab'
      )
    const tabLine = readTabLine(this.#rawTexts, ln)
    if (!tabLine) {
      const hint = isLikeHost(firstWord(ln.line.text)) ? hostHint : ''
      return this.#report(
        ln,
        'E2',
        `expected a tab in a group: a URL, then an optional title${hint}`
      )
    }
    ctx.tabs.push({
      type: 'Tab',
      line: ln.line,
      ...tabLine,
      comments: ctx.comments
    })
  }

  #openUnnamedGroup(heading: Readonly<RawLine> | undefined): void {
    this.#ctx = {
      type: 'Group',
      heading,
      name: '',
      tabs: [],
      comments: undefined,
      hasLines: false
    }
  }

  #end(): Win[] {
    this.#close()
    this.#wins.push({gap: this.#gap, nodes: this.#nodes})
    return this.#wins
  }

  #readTopLine(ln: Readonly<RawLine>): void {
    this.#close()
    const tabLine = readTabLine(this.#rawTexts, ln)
    if (tabLine) {
      const comments: Comment[] = []
      this.#nodes.push({type: 'Tab', line: ln.line, ...tabLine, comments})
      this.#ctx = {type: 'TopTab', comments}
      return
    }
    this.#ctx = {
      type: 'Group',
      heading: ln,
      name: readGroupName(ln.rawText),
      tabs: [],
      comments: undefined,
      hasLines: false
    }
  }

  #close(): void {
    const ctx = this.#ctx
    this.#ctx = {type: 'Top'}
    if (ctx.type !== 'Group') return
    if (!ctx.hasLines && ctx.heading) {
      const hint = isLikeHost(firstWord(ctx.heading.rawText)) ? hostHint : ''
      this.#report(
        ctx.heading,
        'E1',
        `group "${trimName(ctx.heading.rawText)}" has no indented tab after it${hint}`
      )
    }
    this.#nodes.push(newGroup(ctx, this.#nodes.length === 0))
  }

  #newWin(blanks: readonly RawLine[]): void {
    this.#wins.push({gap: this.#gap, nodes: this.#nodes})
    this.#gap = blanks.map(ln => ln.line)
    this.#nodes = []
  }

  #report(ln: Readonly<RawLine>, code: ParseErrorCode, msg: string): void {
    this.#errors.push({line: ln.num, code, msg})
  }
}

/**
 * the leading whitespace in levels: a tab or two spaces is 1, and a lone
 * space .5, so a fraction means an uneven indent. 3 spaces is 1.5, and a
 * space then a tab is 1.5 too, since a tab is always a whole level.
 */
export function readIndentLvl(rawText: string): number {
  let lvl = 0
  for (let i = 0; ;) {
    if (rawText[i] === '\t') {
      lvl++
      i++
    } else if (rawText[i] === ' ' && rawText[i + 1] === ' ') {
      lvl++
      i += 2
    } else if (rawText[i] === ' ') {
      lvl += 0.5
      i++
    } else return lvl
  }
}

/** reads one level at a time: a tab, or two spaces. */
export function readIndent(
  raw: string,
  maxLevels: number
): {indentLvl: number; indent: string} {
  let i = 0
  let indentLvl = 0
  while (indentLvl < maxLevels) {
    if (raw[i] === '\t') i++
    else if (raw[i] === ' ' && raw[i + 1] === ' ') i += 2
    else break
    indentLvl++
  }
  return {indentLvl, indent: raw.slice(0, i)}
}

/**
 * whether a line starts with a URL, so it's a tab where one fits. a line that's
 * only a scheme, eg `Work:`, is a group name if any line under it does too.
 */
export function isTabAt(lines: readonly string[], i: number): boolean {
  if (!startsWithURL(lines[i]!)) return false
  if (!isScheme(lines[i]!.trim())) return true
  const lvl = readIndentLvl(lines[i]!)
  for (let j = i + 1; j < lines.length; j++) {
    // a blank line has no level.
    if (isBlank(lines[j]!) || readIndentLvl(lines[j]!) <= lvl) break
    if (startsWithURL(lines[j]!)) return false
  }
  return true
}

/**
 * a URL needs a nonwhitespace character right after its scheme's colon, unless
 * the scheme is the whole line: `Work: Q3` is always a group name.
 */
export function startsWithURL(ln: string): boolean {
  const text = trimEnd(ln.replace(/^[ \t]+/, ''))
  const word = firstWord(text)
  return isURL(word) && (!isScheme(word) || word === text)
}

/**
 * whether text is empty or only whitespace of any kind, eg a no-break space,
 * though only spaces and tabs indent a line or end a URL.
 */
export function isBlank(text: string): boolean {
  return !text.trim()
}

/** reads a group heading's name: trailing whitespace dropped, escapes read. */
function readGroupName(raw: string): string {
  return trimName(raw).replace(/\\(.)/gs, (_, char: string) =>
    char === 'n' ? '\n' : char === 'r' ? '\r' : char
  )
}

/** a heading without its trailing whitespace, except an escaped character. */
export function trimName(raw: string): string {
  const text = trimEnd(raw)
  const slashes = /\\*$/.exec(text)![0].length
  // in an even run, each backslash escapes another, not the whitespace.
  return slashes % 2 ? raw.slice(0, text.length + 1) : text
}

export function trimEnd(text: string): string {
  return text.replace(/[ \t]+$/, '')
}

/** up to a space or tab, eg a tab line's URL. */
export function firstWord(text: string): string {
  return /^[^ \t]*/.exec(text)![0]
}

function readLines(text: string): RawLine[] {
  const pieces = text.split('\n')
  // a final LF ends the last line rather than starting another.
  if (pieces.at(-1) === '') pieces.pop()
  return pieces.map((piece, i) => {
    const lf = i < pieces.length - 1 || text.endsWith('\n')
    const crlf = lf && piece.endsWith('\r')
    const rawText = crlf ? piece.slice(0, -1) : piece
    const blank = isBlank(rawText)
    const {indent} = readIndent(rawText, Infinity)
    const rest = rawText.slice(indent.length)
    return {
      num: i + 1,
      rawText,
      ending: crlf ? 'CRLF' : lf ? 'LF' : undefined,
      blank,
      indentLvl: blank ? 0 : readIndentLvl(rawText),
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

function detectIndent(lines: readonly RawLine[]): Indent {
  let tabs = 0
  let spaces = 0
  for (const ln of lines) {
    if (ln.blank) continue
    if (ln.rawText.startsWith('\t')) tabs++
    else if (ln.rawText.startsWith('  ')) spaces++
  }
  return tabs > spaces ? '\t' : '  '
}

function newEmptyDoc(eol: EOL): Doc {
  const tab: Tab = {
    type: 'Tab',
    line: {indent: '', text: newTabURL},
    url: newTabURL,
    title: '',
    comments: []
  }
  // a new file ends with a line ending.
  return {
    type: 'Doc',
    wins: [{gap: [], nodes: [tab]}],
    eol,
    indent: '  ',
    eof: true
  }
}

function readTabLine(
  rawTexts: readonly string[],
  ln: Readonly<RawLine>
): TabLine | undefined {
  if (!isTabAt(rawTexts, ln.num - 1)) return
  const {text} = ln.line
  const word = firstWord(text)
  const url = parseURL(word)
  if (url == null) return
  return {url, title: trimEnd(text.slice(word.length).replace(/^[ \t]+/, ''))}
}

function newComment(ln: Readonly<RawLine>, levels: number): Comment {
  return {
    line: ln.line,
    text: ln.rawText.slice(readIndent(ln.rawText, levels).indent.length)
  }
}

function newGroup(ctx: Readonly<GroupContext>, first: boolean): Group {
  const heading = ctx.heading?.rawText
  return {
    type: 'Group',
    heading: ctx.heading?.line,
    name: ctx.name,
    pinned:
      first && heading != null && trimEnd(heading).toLowerCase() === 'pin',
    tabs: ctx.tabs
  }
}
