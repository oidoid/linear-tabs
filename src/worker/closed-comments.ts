import {tabsOf} from '../core/match.ts'
import type {Comment, Doc, Snap, Tab} from '../core/model.ts'

/** most closed tabs whose comments are remembered; the oldest is dropped first. */
export const maxClosedTabs: number = 1_000

/**
 * the comments of tabs closed in the browser, to put back when the same address
 * opens again, eg by Ctrl+Shift+T. in memory only, never in the store, which is
 * on disk (readme: Permissions and Privacy), so a stopped worker forgets them.
 * that's rare while a file syncs, since `FocusPoll` keeps the worker running,
 * but takes only about 30 idle seconds in manual sync. never changes: each step
 * returns the comments after it, so one not taken loses none.
 */
export class ClosedComments {
  /** the last closed tab's at each URL, oldest first. */
  readonly #commentsByURL: ReadonlyMap<string, Comment[]>

  constructor(commentsByURL: ReadonlyMap<string, Comment[]> = new Map()) {
    this.#commentsByURL = commentsByURL
  }

  /**
   * commentsByTabID with the comments of each reopened tab added: one the last
   * sync didn't know, whose line in the file, if any, has none.
   */
  putBack(
    prev: Readonly<Doc> | undefined,
    snap: Readonly<Snap>,
    commentsByTabID: ReadonlyMap<number, readonly Comment[]>
  ): ReadonlyMap<number, readonly Comment[]> {
    const urls = new Set(commentedTabs(prev).map(tab => tab.url))
    const ret = new Map(commentsByTabID)
    for (const tab of snap.wins.flatMap(win => win.tabs)) {
      const comments = this.#commentsByURL.get(tab.url)
      if (!comments || urls.has(tab.url) || commentsByTabID.has(tab.id))
        continue
      ret.set(tab.id, comments)
      // once, if the address opened twice.
      urls.add(tab.url)
    }
    return ret
  }

  /**
   * forgets comments typed into the file since base, so none is there twice.
   * with no base, any in the file counts as typed.
   */
  onRead(base: Readonly<Doc> | undefined, doc: Readonly<Doc>): ClosedComments {
    if (!this.#commentsByURL.size) return this
    const counts = countComments(doc)
    for (const [text, num] of countComments(base)) add(counts, text, -num)
    const ret = new Map<string, Comment[]>()
    for (const [url, comments] of this.#commentsByURL) {
      const kept = comments.filter(
        comment => (counts.get(comment.text) ?? 0) <= 0
      )
      if (kept.length) ret.set(url, kept)
    }
    return new ClosedComments(ret)
  }

  /**
   * the file changed from prev to doc by a write: remembers the comments of tabs
   * that closed, and forgets those now back.
   */
  onWrite(prev: Readonly<Doc>, doc: Readonly<Doc>): ClosedComments {
    const ret = new Map(this.#commentsByURL)
    const tabs = commentedTabs(doc)
    for (const tab of tabs) {
      const texts = new Set(tab.comments.map(comment => comment.text))
      if (ret.get(tab.url)?.every(comment => texts.has(comment.text)))
        ret.delete(tab.url)
    }
    // a tab keeps its comments when it goes to another page, so it's closed
    // only if no tab is left with them, the same address first. by counts, since
    // searching the tabs for each closed one would be quadratic.
    const byTab = new Map<string, number>()
    const byComments = new Map<string, number>()
    for (const tab of tabs) {
      add(byTab, tabKey(tab), 1)
      add(byComments, commentsKey(tab), 1)
    }
    const closed = commentedTabs(prev)
      .filter(tab => {
        if (!byTab.get(tabKey(tab))) return true
        add(byTab, tabKey(tab), -1)
        add(byComments, commentsKey(tab), -1)
        return false
      })
      .filter(tab => {
        if (!byComments.get(commentsKey(tab))) return true
        add(byComments, commentsKey(tab), -1)
        return false
      })
    for (const tab of closed) {
      // last, as the newest.
      ret.delete(tab.url)
      ret.set(tab.url, tab.comments)
    }
    for (const url of ret.keys()) {
      if (ret.size <= maxClosedTabs) break
      ret.delete(url)
    }
    return new ClosedComments(ret)
  }
}

function add(counts: Map<string, number>, key: string, num: number): void {
  counts.set(key, (counts.get(key) ?? 0) + num)
}

function commentedTabs(doc: Readonly<Doc> | undefined): Tab[] {
  return (doc?.wins ?? [])
    .flatMap(win => tabsOf(win))
    .filter(tab => tab.comments.length)
}

function countComments(doc: Readonly<Doc> | undefined): Map<string, number> {
  const ret = new Map<string, number>()
  for (const {text} of commentedTabs(doc).flatMap(tab => tab.comments))
    add(ret, text, 1)
  return ret
}

function commentsKey(tab: Readonly<Tab>): string {
  return JSON.stringify(tab.comments.map(comment => comment.text))
}

function tabKey(tab: Readonly<Tab>): string {
  return `${tab.url} ${commentsKey(tab)}`
}
