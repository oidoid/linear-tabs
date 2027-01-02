import {readBackupChange} from '../../core/backup-change.ts'
import type {DiffLine} from '../../core/text-diff.ts'
import {formatTime} from '../../core/time.ts'
import {fire} from '../../worker/fire.ts'
import type {Backup, NewBackups} from '../../worker/store.ts'
import {buttonTitles, formatBackupChange, formatSize} from '../format.ts'
import {backupDiffLines} from './backup-diff.ts'

/** the file at one time: a backup, or as it is now. */
export type Version = Pick<Backup, 'filename' | 'text'>

type Titles = {
  readonly view: string
  readonly hide: string
  readonly diff: string
}

const backupTitles: Titles = {
  view: buttonTitles.backupView,
  hide: buttonTitles.backupHide,
  diff: buttonTitles.backupDiff
}
const currentTitles: Titles = {
  view: buttonTitles.currentView,
  hide: buttonTitles.currentHide,
  diff: buttonTitles.currentDiff
}

/**
 * a backup's row on the page, or the file's: its own elements, kept in memory
 * only until the page closes, and never stored.
 */
type DrawnRow = {
  version: Readonly<Version>
  /** the next backup down, which Diff compares with; none for the oldest. */
  older: Readonly<Version> | undefined
  titles: Titles
  detailID: string
  el: HTMLTableRowElement
  name: HTMLTableCellElement
  size: HTMLTableCellElement
  change: HTMLTableCellElement
  view: HTMLButtonElement
  diff: HTMLButtonElement
  /** none for the file, already as it is. */
  restore: HTMLButtonElement | undefined
  /** the row under this one, while its View or Diff is open. */
  detail: {type: 'View' | 'Diff'; el: HTMLTableRowElement} | undefined
}

/** a read of the store, for `draw()`. */
export type BackupsRead = NewBackups & {
  /** counts reads, so one that finishes late never undoes a newer one's. */
  num: number
}

/**
 * the backups table's rows, each with its View, Diff, and Restore… buttons. a
 * backup never changes, so each is read and drawn once, for as long as the page
 * is open, and an open View or Diff outlasts the writes that add others. above
 * them, a Current row compares the file as it is now with the newest.
 */
export class BackupRows {
  readonly #body: HTMLTableSectionElement
  readonly #query: (known: ReadonlySet<number>) => Promise<NewBackups>
  readonly #restore: (backupID: number) => Promise<void>
  /** by backup ID; undefined for one Chromium lost, so it isn't reread. */
  #rowsByID: Map<number, DrawnRow | undefined> = new Map()
  /** apart from the backups, so nothing counts it as one. */
  #current: DrawnRow | undefined
  #reads: number = 0
  /** the last drawn read's number. */
  #drawn: number = 0

  constructor(
    body: HTMLTableSectionElement,
    query: (known: ReadonlySet<number>) => Promise<NewBackups>,
    restore: (backupID: number) => Promise<void>
  ) {
    this.#body = body
    this.#query = query
    this.#restore = restore
  }

  /** how many backups are listed, without any Chromium lost. */
  get count(): number {
    return [...this.#rowsByID.values()].filter(row => row).length
  }

  /** reads which backups there are, and the text of only those not drawn. */
  async read(): Promise<BackupsRead> {
    const num = ++this.#reads
    return {num, ...(await this.#query(new Set(this.#rowsByID.keys())))}
  }

  /** adds and removes only the rows that differ from what was read. */
  draw(
    read: Readonly<BackupsRead>,
    restoreState: {readonly disabled: boolean; readonly title: string}
  ): void {
    if (read.num < this.#drawn) return
    this.#drawn = read.num
    const addedByID = new Map(read.added.map(backup => [backup.id, backup]))
    const prev = this.#rowsByID
    this.#rowsByID = new Map()
    let older: DrawnRow | undefined
    for (const id of read.ids.toReversed()) {
      const added = addedByID.get(id)
      const row = prev.get(id) ?? (added && this.#newBackupRow(added))
      this.#rowsByID.set(id, row)
      if (!row) continue
      if (!row.el.isConnected)
        this.#body.insertBefore(row.el, older?.el ?? null)
      if (row.older !== older?.version) compare(row, older?.version)
      if (row.restore) {
        row.restore.disabled = restoreState.disabled
        row.restore.title = restoreState.title
      }
      older = row
    }
    for (const [id, row] of prev) {
      if (this.#rowsByID.has(id)) continue
      row?.detail?.el.remove()
      row?.el.remove()
    }
  }

  /**
   * draws the file as it is now above the backups, or no row without a file or
   * a backup. after `draw()`, whose newest backup it compares with.
   * @arg file 'Unreadable' hides the row, eg while the file is missing, so an
   *   open View or Diff comes back with it.
   */
  drawCurrent(file: Readonly<Version> | 'Unreadable' | undefined): void {
    const newest = [...this.#rowsByID.values()].findLast(row => row)?.version
    if (!file || !newest) {
      this.#current?.detail?.el.remove()
      this.#current?.el.remove()
      this.#current = undefined
      return
    }
    if (this.#current) {
      this.#current.el.hidden = file === 'Unreadable'
      if (this.#current.detail)
        this.#current.detail.el.hidden = file === 'Unreadable'
    }
    if (file === 'Unreadable') return
    if (!this.#current) {
      this.#current = newRow('current', 'Current', file, currentTitles)
      this.#body.prepend(this.#current.el)
    }
    const row = this.#current
    if (
      row.older === newest &&
      row.version.text === file.text &&
      row.version.filename === file.filename
    )
      return
    row.version = file
    compare(row, newest)
    if (row.detail?.type === 'View') show(row, 'View')
  }

  #newBackupRow(backup: Readonly<Backup>): DrawnRow {
    const row = newRow(
      `${backup.id}`,
      formatTime(backup.savedAt),
      backup,
      backupTitles
    )
    row.el.className = 'backup'
    row.restore = document.createElement('button')
    row.restore.textContent = 'Restore…'
    row.restore.addEventListener(
      'click',
      fire(async () => await this.#restore(backup.id))
    )
    row.diff.after(row.restore)
    return row
  }
}

/** a row with nothing to compare with, until `compare()`. */
function newRow(
  key: string,
  time: string,
  version: Readonly<Version>,
  titles: Titles
): DrawnRow {
  const el = document.createElement('tr')
  const timeCell = el.insertCell()
  timeCell.className = 'compact'
  timeCell.textContent = time
  const name = el.insertCell()
  const size = el.insertCell()
  size.className = 'compact'
  const change = el.insertCell()
  const actions = el.insertCell()
  actions.className = 'compact'
  const detailID = `backup-detail-${key}`
  const row: DrawnRow = {
    version,
    older: undefined,
    titles,
    detailID,
    el,
    name,
    size,
    change,
    view: detailButton('View', titles.view, detailID),
    diff: detailButton('Diff', buttonTitles.backupNoDiff, detailID),
    restore: undefined,
    detail: undefined
  }
  compare(row, undefined)
  actions.append(row.view, row.diff)
  for (const [type, button] of [
    ['View', row.view],
    ['Diff', row.diff]
  ] as const)
    button.addEventListener('click', () =>
      show(row, row.detail?.type === type ? undefined : type)
    )
  return row
}

/**
 * fills in a row's version and the one it compares with. an open Diff follows
 * them, or closes with nothing left to compare with, as the page would show if
 * reloaded.
 */
function compare(row: DrawnRow, older: Readonly<Version> | undefined): void {
  const {filename, text} = row.version
  row.older = older
  row.name.textContent = filename
  row.size.textContent = formatSize(new TextEncoder().encode(text).length)
  row.change.replaceChildren(
    ...formatBackupChange(readBackupChange(older?.text, text)).map(part => {
      if (!part.sign) return part.text
      const span = document.createElement('span')
      span.textContent = part.text
      span.className = part.sign.toLowerCase()
      return span
    })
  )
  row.diff.disabled = !older
  if (row.detail?.type === 'Diff') show(row, older && 'Diff')
  else row.diff.title = diffTitle(row)
}

/**
 * opens a row's View or Diff in place of any open, updates it if it's the one
 * open, or only closes it.
 */
function show(row: DrawnRow, type: 'View' | 'Diff' | undefined): void {
  const content =
    type === 'Diff' && row.older
      ? backupDiff(backupDiffLines(row.older.text, row.version.text))
      : backupText(row.version.text)
  if (row.detail && row.detail.type === type) {
    updateContent(row.detail.el.cells[0]!, content)
    return
  }
  row.detail?.el.remove()
  row.detail = undefined
  row.view.setAttribute('aria-expanded', String(type === 'View'))
  row.diff.setAttribute('aria-expanded', String(type === 'Diff'))
  row.view.title = type === 'View' ? row.titles.hide : row.titles.view
  row.diff.title =
    type === 'Diff' ? buttonTitles.backupHideDiff : diffTitle(row)
  if (!type) return
  const el = detailRow(row.detailID, content)
  row.el.after(el)
  row.detail = {type, el}
}

/** keeps the box, and so its scroll and any height it was dragged to. */
function updateContent(cell: HTMLTableCellElement, next: HTMLElement): void {
  const box = cell.firstElementChild as HTMLElement
  if (box.isEqualNode(next)) return
  // eg, "No changes." in place of a list.
  if (box.tagName !== next.tagName) {
    box.replaceWith(next)
    return
  }
  // not the page's: Chromium keeps what's in the window still by itself.
  const {scrollTop, scrollLeft} = box
  box.replaceChildren(...next.childNodes)
  box.scrollTop = scrollTop
  box.scrollLeft = scrollLeft
}

function diffTitle(row: Readonly<DrawnRow>): string {
  return row.older ? row.titles.diff : buttonTitles.backupNoDiff
}

/** a button that shows or hides its backup's detail row. */
function detailButton(
  label: string,
  title: string,
  detailID: string
): HTMLButtonElement {
  const button = document.createElement('button')
  button.textContent = label
  button.title = title
  button.className = 'backup-toggle'
  button.setAttribute('aria-controls', detailID)
  button.setAttribute('aria-expanded', 'false')
  return button
}

/**
 * a row under a backup's, as wide as the table, since text is too wide for a
 * cell.
 */
function detailRow(id: string, content: HTMLElement): HTMLTableRowElement {
  const row = document.createElement('tr')
  row.id = id
  row.className = 'backup-detail'
  const cell = row.insertCell()
  cell.colSpan = 5
  cell.append(content)
  return row
}

function backupText(text: string): HTMLElement {
  const pre = document.createElement('pre')
  pre.textContent = text
  return pre
}

/** the confirm's diff style: - lines red, + green, unchanged ones muted. */
function backupDiff(lines: readonly DiffLine[]): HTMLElement {
  if (!lines.length) {
    const same = document.createElement('p')
    same.textContent = 'No changes.'
    return same
  }
  const list = document.createElement('div')
  list.className = 'list'
  list.append(
    ...lines.map(line => {
      const el = document.createElement('div')
      const change = {'-': 'close', '+': 'open', ' ': 'context'}[line.mark]
      el.className = `line ${line.kind.toLowerCase()} ${change}`
      const mark = el.appendChild(document.createElement('span'))
      mark.className = 'mark'
      mark.textContent = line.mark
      el.append(` ${line.text}`)
      return el
    })
  )
  return list
}
