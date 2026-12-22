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
   * blank lines before, excluding an unnamed group's heading; empty for the
   * first window.
   */
  gap: Line[]
  nodes: Node[]
}

export type Node = Tab | Group

export type Group = {
  type: 'Group'
  /** blank for an unnamed group; undefined for one that opens the file. */
  heading: Line | undefined
  /**
   * '' when unnamed; otherwise the browser's exact name: the heading without
   * trailing whitespace, and with each backslash escape read. `\n` is a line
   * feed, `\r` a carriage return, and any other the character after it, so
   * `\pin` is `pin`, not the pinned group.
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
  /** the page title as the file writes it; never used to match tabs. */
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
  | 'E1' // a group heading with no indented tab after it.
  | 'E2' // a line in a group that isn't a tab.
  | 'E3' // an indent that doesn't fit: uneven, or with nothing to sit under.

export type ParseError = {
  /** 1-based, counting every line of the file. */
  line: number
  code: ParseErrorCode
  msg: string
}

// what the browser holds, read all at once: its windows, each window's tabs,
// and its tab groups. the file's side is the `Doc`, above.

export type Snap = {
  wins: WinSnap[]
  groups: GroupSnap[]
}

export type WinSnap = {
  id: number
  tabs: TabSnap[]
  /** names a closing window in the confirm list. */
  activeTabID: number | undefined
}

export type TabSnap = {
  id: number
  /** normalized. */
  url: string
  /**
   * written to the file; never used to match. empty until the page has one,
   * so the file keeps the title its line has.
   */
  title: string
  pinned: boolean
  /** -1 when ungrouped, as Chromium reports it. */
  groupID: number
}

export type GroupSnap = {
  id: number
  winID: number
  title: string
}

/**
 * the browser calls ops need: a narrow wrapper of Chromium's extension APIs
 * [`tabs`](https://developer.chrome.com/docs/extensions/reference/api/tabs),
 * [`tabGroups`](https://developer.chrome.com/docs/extensions/reference/api/tabGroups),
 * and [`windows`](https://developer.chrome.com/docs/extensions/reference/api/windows),
 * not an implementation of them. backed by those APIs at runtime, and held in
 * memory in tests.
 */
export type TabStrip = {
  /** whether "Allow access to file URLs" is on, which opening one needs. */
  opensFileURLs(): Promise<boolean>
  querySnap(): Promise<Snap>
  queryTab(tabID: number): Promise<{winID: number; index: number}>
  /** the window and the indexes of the group's first and last tabs. */
  queryGroup(groupID: number): Promise<{
    winID: number
    first: number
    last: number
  }>
  createWin(
    seed: {tabID: number} | {url: string | undefined}
  ): Promise<{winID: number; tabID: number}>
  /** opens the browser's own new tab page when url is undefined. */
  createTab(winID: number, url: string | undefined): Promise<number>
  setPinned(tabID: number, pinned: boolean): Promise<void>
  ungroup(tabIDs: number[]): Promise<void>
  moveGroup(groupID: number, winID: number, index: number): Promise<void>
  moveTab(tabID: number, winID: number, index: number): Promise<void>
  /** adds tabs to a group, or to a new one when groupID is undefined. */
  group(
    tabIDs: number[],
    groupID: number | undefined,
    winID: number
  ): Promise<number>
  setGroupTitle(groupID: number, title: string): Promise<void>
  closeTabs(tabIDs: number[]): Promise<void>
}

export const noGroupID: typeof chrome.tabGroups.TAB_GROUP_ID_NONE = -1
