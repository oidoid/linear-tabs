export type EOL = '\n' | '\r\n'

/** one indent level. */
export type Indent = '\t' | '  '

/** a line of the file as written. */
export type Line = {
  /**
   * the whole indent levels before the text, as read. a write rewrites them in
   * the doc's `indent`, except on a blank line.
   */
  indent: string
  /** the rest, without its line ending, since every write normalizes it. */
  text: string
}

export type Doc = {
  type: 'Doc'
  /** leading and trailing blank lines are dropped. */
  wins: Win[]
  /** the more common ending, or LF on a tie or none. */
  eol: EOL
  /**
   * the more common first level of an indented line, or two spaces on a tie
   * or none.
   */
  indent: Indent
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

/** a file with errors has no doc, so every error is listed instead. */
export type ParseFailure = {type: 'Failed'; errors: ParseError[]}

export type ParseResult = Doc | ParseFailure

export type ParseErrorCode =
  | 'E1' // a group header with no indented tab after it.
  | 'E2' // a line in a group that isn't a tab.
  | 'E3' // an indent that doesn't fit: uneven, or with nothing to sit under.

export type ParseError = {
  /** 1-based, counting every line of the file. */
  line: number
  code: ParseErrorCode
  msg: string
}

// browser side, from windows.getAll({populate: true}) and tabGroups.query({}).

export type Snap = {
  windows: WinSnap[]
  groups: GroupSnap[]
}

export type WinSnap = {
  windowID: number
  tabs: TabSnap[]
  /** names a closing window in the confirm list; absent in some test fakes. */
  activeTabID?: number | undefined
}

export type TabSnap = {
  tabID: number
  /** normalized. */
  url: string
  /** written to the file; never used to match. */
  title: string
  pinned: boolean
  /** -1 when ungrouped, as Chrome reports it. */
  groupID: number
}

export type GroupSnap = {
  groupID: number
  windowID: number
  title: string
}

/** Chrome's `tabGroups.TAB_GROUP_ID_NONE`. */
export const noGroupID: number = -1
