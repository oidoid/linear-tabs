export type EOL = '\n' | '\r\n'

/** a raw line; its ending is dropped, since every write normalizes it. */
export type Line = {readonly indent: string; readonly text: string}

export type Doc = {
  /** leading and trailing blank lines are dropped. */
  readonly wins: readonly Win[]
  /** the more common ending, or LF on a tie or none. */
  readonly eol: EOL
  /** whether the last non-blank line had an ending. */
  readonly finalEOL: boolean
}

export type Win = {
  /**
   * blank lines before, excluding an unnamed group's header; empty for the
   * first window.
   */
  readonly gap: readonly Line[]
  readonly nodes: readonly Node[]
}

export type Node = Tab | Group

export type Group = {
  readonly type: 'Group'
  /** blank for an unnamed group; undefined for one that opens the file. */
  readonly header: Line | undefined
  /** '' when unnamed; otherwise the header without trailing whitespace, escapes read. */
  readonly name: string
  readonly pinned: boolean
  readonly tabs: readonly Tab[]
}

export type Tab = {
  readonly type: 'Tab'
  readonly line: Line
  /** normalized href. */
  readonly url: string
  /** for people only; never used to match. */
  readonly title: string
  readonly comments: readonly Comment[]
}

/** text: after the tab's indent plus one level. */
export type Comment = {readonly line: Line; readonly text: string}

export type ParseResult =
  | {readonly type: 'Parsed'; readonly doc: Doc}
  | {readonly type: 'Failed'; readonly errors: readonly ParseError[]}

export type ParseErrorCode = 'E1' | 'E2' | 'E3'

export type ParseError = {
  /** 1-based, counting every line of the file. */
  readonly line: number
  readonly code: ParseErrorCode
  readonly message: string
}
