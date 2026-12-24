import {readBackupChange} from '../../core/backup-change.ts'
import type {DiffLine} from '../../core/text-diff.ts'
import {formatTime} from '../../core/time.ts'
import {readUsableName} from '../../worker/file.ts'
import {fire} from '../../worker/fire.ts'
import type {Msg} from '../../worker/msgs.ts'
import {isMsg, sendMsg} from '../../worker/msgs.ts'
import {unstoredBadge} from '../../worker/notify.ts'
import type {Backup, Problem} from '../../worker/store.ts'
import {Store} from '../../worker/store.ts'
import {
  buttonTitles,
  fileButtonIDs,
  formatBackupChange,
  formatBackupsKey,
  formatClearBackupsButton,
  formatFileButtons,
  formatFileStatus,
  formatRestoreButton,
  formatSize,
  statusNodes,
  unstoredMsg
} from '../format.ts'
import {backupDiffLines} from './backup-diff.ts'
import {unlessCancelled} from './cancel.ts'
import {HeldHandle} from './held-handle.ts'
import {linkPicked, openFile, pickerOpts, pickStored} from './picker.ts'

const store: Store = Store.open()
// the page reads the handle only through this, on load and in every render,
// eg after a link or unlink, so it always holds the linked file's.
const held: HeldHandle = new HeldHandle(
  async () => await store.getLocal('handle')
)

const fileView: HTMLButtonElement = byID<HTMLButtonElement>('view')

byID('open').addEventListener(
  'click',
  fire(async () => {
    await unlessCancelled(async () => {
      await openFile(
        async () =>
          await showPicker(
            async win => (await win.showOpenFilePicker(pickerOpts))[0]
          ),
        async () => await held.read(),
        async picked => await store.linkFile(picked),
        async picked => await store.setLocal('handle', picked),
        async msg => {
          // show the file now; the sync can take a while, eg waiting on a
          // confirm, and the page would read the old status until it ends.
          await render()
          await sendMsg(msg)
        }
      )
      await render()
    })
  })
)
byID('create').addEventListener(
  'click',
  fire(async () => {
    await unlessCancelled(async () => {
      await pick(
        await showPicker(
          async win =>
            await win.showSaveFilePicker({
              ...pickerOpts,
              suggestedName: 'linear.tabs'
            })
        )
      )
    })
  })
)
byID<HTMLInputElement>('dont-ask-big-applies').addEventListener(
  'change',
  fire(async (ev: Event) => {
    await store.setLocal(
      'dontAskBigApplies',
      (ev.currentTarget as HTMLInputElement).checked
    )
  })
)
/** the backups table as last built, so a sync that changes none skips it. */
let backupsKey: string | undefined
fileView.addEventListener(
  'click',
  fire(async () => {
    setViewOpen(!isViewOpen())
    // read fresh on each open, since the file may have changed since the last
    // sync.
    await readFileText()
  })
)
byID<HTMLInputElement>('disable-backups').addEventListener(
  'change',
  fire(async (ev: Event) => {
    // stops new backups only; the saved ones stay listed and restorable.
    await store.setLocal(
      'disableBackups',
      (ev.currentTarget as HTMLInputElement).checked
    )
    await render()
  })
)
byID('unlink').addEventListener(
  'click',
  fire(async () => {
    await sendMsg({type: 'Unlink'})
    await render()
  })
)
for (const type of ['Read', 'Write'] as const)
  byID(type.toLowerCase()).addEventListener(
    'click',
    fire(async () => await sendMsg({type}))
  )
byID<HTMLInputElement>('manual-sync-only').addEventListener(
  'change',
  fire(async (ev: Event) => {
    const box = ev.currentTarget as HTMLInputElement
    if (box.checked) await store.setLocal('manualSyncOnly', true)
    else {
      // stays checked until the worker turns it off, which may ask first.
      box.checked = true
      await sendMsg({type: 'EndManualSync'})
    }
    await render()
  })
)
// asks in the prompt window, like the other prompts.
byID('clear-backups').addEventListener(
  'click',
  fire(async () => await sendMsg({type: 'ClearBackups'}))
)
byID('extension-details').addEventListener(
  'click',
  fire(async () => {
    // a popup, which syncing ignores: a new tab would go in the file.
    await browser.windows.create({
      url: `chrome://extensions/?id=${browser.runtime.id}`,
      type: 'popup'
    })
  })
)
byID('show-question').addEventListener(
  'click',
  fire(async () => {
    await sendMsg({type: 'ShowQuestion'})
    // even if no worker answered, a question no longer waiting unblocks the page.
    await renderWaiting()
  })
)
// a plain listener: an async one returns a promise, which Chromium takes as a
// reply, so another page could answer a sendMsg() before the worker.
browser.runtime.onMessage.addListener((msg: unknown) => {
  if (!isMsg(msg) || msg.type !== 'Status') return
  void renderWaiting()
  fire(render)()
})
try {
  await Promise.all([renderWaiting(), render()])
} finally {
  // shown once rendered, so the page first paints at its final layout.
  document.body.removeAttribute('data-loading')
  // a hidden button can't take the focus as the dialog opens.
  if (byID<HTMLDialogElement>('waiting').open) byID('show-question').focus()
}

/** View File's text, under the whole list of file buttons. */
function isViewOpen(): boolean {
  return fileView.getAttribute('aria-expanded') === 'true'
}

/**
 * opens or closes View File's text; closing clears it, so reopening never shows
 * stale text.
 */
function setViewOpen(open: boolean): void {
  fileView.setAttribute('aria-expanded', String(open))
  const pre = byID('file-text')
  pre.hidden = !open
  if (!open) pre.textContent = ''
}

/**
 * shows the file's text while View File is open, eg after each sync's
 * render, so it stays current. the text box keeps its scroll position.
 */
async function readFileText(): Promise<void> {
  if (!isViewOpen()) return
  const handle = await held.read()
  if (!handle) return
  let text: string
  try {
    text = await (await handle.getFile()).text()
  } catch (err) {
    // eg the file moved or was deleted: say so in the box, not abort render().
    text = `Can't read the file: ${err instanceof Error ? err.message : String(err)}`
  }
  const pre = byID('file-text')
  // closed while reading, which cleared it.
  if (!isViewOpen() || pre.textContent === text) return
  const {scrollTop, scrollLeft} = pre
  const pageScroll = window.scrollY
  pre.textContent = text
  pre.scrollTop = scrollTop
  pre.scrollLeft = scrollLeft
  window.scrollTo({top: pageScroll})
}

/** shows a picker so that Chromium can offer Allow on every visit. */
async function showPicker(
  show: (win: Window) => Promise<FileSystemFileHandle>
): Promise<FileSystemFileHandle> {
  return await pickStored(
    byID<HTMLIFrameElement>('picker'),
    show,
    async picked => await store.setSession('picked', picked),
    async () => await store.getSession('picked')
  )
}

async function pick(handle: FileSystemFileHandle): Promise<void> {
  const msg: Msg = {type: 'Picked'}
  await linkPicked(
    handle,
    async picked => await store.linkFile(picked),
    async () => await sendMsg(msg)
  )
  await render()
}

/**
 * blocks the page with a dialog while a question waits. apart from `render()`,
 * and with nothing awaited after the read, so a slow or failed render never
 * leaves the page blocked.
 */
async function renderWaiting(): Promise<void> {
  const waiting = (await store.getSession('pendingConfirm')) != null
  const dialog = byID<HTMLDialogElement>('waiting')
  if (waiting === dialog.open) return
  if (waiting) dialog.showModal()
  else dialog.close()
}

async function render(): Promise<void> {
  try {
    await renderStored()
  } catch (err) {
    renderErrors([{type: 'Failure', msg: unstoredMsg}])
    throw err
  }
}

async function renderStored(): Promise<void> {
  const [
    handle,
    stat,
    dontAskBigApplies,
    backups,
    pendingConfirm,
    backupsDisabled,
    manualSyncSetting,
    opensFileURLs,
    paused,
    badge
  ] = await Promise.all([
    held.read(),
    store.getLocal('status'),
    store.getLocal('dontAskBigApplies'),
    store.queryBackups(),
    store.getSession('pendingConfirm'),
    store.getLocal('disableBackups'),
    store.getLocal('manualSyncOnly'),
    browser.extension.isAllowedFileSchemeAccess(),
    store.getLocal('paused'),
    browser.action.getBadgeText({})
  ])
  const problems: Problem[] = [
    ...(badge === unstoredBadge
      ? [{type: 'Failure' as const, msg: unstoredMsg}]
      : []),
    ...(stat?.problems ?? [])
  ]
  const manualSync = manualSyncSetting === true
  // without the grant, nothing syncs until Open File… asks again, so the
  // buttons that need the file disable, but the status still names it, since
  // Unlink File stays enabled for it.
  const filename = await readUsableName(handle)
  const fileStatus = formatFileStatus({
    filename: handle?.name,
    lostAccess: handle != null && filename == null,
    problems,
    paused: paused === true,
    confirming: pendingConfirm != null,
    manualSync,
    lastSyncAt: stat?.lastSyncAt
  })
  byID('file').replaceChildren(...statusNodes(fileStatus, document))
  const fileButtons = formatFileButtons(filename, manualSync, handle != null)
  for (const id of fileButtonIDs) {
    const button = byID<HTMLButtonElement>(id)
    const state = fileButtons[id]
    button.disabled = state.disabled
    byID(`${id}-tip`).textContent = state.tip
  }
  if (fileView.disabled) setViewOpen(false)
  byID<HTMLInputElement>('dont-ask-big-applies').checked =
    dontAskBigApplies === true
  byID<HTMLInputElement>('disable-backups').checked = backupsDisabled === true
  byID<HTMLInputElement>('manual-sync-only').checked = manualSync
  renderErrors(problems)
  const mark = byID('file-urls')
  mark.textContent = opensFileURLs ? '✓' : '✗'
  mark.ariaLabel = opensFileURLs ? 'On' : 'Off'

  const disabled = backupsDisabled === true
  byID('backups-about').hidden = disabled
  byID('backups-disabled').hidden = !disabled
  byID('no-backups').hidden = backups.length > 0
  byID('backups-table').hidden = !backups.length
  const clear = byID<HTMLButtonElement>('clear-backups')
  const clearState = formatClearBackupsButton(backups.length)
  clear.disabled = clearState.disabled
  clear.title = clearState.title
  const restoreState = formatRestoreButton(filename, disabled)
  const key = formatBackupsKey(
    backups.map(backup => backup.id),
    restoreState
  )
  if (key !== backupsKey) {
    backupsKey = key
    renderBackups(backups, restoreState)
  }
  // last, so a slow or failed read never leaves the rest stale.
  if (!fileView.disabled) await readFileText()
}

/** the backups table, each row with its View, Diff, and Restore… buttons. */
function renderBackups(
  backups: readonly Backup[],
  restoreState: Readonly<{disabled: boolean; title: string}>
): void {
  const rows = byID<HTMLTableSectionElement>('backups')
  rows.replaceChildren()
  for (const [i, backup] of backups.entries()) {
    const row = rows.insertRow()
    row.className = 'backup'
    const time = row.insertCell()
    time.className = 'compact'
    time.textContent = formatTime(backup.savedAt)
    row.insertCell().textContent = backup.filename
    const size = row.insertCell()
    size.className = 'compact'
    size.textContent = formatSize(new TextEncoder().encode(backup.text).length)
    row.insertCell().append(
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
    const actions = row.insertCell()
    actions.className = 'compact'
    const detailID = `backup-detail-${backup.id}`
    const changes = backupDiffLines(backups, i)
    const view = detailButton('View', buttonTitles.backupView, detailID)
    const diff = detailButton(
      'Diff',
      changes ? buttonTitles.backupDiff : buttonTitles.backupNoDiff,
      detailID
    )
    diff.disabled = !changes
    actions.append(view, diff)
    for (const button of [view, diff])
      button.addEventListener('click', () => {
        const open = button.getAttribute('aria-expanded') !== 'true'
        for (const other of [view, diff])
          other.setAttribute('aria-expanded', 'false')
        view.title = buttonTitles.backupView
        diff.title = changes
          ? buttonTitles.backupDiff
          : buttonTitles.backupNoDiff
        document.getElementById(detailID)?.remove()
        if (!open) return
        button.setAttribute('aria-expanded', 'true')
        if (button === view) view.title = buttonTitles.backupHide
        else diff.title = buttonTitles.backupHideDiff
        row.after(
          detailRow(
            detailID,
            button === view ? backupText(backup.text) : backupDiff(changes!)
          )
        )
      })
    const restore = actions.appendChild(document.createElement('button'))
    restore.textContent = 'Restore…'
    restore.title = restoreState.title
    restore.disabled = restoreState.disabled
    restore.addEventListener(
      'click',
      fire(async () => {
        await sendMsg({type: 'Restore', backupID: backup.id})
        await render()
      })
    )
  }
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

function renderErrors(problems: readonly Problem[]): void {
  byID('no-errors').hidden = problems.length > 0
  const list = byID('errors')
  list.replaceChildren(
    ...problems.map(problem => {
      const item = document.createElement('li')
      item.className = 'error'
      item.textContent = formatProblem(problem)
      return item
    })
  )
}

function formatProblem(problem: Readonly<Problem>): string {
  switch (problem.type) {
    case 'Parse':
      return (
        `Line ${problem.line} (${problem.code}): ${problem.msg}. The line: ` +
        `${problem.text}`
      )
    case 'Failure':
    case 'FileURL':
      return problem.msg
  }
}

function byID<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id)
  if (!el) throw Error(`no #${id} element`)
  return el as T
}
