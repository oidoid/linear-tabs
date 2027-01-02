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
 * from a tab's change to looking at the tabs, so a burst, eg a restore opening
 * hundreds, looks only now and then, and a tab that's closing is gone.
 */
export const followMillis: number = 100

/**
 * View File's text, exactly the file's, with each line whose tab is open a
 * button that shows it, as in the prompt. while open, it follows the browser's
 * tabs itself, since no sync reports them all, eg in manual sync.
 */
export class FileView {
  readonly #pre: HTMLElement
  readonly #note: HTMLElement
  /** takes the focus when a focused line goes and no other is a button. */
  readonly #button: HTMLElement
  readonly #querySnap: () => Promise<Snap>
  /** the text drawn. */
  #text: string = ''
  /** the text to draw with the next look at the tabs; undefined for none. */
  #nextText: string | undefined
  /** counts looks at the tabs. */
  #looks: number = 0
  /** the last drawn look's number. */
  #drawnLook: number = 0
  #timer: ReturnType<typeof setTimeout> | undefined
  /** undefined for text that isn't a file's, or doesn't parse. */
  #doc: Doc | undefined
  /** every tab's line, in order. */
  #els: Map<Tab, HTMLElement> = new Map()
  /** the tabs open at the last draw. */
  #places: Map<Tab, TabPlace> = new Map()

  readonly #follow = (): void => {
    this.#timer ??= setTimeout(
      fire(async () => {
        this.#timer = undefined
        await this.#look()
      }),
      followMillis
    )
  }

  readonly #onUpdated = (
    _tabID: number,
    change: Readonly<{url?: string}>
  ): void => {
    if (change.url != null) this.#follow()
  }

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

  open(): void {
    browser.tabs.onCreated.addListener(this.#follow)
    browser.tabs.onRemoved.addListener(this.#follow)
    browser.tabs.onReplaced.addListener(this.#follow)
    browser.tabs.onUpdated.addListener(this.#onUpdated)
  }

  /** clears the text and stops following the tabs. */
  close(): void {
    browser.tabs.onCreated.removeListener(this.#follow)
    browser.tabs.onRemoved.removeListener(this.#follow)
    browser.tabs.onReplaced.removeListener(this.#follow)
    browser.tabs.onUpdated.removeListener(this.#onUpdated)
    clearTimeout(this.#timer)
    this.#timer = undefined
    this.#dropText()
    this.#draw('', undefined)
    this.#note.textContent = ''
  }

  drawError(msg: string): void {
    this.#dropText()
    this.#redraw(msg, undefined, {wins: [], groups: []})
    this.#pre.classList.add('error')
  }

  /**
   * draws the text if it changed, and which lines are buttons if that did,
   * keeping the scroll place and focus.
   */
  async drawText(text: string): Promise<void> {
    this.#nextText = text
    await this.#look()
  }

  /** forgets the text to draw, looks under way included. */
  #dropText(): void {
    this.#nextText = undefined
    this.#drawnLook = ++this.#looks
  }

  /** draws the newest text with the tabs open now. */
  async #look(): Promise<void> {
    if (this.#nextText == null) return
    const num = ++this.#looks
    let snap: Snap
    try {
      snap = await this.#querySnap()
    } catch {
      // the text shows regardless, only with no buttons until the next look.
      snap = {wins: [], groups: []}
    }
    // a look that finishes late never undoes a newer one's.
    if (num < this.#drawnLook) return
    this.#drawnLook = num
    const text = this.#nextText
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
