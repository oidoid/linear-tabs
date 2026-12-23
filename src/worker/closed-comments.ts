import {tabsOf} from '../core/match.ts'
import type {Comment, Doc, Snap, Tab} from '../core/model.ts'

/** most closed tabs whose comments are remembered; the oldest is dropped first. */
export const maxClosedTabs: number = 100

/**
 * the comments of tabs closed in the browser, to put back when the same address
 * opens again, eg by Ctrl+Shift+T. in memory only, never in the store, which is
 * on disk (readme: Permissions and Privacy), so a stopped worker forgets them.
 */
export class ClosedComments {
  /** the last closed tab's at each URL, oldest first. */
  readonly #commentsByURL: Map<string, Comment[]> = new Map()

  clear(): void {
    this.#commentsByURL.clear()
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
  onRead(base: Readonly<Doc> | undefined, doc: Readonly<Doc>): void {
    if (!this.#commentsByURL.size) return
    const counts = countComments(doc)
    for (const [text, num] of countComments(base))
      counts.set(text, (counts.get(text) ?? 0) - num)
    for (const [url, comments] of this.#commentsByURL) {
      const kept = comments.filter(
        comment => (counts.get(comment.text) ?? 0) <= 0
      )
      if (kept.length) this.#commentsByURL.set(url, kept)
      else this.#commentsByURL.delete(url)
    }
  }

  /**
   * the file changed from prev to doc by a write: remembers the comments of tabs
   * that closed, and forgets those now back.
   */
  onWrite(prev: Readonly<Doc>, doc: Readonly<Doc>): void {
    const tabs = commentedTabs(doc)
    for (const tab of tabs)
      if (this.#commentsByURL.has(tab.url)) {
        const texts = new Set(tab.comments.map(comment => comment.text))
        const comments = this.#commentsByURL.get(tab.url)!
        if (comments.every(comment => texts.has(comment.text)))
          this.#commentsByURL.delete(tab.url)
      }
    // a tab keeps its comments when it goes to another page, so it's closed
    // only if no tab is left with them, the same address first.
    const left = [...tabs]
    const take = (is: (tab: Readonly<Tab>) => boolean): boolean => {
      const i = left.findIndex(is)
      if (i >= 0) left.splice(i, 1)
      return i >= 0
    }
    const closed = commentedTabs(prev)
      .filter(
        tab =>
          !take(other => other.url === tab.url && hasSameComments(other, tab))
      )
      .filter(tab => !take(other => hasSameComments(other, tab)))
    for (const tab of closed) {
      // last, as the newest.
      this.#commentsByURL.delete(tab.url)
      this.#commentsByURL.set(tab.url, tab.comments)
    }
    for (const url of this.#commentsByURL.keys()) {
      if (this.#commentsByURL.size <= maxClosedTabs) break
      this.#commentsByURL.delete(url)
    }
  }
}

function commentedTabs(doc: Readonly<Doc> | undefined): Tab[] {
  return (doc?.wins ?? [])
    .flatMap(win => tabsOf(win))
    .filter(tab => tab.comments.length)
}

function countComments(doc: Readonly<Doc> | undefined): Map<string, number> {
  const ret = new Map<string, number>()
  for (const {text} of commentedTabs(doc).flatMap(tab => tab.comments))
    ret.set(text, (ret.get(text) ?? 0) + 1)
  return ret
}

function hasSameComments(l: Readonly<Tab>, r: Readonly<Tab>): boolean {
  return (
    l.comments.length === r.comments.length &&
    l.comments.every((comment, i) => comment.text === r.comments[i]!.text)
  )
}
