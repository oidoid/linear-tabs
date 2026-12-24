/** @jest-environment jsdom */
// the options page's wiring, run in jsdom; what needs Chromium, eg pickers and
// syncs, is in the e2e tests.
import {afterEach, expect, test} from 'bun:test'
import {DOMPage, FakeHandle, PageStore} from '../../test/dom-page.ts'
import {tabs} from '../../test/examples.ts'
import type {Status} from '../../worker/store.ts'
import {unstoredMsg} from '../format.ts'

let page: DOMPage | undefined
afterEach(() => {
  expect(page?.errors ?? []).toEqual([])
  page?.[Symbol.dispose]()
  page = undefined
})

/** loads the options page over these stored values. */
async function open(
  ...init: ConstructorParameters<typeof PageStore>
): Promise<DOMPage> {
  page = await DOMPage.open('opts', new PageStore(...init))
  return page
}

/** the page reloaded over the same store, as a revisit or a reload has. */
async function reload(): Promise<DOMPage> {
  const store = page!.store
  page![Symbol.dispose]()
  page = await DOMPage.open('opts', store)
  return page
}

/** a linked file named linear.tabs. */
function linked(text: string = 'https://a.test/ A\n'): FakeHandle {
  return new FakeHandle('linear.tabs', text)
}

/** a sync's status, as the worker stores it and sends it. */
function synced(fields: Partial<Status> = {}): Status {
  return {
    filename: 'linear.tabs',
    lastSyncAt: Date.UTC(2026, 11, 21, 17, 5),
    problems: [],
    ...fields
  }
}

/** each backup row's buttons, eg `View (open) Diff (disabled) Restore…`. */
function backupRows(page: DOMPage): (string | [number, string])[] {
  return [...page.byID('backups').querySelectorAll('tr')].map(row =>
    row.classList.contains('backup-detail')
      ? [row.cells[0]!.colSpan, row.cells[0]!.textContent]
      : [...row.querySelectorAll('button')]
          .map(
            button =>
              button.textContent +
              (button.disabled ? ' (disabled)' : '') +
              (button.getAttribute('aria-expanded') === 'true' ? ' (open)' : '')
          )
          .join(' ')
  )
}

/** a backup row's button, by row and label. */
function backupButton(
  page: DOMPage,
  row: number,
  label: string
): HTMLButtonElement {
  const button = [
    ...page.byID('backups').querySelectorAll('tr.backup')[row]!.children
  ]
    .flatMap(cell => [...cell.querySelectorAll('button')])
    .find(button => button.textContent === label)
  if (!button) throw Error(`no ${label} in row ${row}`)
  return button
}

test(
  'options: shows once rendered, so it first paints at its final ' + 'layout',
  async () => {
    const page = await open()
    expect(page.byID('file').textContent).toBe(
      'No file picked. Open or create a .tabs file to sync.'
    )
    expect(document.body.hasAttribute('data-loading')).toBe(false)
  }
)

test('options: one button opens the setting for file: tabs, errors or not', async () => {
  for (const problems of [
    [],
    [
      {type: 'FileURL', msg: 'No file:///x.'},
      {type: 'FileURL', msg: 'No file:///y.'}
    ]
  ] as const) {
    const page = await open({
      handle: linked().api,
      status: synced({problems: [...problems]})
    })
    const buttons = [...document.querySelectorAll('button')].filter(
      button => button.textContent.trim() === 'Open Extension Details'
    )
    expect(buttons).toHaveLength(1)
    await page.click(buttons[0]!)
    expect(page.shown).toStrictEqual([
      'popup chrome://extensions/?id=linear-tabs'
    ])
  }
})

test('options: a mark says whether file: tabs can open', async () => {
  const page = await open({handle: linked().api, status: synced()})
  const mark = page.byID('file-urls')
  expect([mark.textContent, mark.ariaLabel]).toStrictEqual(['✗', 'Off'])
  page.allowsFileURLs = true
  await page.receive({type: 'Status', status: synced()})
  expect([mark.textContent, mark.ariaLabel]).toStrictEqual(['✓', 'On'])
})

test("options: an error that couldn't be stored shows until the badge clears", async () => {
  const page = await open({handle: linked().api, status: synced()})
  page.badge = '!'
  await page.receive({type: 'Status', status: synced()})
  expect(page.text('file')).toMatch(/, with the errors below\.$/)
  expect(page.text('errors')).toBe(unstoredMsg)
  page.badge = ''
  await page.receive({type: 'Status', status: synced()})
  expect(page.text('errors')).toBe('')
  expect(page.byID('no-errors').hidden).toBe(false)
})

test("options: an error shows if the page can't read what's stored", async () => {
  const page = await open({handle: linked().api, status: synced()})
  page.store.queryBackups = async () => await Promise.reject(Error('failed'))
  await page.receive({type: 'Status', status: synced()})
  expect(page.errors.splice(0)).toStrictEqual([Error('failed')])
  expect(page.text('errors')).toBe(unstoredMsg)
})

test('options: the status line follows each status the worker sends', async () => {
  const handle = linked()
  const page = await open({handle: handle.api, status: synced()})
  expect(page.text('file')).toMatch(/^linear\.tabs last synced .+\.$/)
  expect(page.byID('no-errors').hidden).toBe(false)

  // paused on a parse error, listed under Errors.
  await page.store.setLocal('paused', true)
  const parse = synced({
    problems: [
      {type: 'Parse', line: 2, code: 'Indent', msg: 'odd indent', text: ' x'}
    ]
  })
  await page.store.setLocal('status', parse)
  await page.receive({type: 'Status', status: parse})
  expect(page.text('file')).toMatch(
    /^linear\.tabs paused: fix the errors below\. Last synced .+\.$/
  )
  expect(page.byID('no-errors').hidden).toBe(true)
  expect(page.text('errors')).toBe('Line 2 (Indent): odd indent. The line: x')

  await page.store.setLocal('paused', undefined)
  // a failure keeps syncing, with the error listed.
  const failed = synced({problems: [{type: 'Failure', msg: 'Disk full.'}]})
  await page.store.setLocal('status', failed)
  await page.receive({type: 'Status', status: failed})
  expect(page.text('file')).toMatch(
    /^linear\.tabs last synced .+, with the errors below\.$/
  )
  expect(page.text('errors')).toBe('Disk full.')

  // waiting on the prompt window.
  await page.store.setLocal('status', synced())
  await page.store.setSession('pendingConfirm', {} as never)
  await page.receive({type: 'Status', status: synced()})
  expect(page.text('file')).toMatch(
    /^linear\.tabs waiting: answer the question in the prompt window\./
  )
  expect(page.byID('no-errors').hidden).toBe(false)
  expect(page.text('errors')).toBe('')

  // access lost: the file is still named, and Unlink File still forgets it.
  await page.store.setSession('pendingConfirm', undefined)
  handle.permission = 'prompt'
  await page.receive({type: 'Status', status: synced()})
  expect(page.text('file')).toMatch(
    /^linear\.tabs lost access: Open File… to pick it again\. Last synced .+\.$/
  )
  expect(page.byID<HTMLButtonElement>('view').disabled).toBe(true)
  expect(page.byID<HTMLButtonElement>('unlink').disabled).toBe(false)
})

test('options: a message that is not a status renders nothing', async () => {
  const page = await open()
  await page.store.setLocal('status', synced())
  await page.receive({type: 'Unlink'})
  expect(page.text('file')).toBe(
    'No file picked. Open or create a .tabs file to sync.'
  )
})

test(
  'options: View File is disabled without a file, and a click leaves ' +
    'it closed',
  async () => {
    const page = await open()
    expect(page.byID<HTMLButtonElement>('view').disabled).toBe(true)
    expect(page.text('view-tip')).toBe('Open or create a file first.')
    await page.click('view')
    expect(page.byID('view').getAttribute('aria-expanded')).toBe('false')
    expect(page.byID('file-text').hidden).toBe(true)
  }
)

test(
  'options: View File shows the file as it is now, and a second click ' +
    'closes and clears it',
  async () => {
    const handle = linked()
    const page = await open({handle: handle.api, status: synced()})
    expect(page.byID<HTMLButtonElement>('view').disabled).toBe(false)
    // read fresh, not from the last sync, even with parse errors.
    handle.text = tabs`
      https://a.test/ A
      later
      `
    await page.click('view')
    expect(page.byID('view').getAttribute('aria-expanded')).toBe('true')
    expect(page.byID('file-text').hidden).toBe(false)
    expect(page.byID('file-text').textContent).toBe(handle.text)

    await page.click('view')
    expect(page.byID('view').getAttribute('aria-expanded')).toBe('false')
    expect(page.byID('file-text').hidden).toBe(true)
    expect(page.byID('file-text').textContent).toBe('')

    handle.text = 'https://b.test/ B\n'
    await page.click('view')
    expect(page.byID('file-text').textContent).toBe(handle.text)
  }
)

test(
  'options: an open View File follows each sync, and says when the ' +
    'file is gone',
  async () => {
    const handle = linked()
    const page = await open({handle: handle.api, status: synced()})
    await page.click('view')
    handle.text = 'https://b.test/ B\n'
    await page.receive({type: 'Status', status: synced()})
    expect(page.byID('file-text').textContent).toBe(handle.text)

    // still linked with access, but the read fails: said in the box.
    const getFile = handle.getFile.bind(handle)
    let reads = 0
    handle.getFile = async () => {
      // the page's usable check reads first; the box's read fails.
      if (reads++ % 2) throw Error('A requested file could not be found.')
      return await getFile()
    }
    await page.receive({type: 'Status', status: synced()})
    expect(page.byID('file-text').textContent).toBe(
      "Can't read the file: A requested file could not be found."
    )
  }
)

test('options: View File closes once the file is unusable', async () => {
  const handle = linked()
  const page = await open({handle: handle.api, status: synced()})
  await page.click('view')
  handle.missing = true
  await page.receive({type: 'Status', status: synced()})
  expect(page.byID<HTMLButtonElement>('view').disabled).toBe(true)
  expect(page.byID('view').getAttribute('aria-expanded')).toBe('false')
  expect(page.byID('file-text').textContent).toBe('')
})

test('options: Unlink File sends Unlink', async () => {
  const page = await open({handle: linked().api, status: synced()})
  await page.click('unlink')
  expect(page.sent).toEqual([{type: 'Unlink'}])
})

test('options: Read File… and Write File… send Read and Write in manual sync', async () => {
  const page = await open({
    handle: linked().api,
    status: synced(),
    manualSyncOnly: true
  })
  expect(page.text('file')).toMatch(
    /^linear\.tabs syncs only when you press Read File… or Write File…\./
  )
  await page.click('read')
  await page.click('write')
  expect(page.sent).toEqual([{type: 'Read'}, {type: 'Write'}])
})

test('options: Read File… and Write File… are disabled outside manual sync', async () => {
  const page = await open({handle: linked().api, status: synced()})
  await page.click('read')
  await page.click('write')
  expect(page.byID<HTMLButtonElement>('read').disabled).toBe(true)
  expect(page.byID<HTMLButtonElement>('write').disabled).toBe(true)
  expect(page.sent).toEqual([])
})

test('options: checking Manual syncs only stores it without asking', async () => {
  const page = await open({handle: linked().api, status: synced()})
  await page.click('manual-sync-only')
  expect(page.store.local.get('manualSyncOnly')).toBe(true)
  expect(page.sent).toEqual([])
  expect(page.byID<HTMLButtonElement>('read').disabled).toBe(false)
})

test(
  'options: unchecking Manual syncs only asks the worker and stays ' +
    'checked until it answers',
  async () => {
    const page = await open({
      handle: linked().api,
      status: synced(),
      manualSyncOnly: true
    })
    await page.click('manual-sync-only')
    expect(page.sent).toEqual([{type: 'EndManualSync'}])
    expect(page.byID<HTMLInputElement>('manual-sync-only').checked).toBe(true)
    expect(page.store.local.get('manualSyncOnly')).toBe(true)
    // the worker turns it off once approved.
    await page.store.setLocal('manualSyncOnly', false)
    await page.receive({type: 'Status', status: synced()})
    expect(page.byID<HTMLInputElement>('manual-sync-only').checked).toBe(false)
  }
)

test("options: Don't ask before big edits is stored and shown on reload", async () => {
  let page = await open()
  await page.click('dont-ask-big-applies')
  expect(page.store.local.get('dontAskBigApplies')).toBe(true)
  page = await reload()
  expect(page.byID<HTMLInputElement>('dont-ask-big-applies').checked).toBe(true)
  await page.click('dont-ask-big-applies')
  expect(page.store.local.get('dontAskBigApplies')).toBe(false)
})

test(
  'options: Disable backups keeps the saved ones listed and survives ' +
    'a reload',
  async () => {
    const backups = ['https://a.test/ A\n', 'https://b.test/ B\n']
    let page = await open({handle: linked().api, status: synced()}, {}, backups)
    const state = (): object => ({
      checked: page.byID<HTMLInputElement>('disable-backups').checked,
      listed: page.byID('backups-table').hidden
        ? 0
        : page.byID<HTMLTableSectionElement>('backups').rows.length,
      about: !page.byID('backups-about').hidden,
      off: !page.byID('backups-disabled').hidden,
      // Restore… says whether it backs up first.
      backsUp: backupButton(page, 0, 'Restore…').title.includes(
        'after backing up'
      )
    })
    expect(state()).toEqual({
      checked: false,
      listed: 2,
      about: true,
      off: false,
      backsUp: true
    })
    await page.click('disable-backups')
    const off = {
      checked: true,
      listed: 2,
      about: false,
      off: true,
      backsUp: false
    }
    expect(state()).toEqual(off)
    expect(page.store.local.get('disableBackups')).toBe(true)
    page = await reload()
    expect(state()).toEqual(off)
    await page.click('disable-backups')
    expect(page.store.local.get('disableBackups')).toBe(false)
    expect((state() as {about: boolean}).about).toBe(true)
  }
)

test(
  'options: Clear Backups… is disabled with none, and sends ' +
    'ClearBackups with some',
  async () => {
    const page = await open()
    const clear = page.byID<HTMLButtonElement>('clear-backups')
    expect({disabled: clear.disabled, title: clear.title}).toEqual({
      disabled: true,
      title: 'No backups to clear.'
    })
    expect(page.byID('no-backups').hidden).toBe(false)
    expect(page.byID('backups-table').hidden).toBe(true)

    await page.store.addBackup('linear.tabs', 'https://a.test/ A\n')
    await page.receive({type: 'Status', status: synced()})
    expect(clear.disabled).toBe(false)
    expect(clear.title).toBe('Delete every saved backup.')
    expect(page.byID('no-backups').hidden).toBe(true)
    await page.click(clear)
    expect(page.sent).toEqual([{type: 'ClearBackups'}])

    // the worker deleted them once approved.
    await page.store.clearBackups()
    await page.receive({type: 'Status', status: synced()})
    expect(clear.disabled).toBe(true)
    expect(page.byID('no-backups').hidden).toBe(false)
    expect(page.byID('backups-table').hidden).toBe(true)
  }
)

test(
  'options: a backup View and Diff expand under its row, one at a ' + 'time',
  async () => {
    const page = await open({handle: linked().api, status: synced()}, {}, [
      'https://a.test/ A\n',
      tabs`
        https://a.test/ A
        https://b.test/ B
        `
    ])
    // newest first; only the oldest has no backup before it to compare with.
    expect(backupRows(page)).toEqual([
      'View Diff Restore…',
      'View Diff (disabled) Restore…'
    ])
    await page.click(backupButton(page, 0, 'Diff'))
    expect(backupButton(page, 0, 'Diff').title).toBe('Hide the differences.')
    const lines = [...page.byID('backups').querySelectorAll('.line')].map(
      el => `${el.className} | ${el.textContent}`
    )
    expect(lines).toContain('line line open | + https://b.test/ B')
    for (const line of lines)
      expect(line).toMatch(
        /^line (line|gap) (open \| \+|close \| -|context \| {2})/
      )

    // View replaces the Diff under the same row; another row's View opens
    // beside it.
    await page.click(backupButton(page, 0, 'View'))
    await page.click(backupButton(page, 1, 'View'))
    expect(backupRows(page)).toEqual([
      'View (open) Diff Restore…',
      [
        5,
        tabs`
          https://a.test/ A
          https://b.test/ B
          `
      ],
      'View (open) Diff (disabled) Restore…',
      [5, 'https://a.test/ A\n']
    ])
    expect(backupButton(page, 0, 'View').title).toBe("Hide this backup's text.")
    expect(backupButton(page, 0, 'Diff').title).toStartWith(
      'Show how this backup differs'
    )

    // a second click collapses it.
    await page.click(backupButton(page, 0, 'View'))
    expect(backupRows(page).slice(0, 2)).toEqual([
      'View Diff Restore…',
      'View (open) Diff (disabled) Restore…'
    ])
    expect(backupButton(page, 0, 'View').title).toBe("Show this backup's text.")
  }
)

test(
  'options: an open backup stays open across a sync that changes no ' +
    'backup',
  async () => {
    const page = await open({handle: linked().api, status: synced()}, {}, [
      'https://a.test/ A\n'
    ])
    await page.click(backupButton(page, 0, 'View'))
    await page.receive({type: 'Status', status: synced()})
    expect(backupRows(page)).toEqual([
      'View (open) Diff (disabled) Restore…',
      [5, 'https://a.test/ A\n']
    ])
  }
)

test("options: a backup's Restore… sends Restore with its ID", async () => {
  const page = await open({handle: linked().api, status: synced()}, {}, [
    'https://a.test/ A\n',
    'https://b.test/ B\n'
  ])
  await page.click(backupButton(page, 1, 'Restore…'))
  expect(page.sent).toEqual([{type: 'Restore', backupID: 0}])
})

test('options: Restore… is disabled without a file', async () => {
  const page = await open({}, {}, ['https://a.test/ A\n'])
  const restore = backupButton(page, 0, 'Restore…')
  expect(restore.disabled).toBe(true)
  expect(restore.title).toBe('Open or create a file first.')
})

test(
  'options: Open File… links the picked file and sends Picked, or ' +
    'Regranted for the linked one',
  async () => {
    const handle = linked()
    const page = await open()
    page.pickers({open: async () => await Promise.resolve([handle.api])})
    await page.click('open')
    expect(page.store.local.get('handle')).toBe(handle)
    expect(page.store.local.get('firstApplyPending')).toBe(true)
    expect(page.sent).toEqual([{type: 'Picked'}])
    expect(page.text('file')).toMatch(/^Syncing linear\.tabs\.$/)

    // as once applied.
    page.store.local.set('firstApplyPending', false)
    await page.click('open')
    expect(page.store.local.get('firstApplyPending')).toBe(false)
    expect(page.sent).toEqual([{type: 'Picked'}, {type: 'Regranted'}])
  }
)

test(
  'options: a pick replaces the frame that showed it and leaves no copy of ' +
    'the handle, linked or refused',
  async () => {
    const page = await open()
    for (const permission of ['granted', 'denied'] as const)
      for (const button of ['open', 'create']) {
        const handle = linked()
        handle.permission = permission
        page.pickers({
          open: async () => await Promise.resolve([handle.api]),
          save: async () => await Promise.resolve(handle.api)
        })
        const frame = page.byID('picker')
        await page.click(button)
        expect(frame.isConnected).toBe(false)
        expect(page.byID('picker').hidden).toBe(true)
        expect(page.store.session.has('picked')).toBe(false)
      }
  }
)

test('options: Open File… links nothing when write access is denied', async () => {
  const handle = linked()
  handle.permission = 'denied'
  const page = await open()
  page.pickers({open: async () => await Promise.resolve([handle.api])})
  await page.click('open')
  expect(page.store.local.has('handle')).toBe(false)
  expect(page.sent).toEqual([])
})

test('options: closing a picker does nothing', async () => {
  const page = await open()
  const cancel = async (): Promise<never> =>
    await Promise.reject(new DOMException('The user aborted.', 'AbortError'))
  page.pickers({open: cancel, save: cancel})
  await page.click('open')
  await page.click('create')
  expect(page.sent).toEqual([])
  // afterEach checks nothing was reported.
})

test('options: Create File… links the new file and sends Picked', async () => {
  const handle = new FakeHandle('new.tabs', '')
  const page = await open()
  let suggested: string | undefined
  page.pickers({
    save: async opts => {
      suggested = opts?.suggestedName
      return await Promise.resolve(handle.api)
    }
  })
  await page.click('create')
  expect(suggested).toBe('linear.tabs')
  expect(page.store.local.get('handle')).toBe(handle)
  expect(page.store.local.get('firstApplyPending')).toBe(true)
  expect(page.sent).toEqual([{type: 'Picked'}])
})

test('options: a question waiting as the page opens blocks it', async () => {
  const page = await open({}, {pendingConfirm: {} as never})
  expect(page.byID<HTMLDialogElement>('waiting').open).toBe(true)
  expect(document.activeElement?.id).toBe('show-question')
  expect(page.text('waiting')).toBe(
    'Question Waiting Answer the question in the prompt window to keep using ' +
      'this page. Show Question'
  )
})

test('options: the dialog opens and closes as a question starts and ends', async () => {
  const page = await open()
  const dialog = page.byID<HTMLDialogElement>('waiting')
  expect(dialog.open).toBe(false)
  await page.store.setSession('pendingConfirm', {} as never)
  // twice, as a retitled tab updates the question.
  for (let i = 0; i < 2; i++) {
    await page.receive({type: 'Status', status: synced()})
    expect(dialog.open).toBe(true)
  }
  await page.store.setSession('pendingConfirm', undefined)
  await page.receive({type: 'Status', status: synced()})
  expect(dialog.open).toBe(false)
})

test(
  'options: Show Question asks the worker, and unblocks the page if no ' +
    'question waits anymore',
  async () => {
    const page = await open({}, {pendingConfirm: {} as never})
    const dialog = page.byID<HTMLDialogElement>('waiting')
    await page.click('show-question')
    expect(page.sent).toEqual([{type: 'ShowQuestion'}])
    expect(dialog.open).toBe(true)
    // ended with no word from the worker.
    await page.store.setSession('pendingConfirm', undefined)
    await page.click('show-question')
    expect(dialog.open).toBe(false)
  }
)

test('options: a render stuck reading the file still unblocks the page', async () => {
  const handle = linked()
  const page = await open(
    {handle: handle.api, status: synced()},
    {pendingConfirm: {} as never}
  )
  handle.queryPermission = async () => await new Promise(() => {})
  await page.store.setSession('pendingConfirm', undefined)
  await page.receive({type: 'Status', status: synced()})
  expect(page.byID<HTMLDialogElement>('waiting').open).toBe(false)
})

test("options: Escape can't dismiss the dialog", async () => {
  // jsdom has no close watcher, so this checks only what turns it off.
  const page = await open()
  expect(page.byID('waiting').getAttribute('closedby')).toBe('none')
})
