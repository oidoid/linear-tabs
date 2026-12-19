export type EOL = '\n' | '\r\n'

/** a line of the file as written. */
export type Line = {
  /** the spaces and tabs before the text, kept as written. */
  indent: string
  /** the rest, without its line ending, since every write normalizes it. */
  text: string
}

export type Doc = {
  /** leading and trailing blank lines are dropped. */
  wins: Win[]
  /** the more common ending, or LF on a tie or none. */
  eol: EOL
  /** whether the last non-blank line had a line ending. */
  eof: boolean
}

export type Win = {
  /**
   * blank lines before, excluding an unnamed group's header; empty for the
   * first window.
   */
  gap: Line[]
  nodes: Node[]
}

export type Node = Tab | Group

export type Group = {
  type: 'Group'
  /** blank for an unnamed group; undefined for one that opens the file. */
  header: Line | undefined
  /**
   * '' when unnamed; otherwise the header without trailing whitespace, and
   * with each backslash escape read as the character after it: `\pin` is
   * `pin`, not the pinned group.
   */
  name: string
  /** true only for a window's first group, headed `pin` in any case. */
  pinned: boolean
  tabs: Tab[]
}

export type Tab = {
  type: 'Tab'
  line: Line
  /** normalized href. */
  url: string
  /** the page title the user sees; never used to match tabs. */
  title: string
  comments: Comment[]
}

export type Comment = {
  /** kept whole, so an unchanged comment is written back exactly. */
  line: Line
  /**
   * after the tab's indent plus one level, so the comment can be re-indented
   * when its tab moves.
   */
  text: string
}

export type ParseResult =
  {type: 'Parsed'; doc: Doc} | {type: 'Failed'; errors: ParseError[]}

export type ParseErrorCode =
  | 'E1' // a group header with no indented tab after it.
  | 'E2' // a line in a group that isn't a tab.
  | 'E3' // an indent that doesn't fit: uneven, or with nothing to sit under.

export type ParseError = {
  /** 1-based, counting every line of the file. */
  line: number
  code: ParseErrorCode
  message: string
}
