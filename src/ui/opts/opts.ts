import {ChromeStrip} from '../../worker/browser-state.ts'
import {decode, hasAccess, readUsableName} from '../../worker/file.ts'
import {fire} from '../../worker/fire.ts'
import type {Msg} from '../../worker/msgs.ts'
import {isMsg, sendMsg} from '../../worker/msgs.ts'
import {unstoredBadge} from '../../worker/notify.ts'
import type {Problem} from '../../worker/store.ts'
import {Store} from '../../worker/store.ts'
import {
  fileButtonIDs,
  fileURLsTips,
  formatClearBackupsButton,
  formatFileButtons,
  formatFileStatus,
  formatManualSyncBox,
  formatRestoreButton,
  statusNodes,
  unstoredMsg
} from '../format.ts'
import {BackupRows} from './backup-rows.ts'
import {unlessCancelled} from './cancel.ts'
import {FileView} from './file-view.ts'
import {FileWatch} from './file-watch.ts'
import {HeldHandle} from './held-handle.ts'
import {linkPicked, openFile, pickerOpts, pickStored} from './picker.ts'

const store: Store = Store.open()
// the page reads the handle only through this, on load and in every render,
// eg after a link or unlink, so it always holds the linked file's.
const held: HeldHandle = new HeldHandle(
  async () => await store.getLocal('handle')
)
const backupRows: BackupRows = new BackupRows(
  byID<HTMLTableSectionElement>('backups'),
  async known => await store.queryNewBackups(known),
  async backupID => {
    await sendMsg({type: 'Restore', backupID})
    await render()
  }
)

const strip: Readonly<ChromeStrip> = new ChromeStrip()
const viewButton: HTMLButtonElement = byID<HTMLButtonElement>('view')
const fileView: FileView = new FileView(
  byID('file-text'),
  byID('note'),
  viewButton,
  async () => await strip.querySnap()
)
fileView.init()
const fileWatch: FileWatch = new FileWatch(
  showsFileText,
  renderFileText,
  // all of it, since a render while the file was missing says access is lost
  // and disables its buttons.
  render
)
/** counts reads of the file's text. */
let fileReads: number = 0
/** the last drawn read's number. */
let drawnFileRead: number = 0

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
viewButton.addEventListener(
  'click',
  fire(async () => {
    setViewOpen(!isViewOpen())
    // read fresh on each open, since the file may have changed since the last
    // sync.
    if (isViewOpen()) await renderFileText()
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
// before any await, so it's there at the first paint.
const versionSuffix: string = ` v${browser.runtime.getManifest()['version']}`
document.title += versionSuffix
document.querySelector('h1')!.append(versionSuffix)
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
  return viewButton.getAttribute('aria-expanded') === 'true'
}

/**
 * opens or closes View File's text; closing clears it, so reopening never shows
 * stale text.
 */
function setViewOpen(open: boolean): void {
  viewButton.setAttribute('aria-expanded', String(open))
  for (const id of ['file-text', 'note']) byID(id).hidden = !open
  if (open) fileView.open()
  else fileView.close()
}

/** whether anything would show the file's text, if it can be read. */
function showsFileText(): boolean {
  return isViewOpen() || backupRows.count > 0
}

/**
 * draws what shows the file's text, an open View File and the Current row, from
 * one read, or none if neither would. each sync's render does it again, and so
 * does each save while either would show it, so they stay current.
 */
async function renderFileText(): Promise<void> {
  const num = ++fileReads
  const handle = showsFileText() ? await held.read() : undefined
  // without it, only picking the file again helps, which renders.
  const allowed = handle != null && (await hasAccess(handle))
  let text: string | undefined
  let viewText = ''
  let unread = false
  let file: File | undefined
  if (handle)
    try {
      if (!allowed) throw Error('Linear Tabs lost access to it.')
      const bin = await (file = await handle.getFile()).arrayBuffer()
      text = decode(bin)
      viewText = text ?? new TextDecoder().decode(bin)
    } catch (err) {
      // eg the file moved or was deleted: say so in the box, not abort render().
      unread = true
      viewText = `Can't read the file: ${err instanceof Error ? err.message : String(err)}`
    }
  // a read that finishes late never undoes a newer one's.
  if (num < drawnFileRead) return
  drawnFileRead = num
  fileWatch.watch(
    allowed ? handle : undefined,
    file,
    unread ? 'Failed' : 'Read'
  )
  backupRows.drawCurrent(
    handle && (text == null ? 'Unreadable' : {filename: handle.name, text})
  )
  // closed while reading, which cleared it.
  if (!handle || !isViewOpen()) return
  if (unread) fileView.drawError(viewText)
  else await fileView.drawText(viewText)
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
    backupRows.read(),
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
  // not for a file that's only missing, since nothing may render once it's back.
  const needsAccess = handle != null && !(await hasAccess(handle))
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
  // an open View File stays open while the file is missing, eg between an
  // editor's delete and write, and shows the file again once it's back.
  const viewName =
    filename ??
    (handle && isViewOpen() && (await hasAccess(handle))
      ? handle.name
      : undefined)
  const fileButtons = {
    ...formatFileButtons(filename, manualSync, handle != null),
    view: formatFileButtons(viewName, manualSync, handle != null).view
  }
  for (const id of fileButtonIDs) {
    const button = byID<HTMLButtonElement>(id)
    const state = fileButtons[id]
    button.disabled = state.disabled
    byID(`${id}-tip`).textContent = state.tip
  }
  if (viewButton.disabled) setViewOpen(false)
  byID<HTMLInputElement>('dont-ask-big-applies').checked =
    dontAskBigApplies === true
  byID<HTMLInputElement>('disable-backups').checked = backupsDisabled === true
  const manualSyncBox = byID<HTMLInputElement>('manual-sync-only')
  const manualSyncState = formatManualSyncBox(manualSync, needsAccess)
  manualSyncBox.checked = manualSync
  manualSyncBox.disabled = manualSyncState.disabled
  byID('manual-sync-only-detail').textContent = manualSyncState.tip
  renderErrors(problems)
  const mark = byID('file-urls')
  mark.textContent = opensFileURLs ? '✓' : '✗'
  const fileURLs = opensFileURLs ? 'On' : 'Off'
  mark.ariaLabel = fileURLs
  byID('file-urls-tip').textContent = fileURLsTips[fileURLs]
  for (const id of ['file-urls', 'file-urls-tip'])
    byID(id).classList.toggle('warning', !opensFileURLs)

  const disabled = backupsDisabled === true
  byID('backups-about').hidden = disabled
  byID('backups-disabled').hidden = !disabled
  backupRows.draw(backups, formatRestoreButton(filename, disabled))
  byID('no-backups').hidden = backupRows.count > 0
  byID('backups-table').hidden = !backupRows.count
  const clear = byID<HTMLButtonElement>('clear-backups')
  const clearState = formatClearBackupsButton(backupRows.count)
  clear.disabled = clearState.disabled
  clear.title = clearState.title
  // last, so a slow or failed read never leaves the rest stale.
  await renderFileText()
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
