import type {TabPlace} from '../../core/file-tabs.ts'
import {findTabs, splitTabs} from '../../core/file-tabs.ts'
import type {Doc, Snap, Tab} from '../../core/model.ts'
import {parse} from '../../core/parse.ts'
import {fire} from '../../worker/fire.ts'
import {
  chromeFocuser,
  formatClosed,
  listenShow,
  setShows,
  showLine,
  tabNodes
} from '../focus.ts'

/**
 * View File's text, exactly the file's, with each line whose tab is open a
 * button that shows it, as in the prompt.
 */
export class FileView {
  readonly #pre: HTMLElement
  readonly #note: HTMLElement
  /** takes the focus when a focused line goes and no other is a button. */
  readonly #button: HTMLElement
  readonly #querySnap: () => Promise<Snap>
  #text: string = ''
  /** undefined for text that isn't a file's, or doesn't parse. */
  #doc: Doc | undefined
  /** every tab's line, in order. */
  #els: Map<Tab, HTMLElement> = new Map()
  /** the tabs open at the last draw. */
  #places: Map<Tab, TabPlace> = new Map()

  constructor(
    pre: HTMLElement,
    note: HTMLElement,
    button: HTMLElement,
    querySnap: () => Promise<Snap>
  ) {
    this.#pre = pre
    this.#note = note
    this.#button = button
    this.#querySnap = querySnap
  }

  init(): void {
    listenShow(
      this.#pre,
      fire(async (el: HTMLElement) => await this.#show(el))
    )
  }

  clear(): void {
    this.#draw('', undefined)
    this.#note.textContent = ''
  }

  drawError(msg: string): void {
    this.#redraw(msg, undefined, {wins: [], groups: []})
    this.#pre.classList.add('error')
  }

  /**
   * draws the text if it changed, and which lines are buttons if that did,
   * keeping the scroll place and focus.
   */
  drawText(text: string, snap: Readonly<Snap>): void {
    const doc = text === this.#text ? this.#doc : parse(text)
    this.#redraw(text, doc?.type === 'Doc' ? doc : undefined, snap)
    this.#pre.classList.remove('error')
  }

  #redraw(text: string, doc: Doc | undefined, snap: Readonly<Snap>): void {
    const lines = [...this.#els]
    const focusedAt = lines.findIndex(([, el]) => el === document.activeElement)
    const focused = lines[focusedAt]
    const focusedID = focused && this.#places.get(focused[0])?.tabID

    if (text !== this.#text) this.#draw(text, doc)
    const prev = this.#places
    this.#places = doc ? findTabs(doc, snap, prev) : new Map<Tab, TabPlace>()
    for (const [tab, el] of this.#els)
      if (prev.has(tab) !== this.#places.has(tab))
        setShows(el, this.#places.has(tab) ? 'Tab' : undefined)

    if (focused) this.#refocus(focusedAt, focusedID)
  }

  #draw(text: string, doc: Doc | undefined): void {
    const {scrollTop, scrollLeft} = this.#pre
    const pageScroll = window.scrollY
    this.#text = text
    this.#doc = doc
    this.#els = new Map()
    this.#places = new Map()
    const nodes = (doc ? splitTabs(text, doc) : [text]).map(piece => {
      if (typeof piece === 'string') return piece
      const el = document.createElement('span')
      el.append(...tabNodes(piece.line.text, document))
      this.#els.set(piece, el)
      return el
    })
    this.#pre.replaceChildren(...nodes)
    this.#pre.scrollTop = scrollTop
    this.#pre.scrollLeft = scrollLeft
    window.scrollTo({top: pageScroll})
  }

  /** focuses the same tab's line, or if it went, the button nearest its place. */
  #refocus(at: number, tabID: number | undefined): void {
    const lines = [...this.#els].flatMap(([tab, el], i) => {
      const place = this.#places.get(tab)
      return place ? [{el, i, tabID: place.tabID}] : []
    })
    const line =
      lines.find(line => line.tabID === tabID) ??
      lines.find(line => line.i >= at) ??
      lines.at(-1)
    const el = line?.el ?? this.#button
    if (el !== document.activeElement) el.focus({preventScroll: true})
  }

  /**
   * shows a line's tab as it is now, since tabs can change with no change to
   * the text, eg one closed and reopened has a new ID.
   */
  async #show(el: HTMLElement): Promise<void> {
    const doc = this.#doc
    const places = this.#places
    const tab = [...this.#els].find(([, tabEl]) => tabEl === el)?.[0]
    if (!doc || !tab) return
    const place = findTabs(doc, await this.#querySnap(), places).get(tab)
    const {text} = tab.line
    this.#note.textContent = place
      ? ((await showLine({text, ...place}, chromeFocuser)) ?? '')
      : formatClosed(text)
  }
}
