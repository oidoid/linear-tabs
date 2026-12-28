import {readBackupChange} from '../../core/backup-change.ts'
import type {ListLine} from '../../core/listing.ts'
import {formatTime} from '../../core/time.ts'
import {confirmScope} from '../../worker/confirm-scope.ts'
import {fire} from '../../worker/fire.ts'
import {isMsg, sendMsg} from '../../worker/msgs.ts'
import type {Backup, Confirmation} from '../../worker/store.ts'
import {Store} from '../../worker/store.ts'
import {
  formatBackupChange,
  formatChangesLabel,
  formatConfirm,
  formatConfirmButtonClass,
  formatConfirmIntro,
  formatMark,
  formatNoChanges,
  formatOtherItems,
  statusNodes,
  statusText
} from '../format.ts'
import {activatesButton, chromeFocuser, showLine} from './focus.ts'

const store: Store = Store.open()
/** the question the page shows, kept current with the pending one. */
let shown: Readonly<Confirmation> | undefined =
  await store.getSession('pendingConfirm')
/** the key of the question last answered, whose buttons stay off. */
let answered: string | undefined
const buttons = [
  ['yes', true],
  ['cancel', false]
] as const

if (!shown) await closeWin()
else {
  try {
    await render(shown)
    for (const [id, ok] of buttons) {
      const el = byID<HTMLButtonElement>(id)
      el.addEventListener(
        'click',
        fire(async () => {
          // one answer per question, however many clicks. the worker ignores
          // one to a question since changed, and the page then shows that.
          const key = confirmScope(shown!)
          answered = key
          enableButtons(false)
          await sendMsg({type: 'ConfirmAnswer', key, ok})
          // the worker is done, or stopped first, so if the question still
          // waits, it takes another click.
          if (answered === key) answered = undefined
          await update()
        })
      )
    }
    // disabled in the page until now, so an early click isn't lost.
    enableButtons(true)
    // the worker reports after each ask and answer, and each read that
    // changes the question, eg a retitled tab.
    // plain, not async: a listener returning a promise holds the message
    // channel open as if it would answer.
    browser.runtime.onMessage.addListener((msg: unknown) => {
      if (isMsg(msg) && msg.type === 'Status') fire(update)()
    })
  } finally {
    // shown once filled, so the window first paints at its final layout.
    document.body.removeAttribute('data-loading')
  }
}

/**
 * shows the question pending now in place, without a reload, so a click never
 * lands mid-load, or closes the window when none is, eg once answered. a
 * question that changed what it covers enables the buttons again, so its own
 * answer is a fresh click.
 */
async function update(): Promise<void> {
  const pending = await store.getSession('pendingConfirm')
  if (!pending) return await closeWin()
  if (JSON.stringify(pending) !== JSON.stringify(shown)) {
    await render(pending)
    shown = pending
  }
  enableButtons(confirmScope(pending) !== answered)
}

function enableButtons(enabled: boolean): void {
  for (const [id] of buttons) byID<HTMLButtonElement>(id).disabled = !enabled
}

/**
 * fills the page with a question. a line focused keeps its place, as when only
 * titles changed.
 */
async function render(confirmation: Readonly<Confirmation>): Promise<void> {
  const clearing = confirmation.origin.type === 'ClearBackups'
  // read first, so the page changes at once.
  const lines = clearing
    ? (await store.queryBackups()).map(renderBackup)
    : confirmation.lines.length
      ? confirmation.lines.map(renderLine)
      : [noChanges(confirmation)]
  const {question, button} = formatConfirm(confirmation)
  document.title = `Linear Tabs: ${statusText(question)}`
  byID('question').replaceChildren(...statusNodes(question, document))
  byID('intro').replaceChildren(
    ...statusNodes(formatConfirmIntro(confirmation), document)
  )
  const changes = byID('changes')
  changes.querySelector('h2')!.textContent = clearing
    ? 'Backups'
    : formatChangesLabel(confirmation.closing, confirmation.opening)
  const list = changes.querySelector('.list')!
  const focused = [...list.children].indexOf(document.activeElement!)
  list.replaceChildren(...lines)
  if (focused >= 0) (list.children[focused] as HTMLElement | undefined)?.focus()
  const others = confirmation.firstApply
    ? formatOtherItems(confirmation.firstApply)
    : []
  byID('other').hidden = !others.length
  byID('other')
    .querySelector('ul')!
    .replaceChildren(
      ...others.map(text => {
        const item = document.createElement('li')
        item.textContent = text
        return item
      })
    )
  const yes = byID<HTMLButtonElement>('yes')
  yes.textContent = button
  yes.className = formatConfirmButtonClass(confirmation)
}

/**
 * a line diff style, as listText() has it, so a copy gives the same text:
 * spans only style it. a closing or moving tab, or a closing window, is a
 * button that shows it, kept a div so its text still selects and copies with the
 * rest, as a <button>'s doesn't.
 */
function renderLine(line: Readonly<ListLine>): HTMLElement {
  const clickable = 'winID' in line
  const el = document.createElement('div')
  const change = {
    '-': 'close',
    '+': 'open',
    '→': 'move',
    '↔': 'move',
    '←': 'move',
    ' ': 'context'
  }[line.mark]
  el.className = `line ${line.kind.toLowerCase()} ${change}`
  const mark = el.appendChild(document.createElement('span'))
  mark.className = 'mark'
  mark.textContent = line.mark
  const label = formatMark(line)
  if (label != null) {
    mark.role = 'img'
    mark.ariaLabel = label
  }
  el.append(` ${line.indent}`)
  if (line.kind === 'Tab') {
    const space = line.text.indexOf(' ')
    const url = document.createElement('span')
    url.className = 'url'
    url.textContent = space < 0 ? line.text : line.text.slice(0, space)
    el.append(url)
    if (space >= 0) el.append(line.text.slice(space))
  } else el.append(line.text)
  if (clickable) {
    el.role = 'button'
    el.tabIndex = 0
    el.title = line.kind === 'Window' ? 'Show this window.' : 'Show this tab.'
    const show = fire(async () => {
      byID('note').textContent = (await showLine(line, chromeFocuser)) ?? ''
    })
    el.addEventListener('click', show)
    el.addEventListener('keydown', ev => {
      if (!activatesButton(ev.key)) return
      ev.preventDefault()
      show()
    })
  }
  return el
}

/** a backup Clear Backups… would delete: its time, file, and Diff summary. */
function renderBackup(
  backup: Readonly<Backup>,
  i: number,
  backups: readonly Backup[]
): HTMLElement {
  const el = document.createElement('div')
  el.className = 'line tab close'
  const mark = el.appendChild(document.createElement('span'))
  mark.className = 'mark'
  mark.textContent = '-'
  el.append(` ${formatTime(backup.savedAt)}  ${backup.filename}  `)
  el.append(
    ...formatBackupChange(
      readBackupChange(backups[i + 1]?.text, backup.text)
    ).map(part => {
      if (!part.sign) return part.text
      const span = document.createElement('span')
      span.textContent = part.text
      span.className = part.sign.toLowerCase()
      return span
    })
  )
  return el
}

function byID<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id)
  if (!el) throw Error(`no #${id} element`)
  return el as T
}

// window.close() is ignored in an extension's popup window, at least headless.
async function closeWin(): Promise<void> {
  const win = await browser.windows.getCurrent()
  if (win.id != null) await browser.windows.remove(win.id)
}

/** the list when nothing opens or closes, or a Restore can't tell. */
function noChanges(confirmation: Readonly<Confirmation>): HTMLElement {
  const el = document.createElement('div')
  el.className = 'line gap context'
  el.append(
    ...statusNodes(
      formatNoChanges(confirmation.origin, confirmation.firstApply),
      document
    )
  )
  return el
}
