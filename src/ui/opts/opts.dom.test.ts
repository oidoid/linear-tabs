/** @jest-environment jsdom */
// the options page's wiring, run in jsdom; what needs Chromium, eg pickers and
// syncs, is in the e2e tests.
import {afterEach, expect, spyOn, test} from 'bun:test'
import {DOMPage, FakeHandle, PageStore} from '../../test/dom-page.ts'
import {tabs} from '../../test/examples.ts'
import {FakeBrowser} from '../../test/fake-browser.ts'
import {FakeIDB} from '../../test/fake-idb.ts'
import type {Status} from '../../worker/store.ts'
import {Connection, Store} from '../../worker/store.ts'
import {fileButtonIDs, unstoredMsg} from '../format.ts'
import {followMillis} from './file-view.ts'
import {watchMillis} from './file-watch.ts'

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
  // a test may open several. two at once would fake each other's timers.
  page?.[Symbol.dispose]()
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
  return rowEls(page).map(row =>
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

test('options: a second page opened in one test has working timers', async () => {
  await open()
  await open()
  expect(() => setTimeout(() => {}, 0)).not.toThrow()
})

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

test("options: the title and heading end in the manifest's plain version", async () => {
  await open()
  expect(document.title).toBe('Linear Tabs v1.2.3')
  expect(document.querySelector('h1')!.textContent).toBe('Linear Tabs v1.2.3')
})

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
  const tip = page.byID('file-urls-tip')
  expect([mark.textContent, mark.ariaLabel]).toStrictEqual(['✗', 'Off'])
  expect([mark.className, tip.className]).toStrictEqual([
    'warning',
    'tip warning'
  ])
  expect(tip.textContent).toBe(
    'Enable "Allow access to file URLs" to open file: tabs.'
  )
  page.allowsFileURLs = true
  await page.receive({type: 'Status', status: synced()})
  expect([mark.textContent, mark.ariaLabel]).toStrictEqual(['✓', 'On'])
  expect([mark.className, tip.className]).toStrictEqual(['', 'tip'])
  expect(tip.textContent).toBe(
    '"Allow access to file URLs" enabled to open file: tabs.'
  )
})

test('options: the file line shows an error only while there is one', async () => {
  const page = await open()
  const errors = (): string[] =>
    [...page.byID('file').querySelectorAll('.error')].map(el => el.textContent)
  expect(errors()).toStrictEqual([
    'No file picked. Open or create a .tabs file to sync.'
  ])
  await page.store.setLocal('handle', linked().api)
  await page.receive({type: 'Status', status: synced()})
  expect(errors()).toStrictEqual([])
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
    expect(page.byID('file-text').className).toBe('')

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
    expect(page.byID('file-text').className).toBe('error')

    handle.getFile = getFile
    await page.receive({type: 'Status', status: synced()})
    expect(page.byID('file-text').textContent).toBe(handle.text)
    expect(page.byID('file-text').className).toBe('')
  }
)

/** View File's tab lines. */
function viewLines(page: DOMPage): HTMLElement[] {
  return [
    ...page.byID('file-text').querySelectorAll<HTMLElement>('span')
  ].filter(el => el.className !== 'url')
}

/** the text of View File's lines that are buttons. */
function viewButtons(page: DOMPage): string[] {
  return viewLines(page).flatMap(el =>
    el.role === 'button' && el.tabIndex === 0 && el.title === 'Show this tab.'
      ? [el.textContent]
      : []
  )
}

/** an open View File of this text, over a browser with these tabs. */
async function openView(
  text: string,
  browser: FakeBrowser
): Promise<{page: DOMPage; handle: FakeHandle; ids: number[]}> {
  const handle = linked(text)
  const page = await open({handle: handle.api, status: synced()})
  page.tabs = browser
  await page.click('view')
  const ids = browser.wins.flatMap(win => win.tabs.map(tab => tab.id))
  return {page, handle, ids}
}

const viewed: string = tabs`
  https://a.test/ A
    a comment

  Group
    https://b.test/ B
    https://closed.test/ C

  https://a.test/ A
  `

const viewedTabs: string = tabs`
  https://a.test/ A

  Group
    https://b.test/ B

  https://a.test/ A
  `

test(
  "options: View File's open tabs are buttons that each show their own, a " +
    "repeated URL's too, and the text stays the file's",
  async () => {
    const browser = FakeBrowser.of(viewedTabs)
    const {page, ids} = await openView(viewed, browser)
    expect(page.byID('file-text').textContent).toBe(viewed)
    expect(viewButtons(page)).toStrictEqual([
      'https://a.test/ A',
      'https://b.test/ B',
      'https://a.test/ A'
    ])
    const [a, b, closed, a2] = viewLines(page)
    expect(b!.querySelector('.url')!.textContent).toBe('https://b.test/')
    await page.click(a!)
    await page.click(a2!)
    await page.key(b!, 'Enter')
    await page.key(b!, ' ')
    await page.key(b!, 'a')
    await page.click(closed!)
    await page.key(closed!, 'Enter')
    const wins = browser.wins.map(win => win.id)
    expect(page.shown).toStrictEqual([
      `tab ${ids[0]}`,
      `win ${wins[0]}`,
      `tab ${ids[2]}`,
      `win ${wins[2]}`,
      `tab ${ids[1]}`,
      `win ${wins[1]}`,
      `tab ${ids[1]}`,
      `win ${wins[1]}`
    ])
  }
)

test("options: View File shows a file that doesn't parse as plaintext", async () => {
  const text = `later\n${viewed}`
  const {page, handle} = await openView(text, FakeBrowser.of(viewedTabs))
  expect(page.byID('file-text').textContent).toBe(text)
  expect(page.byID('file-text').childElementCount).toBe(0)
  handle.text = viewed
  await page.receive({type: 'Status', status: synced()})
  expect(viewButtons(page)).toHaveLength(3)
})

test(
  'options: a View File line finds its tab when clicked: one reopened shows, ' +
    "and one closed says so, never showing its copy's",
  async () => {
    const browser = FakeBrowser.of(tabs`
      https://a.test/ A
      https://a.test/ A
      `)
    const {page, ids} = await openView(
      tabs`
        https://a.test/ A
        https://a.test/ A
        `,
      browser
    )
    const [first, second] = viewLines(page)
    await browser.closeTabs([ids[0]!])
    await page.click(first!)
    expect(page.shown).toStrictEqual([])
    expect(page.text('note')).toBe('Already closed: https://a.test/ A')

    const winID = browser.wins[0]!.id
    await page.click(second!)
    expect(page.shown).toStrictEqual([`tab ${ids[1]}`, `win ${winID}`])
    expect(page.text('note')).toBe('')

    const reopened = await browser.createTab(winID, 'https://a.test/')
    await page.click(first!)
    expect(page.shown.slice(2)).toStrictEqual([
      `tab ${reopened}`,
      `win ${winID}`
    ])

    // closed between finding and showing it.
    page.gone.add(`tab ${reopened}`)
    await page.click(first!)
    expect(page.text('note')).toBe('Already closed: https://a.test/ A')
    await page.click('view')
    expect(page.byID('note').hidden).toBe(true)
    expect(page.text('note')).toBe('')
  }
)

test(
  'options: a sync redraws nothing in View File if nothing changed, and only ' +
    "a line's button if its tab closed",
  async () => {
    const browser = FakeBrowser.of(viewedTabs)
    const {page, ids} = await openView(viewed, browser)
    const observer = new MutationObserver(() => {})
    observer.observe(page.byID('file-text'), {
      attributes: true,
      characterData: true,
      childList: true,
      subtree: true
    })
    const line = viewLines(page)[1]!
    line.focus()
    await page.receive({type: 'Status', status: synced()})
    expect(observer.takeRecords()).toHaveLength(0)
    expect(document.activeElement).toBe(line)

    await browser.closeTabs([ids[1]!])
    await page.receive({type: 'Status', status: synced()})
    expect(viewLines(page)[1]).toBe(line)
    expect(viewButtons(page)).toStrictEqual([
      'https://a.test/ A',
      'https://a.test/ A'
    ])
    // the next button takes the focus.
    expect(document.activeElement).toBe(viewLines(page)[3]!)
    observer.disconnect()
  }
)

test(
  "options: View File's focus follows its tab as the text changes, or goes " +
    'to View File once no line is a button',
  async () => {
    const browser = FakeBrowser.of(viewedTabs)
    const {page, handle} = await openView(viewed, browser)
    viewLines(page)[1]!.focus()
    handle.text = `https://new.test/ N\n${viewed.replace('/ B', '/ Renamed')}`
    await page.receive({type: 'Status', status: synced()})
    expect(document.activeElement!.textContent).toBe('https://b.test/ Renamed')
    handle.text = `later\n${viewed}`
    await page.receive({type: 'Status', status: synced()})
    expect(document.activeElement).toBe(page.byID('view'))
  }
)

test("options: a drag that selects a View File line's text doesn't show its tab", async () => {
  const {page} = await openView(viewed, FakeBrowser.of(viewedTabs))
  const [line] = viewLines(page)
  await page.drag(line!, 20)
  expect(page.shown).toStrictEqual([])
  // a click does, though it's selected.
  getSelection()!.selectAllChildren(line!)
  await page.drag(line!, 1)
  expect(page.shown).toHaveLength(2)
  // and so does one with no press, after a press that ended elsewhere.
  line!.dispatchEvent(new MouseEvent('mousedown', {clientX: 90, bubbles: true}))
  await page.click(line!)
  expect(page.shown).toHaveLength(4)
})

test("options: Shift+click extends a selection, and doesn't show a View File line's tab", async () => {
  const {page} = await openView(viewed, FakeBrowser.of(viewedTabs))
  await page.drag(viewLines(page)[0]!, 0, {shiftKey: true})
  expect(page.shown).toStrictEqual([])
})

/** waits out an open View File's next look at the tabs. */
async function followed(page: DOMPage): Promise<void> {
  await Bun.sleep(followMillis)
  await page.settle()
}

test(
  'options: a line in an open View File is a button as soon as its tab opens, ' +
    'and until it closes, with no sync',
  async () => {
    const browser = FakeBrowser.of('https://a.test/ A\n')
    const {page} = await openView(
      tabs`
        https://a.test/ A
        https://b.test/ B
        `,
      browser
    )
    const [a, b] = viewLines(page)
    a!.focus()
    const tabID = await browser.createTab(
      browser.wins[0]!.id,
      'https://b.test/'
    )
    page.tabEvents.onCreated.send({id: tabID})
    await followed(page)
    expect(viewButtons(page)).toStrictEqual([
      'https://a.test/ A',
      'https://b.test/ B'
    ])
    // the lines are the same ones, so the focus and selection stay.
    expect(viewLines(page)[1]).toBe(b)
    expect(document.activeElement).toBe(a!)

    await browser.closeTabs([tabID])
    page.tabEvents.onRemoved.send(tabID, {})
    await followed(page)
    expect(viewButtons(page)).toStrictEqual(['https://a.test/ A'])
  }
)

test(
  "options: a line in an open View File follows its tab's URL, and no other " +
    'change looks at the tabs',
  async () => {
    const browser = FakeBrowser.of('https://a.test/ A\n')
    const {page, ids} = await openView(
      tabs`
        https://a.test/ A
        https://b.test/ B
        `,
      browser
    )
    const reads = page.tabReads
    page.tabEvents.onUpdated.send(ids[0], {title: 'A (1)'})
    await followed(page)
    expect(page.tabReads).toBe(reads)

    browser.wins[0]!.tabs[0]!.url = 'https://b.test/'
    page.tabEvents.onUpdated.send(ids[0], {url: 'https://b.test/'})
    await followed(page)
    expect(viewButtons(page)).toStrictEqual(['https://b.test/ B'])

    browser.wins[0]!.tabs[0]!.url = 'https://a.test/'
    page.tabEvents.onReplaced.send(ids[0], ids[0])
    await followed(page)
    expect(viewButtons(page)).toStrictEqual(['https://a.test/ A'])
  }
)

test('options: a burst of tabs opening has View File look at them once', async () => {
  const urls = Array.from({length: 300}, (_, i) => `https://t${i}.test/`)
  const browser = FakeBrowser.of('https://a.test/ A\n')
  const {page} = await openView(`${urls.join('\n')}\n`, browser)
  const reads = page.tabReads
  for (const url of urls) {
    await browser.createTab(browser.wins[0]!.id, url)
    page.tabEvents.onCreated.send({})
  }
  await followed(page)
  expect(page.tabReads).toBe(reads + 1)
  expect(viewButtons(page)).toStrictEqual(urls)
})

test('options: a closed View File never looks at the tabs', async () => {
  const {page} = await openView(viewed, FakeBrowser.of(viewedTabs))
  const events = Object.values(page.tabEvents)
  expect(events.map(ev => ev.listeners.size)).toStrictEqual([1, 1, 1, 1])
  const reads = page.tabReads
  // nor for a change just before it closed.
  page.tabEvents.onCreated.send({})
  await page.click('view')
  expect(events.map(ev => ev.listeners.size)).toStrictEqual([0, 0, 0, 0])
  await page.receive({type: 'Status', status: synced()})
  await followed(page)
  expect(page.tabReads).toBe(reads)
})

test('options: a slow look at the tabs never undoes a newer one', async () => {
  const browser = FakeBrowser.of(viewedTabs)
  const {page, ids, handle} = await openView(viewed, browser)
  const {getAll} = globalThis.browser.windows
  const {promise, resolve} = Promise.withResolvers<void>()
  globalThis.browser.windows.getAll = (async (opts: {
    windowTypes: ['normal']
  }) => {
    const wins = await getAll(opts)
    await promise
    return wins
  }) as unknown as typeof getAll
  page.tabEvents.onCreated.send({})
  await followed(page)
  globalThis.browser.windows.getAll = getAll

  await browser.closeTabs([ids[1]!])
  handle.text = `https://new.test/ N\n${viewed}`
  await page.receive({type: 'Status', status: synced()})
  const want = ['https://a.test/ A', 'https://a.test/ A']
  expect(viewButtons(page)).toStrictEqual(want)
  resolve()
  await page.settle()
  expect(viewButtons(page)).toStrictEqual(want)
  expect(page.byID('file-text').textContent).toBe(handle.text)
})

test('options: View File closes once access to the file is lost', async () => {
  const handle = linked()
  const page = await open({handle: handle.api, status: synced()})
  await page.click('view')
  handle.permission = 'prompt'
  await page.receive({type: 'Status', status: synced()})
  expect(page.byID<HTMLButtonElement>('view').disabled).toBe(true)
  expect(page.byID('view').getAttribute('aria-expanded')).toBe('false')
  expect(page.byID('file-text').textContent).toBe('')
})

/** waits for an open View File to show a save: two looks, and a bit. */
async function watched(page: DOMPage): Promise<void> {
  await Bun.sleep(watchMillis * 2.5)
  await page.settle()
}

test(
  'options: an open View File shows a save with no sync, keeping the focus on ' +
    "its tab's line, and tells the worker nothing",
  async () => {
    const {page, handle} = await openView(viewed, FakeBrowser.of(viewedTabs))
    viewLines(page)[1]!.focus()
    const backups = await page.store.queryBackups()
    handle.text = `https://new.test/ N\n${viewed}`
    await watched(page)
    expect(page.byID('file-text').textContent).toBe(handle.text)
    expect(document.activeElement!.textContent).toBe('https://b.test/ B')
    expect(page.sent).toStrictEqual([])
    expect(await page.store.queryBackups()).toStrictEqual(backups)

    // as long as before, so only the time tells.
    handle.text = handle.text.replace('/ N', '/ M')
    await watched(page)
    expect(page.byID('file-text').textContent).toBe(handle.text)
  }
)

test(
  'options: an open View File says when the file is deleted, stays open ' +
    "through a sync's error, and shows the file once it's back",
  async () => {
    const {page, handle} = await openView(viewed, FakeBrowser.of(viewedTabs))
    handle.missing = true
    await watched(page)
    const error = "Can't read the file: A requested file could not be found."
    expect(page.byID('file-text').textContent).toBe(error)
    await page.receive({type: 'Status', status: synced()})
    expect(page.byID('file-text').textContent).toBe(error)
    expect(page.byID<HTMLButtonElement>('view').disabled).toBe(false)
    expect(page.byID<HTMLButtonElement>('open').disabled).toBe(false)

    handle.missing = false
    await watched(page)
    expect(page.byID('file-text').textContent).toBe(viewed)
    expect(page.byID('file-text').className).toBe('')
    expect(viewButtons(page)).toHaveLength(3)
  }
)

test(
  'options: an open View File reads a burst of saves once, when it ends, and ' +
    'an unchanged file never',
  async () => {
    const {page, handle} = await openView(viewed, FakeBrowser.of(viewedTabs))
    let reads = 0
    const getFile = handle.getFile.bind(handle)
    handle.getFile = async () => {
      const file = await getFile()
      return {
        ...file,
        arrayBuffer: async () => {
          reads++
          return await file.arrayBuffer()
        }
      }
    }
    for (let i = 0; i < 10; i++) {
      // a save that deletes first shows no error, missing at one look.
      handle.missing = i < 7
      handle.text = `https://a.test/ ${i}\n`
      await Bun.sleep(watchMillis / 5)
      expect(page.byID('file-text').textContent).toBe(viewed)
    }
    await watched(page)
    expect(page.byID('file-text').textContent).toBe('https://a.test/ 9\n')
    expect(reads).toBe(1)
    await watched(page)
    expect(reads).toBe(1)
  }
)

test("options: an open View File shows a save though the tabs can't be read", async () => {
  const {page, handle} = await openView(viewed, FakeBrowser.of(viewedTabs))
  spyOn(browser.windows, 'getAll').mockImplementation(() => {
    throw Error('no tabs')
  })
  handle.text = 'https://a.test/ new\n'
  await watched(page)
  expect(page.byID('file-text').textContent).toBe(handle.text)
  expect(viewButtons(page)).toStrictEqual([])
})

test('options: an open View File reads the file again after a failed read', async () => {
  const {page, handle} = await openView(viewed, FakeBrowser.of(viewedTabs))
  const getFile = handle.getFile.bind(handle)
  handle.getFile = async () => ({
    ...(await getFile()),
    arrayBuffer: async () => await Promise.reject(Error('saved meanwhile'))
  })
  handle.text = 'https://a.test/ B\n'
  await watched(page)
  expect(page.byID('file-text').textContent).toBe(
    "Can't read the file: saved meanwhile"
  )
  handle.getFile = getFile
  await watched(page)
  expect(page.byID('file-text').textContent).toBe(handle.text)
})

/** the page in manual sync with a backup listed, and View File closed. */
async function openWithBackup(
  text: string
): Promise<{page: DOMPage; handle: FakeHandle}> {
  const handle = linked(text)
  const page = await open(
    {handle: handle.api, status: synced(), manualSyncOnly: true},
    {},
    ['https://a.test/ A\n']
  )
  return {page, handle}
}

test(
  'options: the Current row shows a save with View File closed, in manual ' +
    'sync, and tells the worker nothing',
  async () => {
    const {page, handle} = await openWithBackup('https://a.test/ A\n')
    expect(currentCells(page)![3]).toBe('No Changes')
    await page.click(currentButton(page, 'View'))
    const backups = await page.store.queryBackups()
    handle.text = 'https://a.test/ A\nhttps://b.test/ B\n'
    await watched(page)
    expect(currentCells(page)![3]).toBe('+1/-0 Tabs')
    expect(currentBox(page)!.textContent).toBe(handle.text)
    expect(page.sent).toStrictEqual([])
    expect(await page.store.queryBackups()).toStrictEqual(backups)
  }
)

test(
  'options: the Current row goes while the file is deleted, a sync meanwhile ' +
    "or not, and is back with the file's new text",
  async () => {
    const {page, handle} = await openWithBackup('https://a.test/ A\n')
    handle.missing = true
    await watched(page)
    expect(currentCells(page)).toBeUndefined()
    await page.receive({type: 'Status', status: synced()})
    handle.missing = false
    handle.text = 'https://a.test/ A\nhttps://b.test/ B\n'
    await watched(page)
    expect(currentCells(page)![3]).toBe('+1/-0 Tabs')
  }
)

test(
  'options: a deleted file that returns brings back the status and buttons ' +
    'that a render meanwhile took, in manual sync',
  async () => {
    const {page, handle} = await openWithBackup('https://a.test/ A\n')
    const disabled = (): string[] =>
      fileButtonIDs.filter(id => page.byID<HTMLButtonElement>(id).disabled)
    const status = page.text('file')
    const wasDisabled = disabled()
    handle.missing = true
    await page.receive({type: 'Status', status: synced()})
    expect(page.text('file')).toInclude('lost access')
    expect(disabled()).not.toStrictEqual(wasDisabled)
    handle.missing = false
    await watched(page)
    expect(page.text('file')).toBe(status)
    expect(disabled()).toStrictEqual(wasDisabled)
    expect(page.sent).toStrictEqual([])
  }
)

for (const label of ['View', 'Diff'])
  test(`options: the Current row's open ${label} is back with a deleted file, but not an unlinked one`, async () => {
    const {page, handle} = await openWithBackup('https://a.test/ A\n')
    handle.text = 'https://b.test/ B\n'
    await watched(page)
    await page.click(currentButton(page, label))
    const box = currentBox(page)!
    handle.missing = true
    await watched(page)
    expect(currentCells(page)).toBeUndefined()
    expect(box.closest('tr')!.hidden).toBe(true)
    handle.missing = false
    handle.text = 'https://c.test/ C\n'
    await watched(page)
    expect(currentBox(page)).toBe(box)
    expect(box.closest('tr')!.hidden).toBe(false)
    expect(box.textContent).toInclude('https://c.test/ C')

    await page.store.setLocal('handle', undefined)
    await page.receive({type: 'Status', status: synced()})
    expect(box.isConnected).toBe(false)
    await page.store.setLocal('handle', handle.api)
    await page.receive({type: 'Status', status: synced()})
    expect(page.byID('backups').querySelector('.backup-detail')).toBeNull()
  })

test('options: the Current row still follows saves after View File closes', async () => {
  const {page, handle} = await openWithBackup('https://a.test/ A\n')
  await page.click('view')
  await page.click('view')
  handle.text = 'https://a.test/ A\nhttps://b.test/ B\n'
  await watched(page)
  expect(currentCells(page)![3]).toBe('+1/-0 Tabs')
  expect(page.byID('file-text').textContent).toBe('')
})

test(
  'options: nothing looks at the file with View File closed and no backups, ' +
    'or once access is lost or the file unlinked',
  async () => {
    const {page, handle} = await openWithBackup('https://a.test/ A\n')
    const expectLooks = async (watches: boolean): Promise<void> => {
      await page.receive({type: 'Status', status: synced()})
      const {looks} = handle
      await watched(page)
      expect(handle.looks > looks).toBe(watches)
    }
    await expectLooks(true)
    handle.permission = 'prompt'
    await expectLooks(false)
    expect(currentCells(page)).toBeUndefined()
    handle.permission = 'granted'
    await expectLooks(true)
    await page.store.setLocal('handle', undefined)
    await expectLooks(false)
    await page.store.setLocal('handle', handle.api)
    await expectLooks(true)
    await page.store.clearBackups()
    await expectLooks(false)
  }
)

test(
  'options: nothing looks at the file once View File closes, or the file is ' +
    'unlinked or replaced by another',
  async () => {
    const {page, handle} = await openView(viewed, FakeBrowser.of(viewedTabs))
    const other = linked('https://other.test/ O\n')
    await page.store.setLocal('handle', other.api)
    await page.receive({type: 'Status', status: synced()})
    const looks = handle.looks
    other.text = 'https://other.test/ P\n'
    await watched(page)
    expect(page.byID('file-text').textContent).toBe(other.text)
    expect(handle.looks).toBe(looks)

    await page.click('view')
    const closedLooks = other.looks
    await watched(page)
    expect(other.looks).toBe(closedLooks)

    await page.click('view')
    await page.store.setLocal('handle', undefined)
    await page.receive({type: 'Status', status: synced()})
    const unlinkedLooks = other.looks
    await watched(page)
    expect(other.looks).toBe(unlinkedLooks)
  }
)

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

test('options: without access to the file, Manual syncs only is disabled while on, saying to open the file first, until access is back', async () => {
  const handle = linked()
  const page = await open({
    handle: handle.api,
    status: synced(),
    manualSyncOnly: true
  })
  const box = page.byID<HTMLInputElement>('manual-sync-only')
  const detail = page.text('manual-sync-only-detail')
  expect(box.disabled).toBe(false)
  handle.permission = 'prompt'
  await page.receive({type: 'Status', status: synced()})
  expect(box.disabled).toBe(true)
  expect(box.checked).toBe(true)
  expect(page.text('manual-sync-only-detail')).toMatch(
    /^To turn this off, press Open File… first\./
  )
  await page.click('manual-sync-only')
  expect(page.sent).toEqual([])
  handle.permission = 'granted'
  await page.receive({type: 'Status', status: synced()})
  expect(box.disabled).toBe(false)
  expect(page.text('manual-sync-only-detail')).toBe(detail)
})

test('options: without access to the file, Manual syncs only can still be turned on', async () => {
  const handle = linked()
  handle.permission = 'prompt'
  const page = await open({handle: handle.api, status: synced()})
  await page.click('manual-sync-only')
  expect(page.store.local.get('manualSyncOnly')).toBe(true)
  expect(page.byID<HTMLInputElement>('manual-sync-only').disabled).toBe(true)
})

test('options: with its file only missing, Manual syncs only can still be pressed, since it may be back', async () => {
  const handle = linked()
  const page = await open({
    handle: handle.api,
    status: synced(),
    manualSyncOnly: true
  })
  handle.missing = true
  await page.receive({type: 'Status', status: synced()})
  handle.missing = false
  await page.click('manual-sync-only')
  expect(page.sent).toEqual([{type: 'EndManualSync'}])
})

test('options: with no file linked, Manual syncs only can be turned off', async () => {
  const page = await open({manualSyncOnly: true})
  expect(page.byID<HTMLInputElement>('manual-sync-only').disabled).toBe(false)
})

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
      listed: page.byID('backups-table').hidden ? 0 : rowEls(page).length,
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

/**
 * the page over a real store's backups, one of tab 1, one of tabs 1 and 2, and
 * so on, with what's read of them and a write that adds the next.
 */
async function openBackups(count: number): Promise<{
  page: DOMPage
  db: FakeIDB
  store: Store
  add: () => Promise<void>
  sync: () => Promise<void>
}> {
  const db = new FakeIDB()
  const store = new Store(
    new Connection(async () => await Promise.resolve(db.api))
  )
  let size = 0
  const write = async (): Promise<void> => {
    size++
    await store.addBackup(
      'linear.tabs',
      Array.from({length: size}, (_, i) => `https://${i + 1}.test/\n`).join('')
    )
  }
  while (size < count) await write()
  const pageStore = new PageStore({handle: linked().api, status: synced()})
  pageStore.queryNewBackups = async known => await store.queryNewBackups(known)
  page = await DOMPage.open('opts', pageStore)
  const opened = page
  const sync = async (): Promise<void> =>
    await opened.receive({type: 'Status', status: synced()})
  const add = async (): Promise<void> => {
    await write()
    await sync()
  }
  return {page, db, store, add, sync}
}

/** the saved backups' IDs, oldest first. */
function savedIDs(db: Readonly<FakeIDB>): number[] {
  return [...db.stores.get('backups')!.keys()] as number[]
}

/** the backups' rows, an open one's detail included, but not Current's. */
function rowEls(page: DOMPage): HTMLTableRowElement[] {
  return allRowEls(page).filter(
    row => row !== currentRow(page) && row.id !== 'backup-detail-current'
  )
}

/** the table's rows, Current's and open ones' details included. */
function allRowEls(page: DOMPage): HTMLTableRowElement[] {
  return [...page.byID<HTMLTableSectionElement>('backups').rows].filter(
    row => !row.hidden
  )
}

function currentRow(page: DOMPage): HTMLTableRowElement | undefined {
  return allRowEls(page).find(row => row.cells[0]!.textContent === 'Current')
}

/** each of the Current row's cells, its buttons' labels run together. */
function currentCells(page: DOMPage): string[] | undefined {
  const row = currentRow(page)
  return row && [...row.cells].map(cell => cell.textContent)
}

/** the Current row's View or Diff. */
function currentButton(page: DOMPage, label: string): HTMLButtonElement {
  return [...currentRow(page)!.querySelectorAll('button')].find(
    button => button.textContent === label
  )!
}

/** the box under the Current row, while its View or Diff is open. */
function currentBox(page: DOMPage): Element | null {
  return page.byID('backup-detail-current').querySelector('pre, .list')
}

/** the Diff column, newest first. */
function changes(page: DOMPage): string[] {
  return rowEls(page)
    .filter(row => row.className === 'backup')
    .map(row => row.cells[3]!.textContent)
}

test('options: a new backup reads only its own text', async () => {
  const {page, db, add, sync} = await openBackups(3)
  expect(db.gets).toStrictEqual(savedIDs(db).reverse())
  db.gets.length = 0
  await add()
  const newest = savedIDs(db).slice(-1)
  expect(db.gets).toStrictEqual(newest)
  await sync()
  expect(db.gets).toStrictEqual(newest)
  expect(changes(page)).toStrictEqual([
    '+1/-0 Tabs',
    '+1/-0 Tabs',
    '+1/-0 Tabs',
    '—'
  ])
})

test('options: an open Diff and every row outlast a new backup', async () => {
  const {page, add} = await openBackups(3)
  const diff = backupButton(page, 1, 'Diff')
  await page.click(diff)
  diff.focus()
  const before = rowEls(page)
  expect(before).toHaveLength(4)
  await add()
  const after = rowEls(page)
  expect(after).toHaveLength(5)
  // each the same element, not only an equal one.
  expect(after.slice(1).every((row, i) => row === before[i])).toBe(true)
  expect(document.activeElement === diff).toBe(true)
  expect(diff.getAttribute('aria-expanded')).toBe('true')
})

test('options: a pruned backup goes, and the next has none to compare with', async () => {
  const {page, db, add} = await openBackups(3)
  const last = 2
  const pruned = rowEls(page)[last]!
  const oldest = rowEls(page)[last - 1]!
  await page.click(backupButton(page, last, 'View'))
  await page.click(backupButton(page, last - 1, 'Diff'))
  db.stores.get('backups')!.delete(savedIDs(db)[0]!)
  await add()
  expect(pruned.isConnected).toBe(false)
  expect(rowEls(page)).toHaveLength(3)
  expect(rowEls(page)[last] === oldest).toBe(true)
  expect(changes(page).at(-1)).toBe('—')
  expect(backupRows(page).at(-1)).toBe('View Diff (disabled) Restore…')
  expect(backupButton(page, last, 'Diff').title).toBe(
    'No earlier backup to compare with.'
  )
})

test("options: an oldest backup's open View outlasts the pruned one", async () => {
  const {page, db, add} = await openBackups(3)
  await page.click(backupButton(page, 1, 'View'))
  const view = rowEls(page)[2]!
  expect(view.className).toBe('backup-detail')
  db.stores.get('backups')!.delete(savedIDs(db)[0]!)
  await add()
  expect(rowEls(page).at(-1) === view).toBe(true)
})

test('options: a backup gone from the middle rediffs only the one after it, without a read', async () => {
  const {page, db, sync} = await openBackups(4)
  await page.click(backupButton(page, 0, 'Diff'))
  await page.click(backupButton(page, 1, 'Diff'))
  const [newest, newestDiff] = rowEls(page)
  db.gets.length = 0
  db.stores.get('backups')!.delete(savedIDs(db)[1]!)
  await sync()
  expect(changes(page)).toStrictEqual(['+1/-0 Tabs', '+2/-0 Tabs', '—'])
  expect(rowEls(page)[0] === newest).toBe(true)
  expect(rowEls(page)[1] === newestDiff).toBe(true)
  // the open Diff follows, from 2 tabs to 1.
  const diff = rowEls(page)[3]!
  expect(diff.textContent).toContain('+ https://2.test/')
  expect(db.gets).toStrictEqual([])
})

test('options: a backup Chromium lost is skipped, and read only once', async () => {
  const {page, db, store, add, sync} = await openBackups(0)
  for (const text of ['https://1.test/\n', 'lost', 'https://3.test/\n'])
    await store.addBackup('linear.tabs', text)
  db.unreadable.set(savedIDs(db)[1]!, 'NotReadableError')
  await sync()
  expect(changes(page)).toStrictEqual(['+1/-1 Tabs', '—'])
  db.gets.length = 0
  await sync()
  await add()
  expect(db.gets).toStrictEqual(savedIDs(db).slice(-1))
  expect(changes(page)).toHaveLength(3)
})

test('options: clearing the backups empties the table, open rows included', async () => {
  const {page, store, add, sync} = await openBackups(2)
  await page.click(backupButton(page, 0, 'Diff'))
  await store.clearBackups()
  await sync()
  expect(allRowEls(page)).toHaveLength(0)
  expect(page.byID('backups-table').hidden).toBe(true)
  await add()
  expect(changes(page)).toStrictEqual(['—'])
})

test('options: a slow render never undoes a newer one', async () => {
  const {page, store, add, sync} = await openBackups(2)
  const {promise, resolve} = Promise.withResolvers<void>()
  page.store.queryNewBackups = async known => {
    const read = await store.queryNewBackups(known)
    await promise
    return read
  }
  await sync()
  page.store.queryNewBackups = async known => await store.queryNewBackups(known)
  await add()
  const rows = rowEls(page)
  expect(rows).toHaveLength(3)
  resolve()
  await page.settle()
  const after = rowEls(page)
  expect(after).toHaveLength(3)
  expect(after.every((row, i) => row === rows[i])).toBe(true)
})

test('options: overlapping renders draw a new backup once', async () => {
  const {page, add, sync} = await openBackups(2)
  await Promise.all([add(), sync(), sync()])
  expect(changes(page)).toHaveLength(3)
})

test('options: a Current row compares the file with the newest backup', async () => {
  const text = 'https://b.test/ B\nhttps://c.test/ C\n'
  const page = await open({handle: linked(text).api, status: synced()}, {}, [
    'https://a.test/ A\n',
    'https://a.test/ A\nhttps://b.test/ B\n'
  ])
  expect(allRowEls(page)[0] === currentRow(page)).toBe(true)
  // no Restore….
  expect(currentCells(page)).toEqual([
    'Current',
    'linear.tabs',
    '36 B',
    '+1/-1 Tabs',
    'ViewDiff'
  ])
  // the backups' own rows are as they were.
  expect(changes(page)).toEqual(['+1/-0 Tabs', '—'])

  const diff = currentButton(page, 'Diff')
  expect(diff.title).toStartWith('Show how the file differs')
  await page.click(diff)
  const lines = [...currentBox(page)!.children].map(line => line.textContent)
  expect(lines).toEqual([
    '- https://a.test/ A',
    '  https://b.test/ B',
    '+ https://c.test/ C'
  ])
  const view = currentButton(page, 'View')
  expect(view.title).toBe("Show the file's text.")
  await page.click(view)
  expect(currentBox(page)!.textContent).toBe(text)
  expect(view.title).toBe("Hide the file's text.")
})

test('options: no Current row without a backup or a file that can be read', async () => {
  const handle = linked()
  const page = await open({handle: handle.api, status: synced()})
  const sync = async (): Promise<void> =>
    await page.receive({type: 'Status', status: synced()})
  expect(allRowEls(page)).toHaveLength(0)
  expect(page.byID('backups-table').hidden).toBe(true)
  expect(page.byID('no-backups').hidden).toBe(false)

  await page.store.addBackup('linear.tabs', 'https://b.test/ B\n')
  const getFile = handle.getFile.bind(handle)
  const breaks: {[name: string]: () => void} = {
    missing: () => (handle.missing = true),
    'lost access': () => (handle.permission = 'prompt'),
    // the usable check passes, but the read fails.
    'read fails': () =>
      (handle.getFile = async () =>
        await Promise.resolve({
          lastModified: 0,
          size: 1,
          arrayBuffer: async () => await Promise.reject(Error('gone'))
        })),
    'not UTF-8': () =>
      (handle.getFile = async () =>
        await Promise.resolve({
          lastModified: 0,
          size: 1,
          arrayBuffer: async () =>
            await Promise.resolve(new Uint8Array([0xff]).buffer)
        })),
    unlinked: () => page.store.local.delete('handle')
  }
  for (const [name, fail] of Object.entries(breaks)) {
    await sync()
    expect(currentCells(page)?.[3], name).toBe('+1/-1 Tabs')
    await page.click(currentButton(page, 'View'))
    fail()
    await sync()
    // its open View goes too, and the backup stays.
    expect(allRowEls(page), name).toHaveLength(1)
    expect(changes(page), name).toEqual(['—'])
    handle.missing = false
    handle.permission = 'granted'
    handle.getFile = getFile
  }
})

test('options: an open View or Diff on the Current row follows the file', async () => {
  const handle = linked('https://1.test/\nhttps://2.test/\n')
  const page = await open({handle: handle.api, status: synced()}, {}, [
    'https://1.test/\n'
  ])
  const row = currentRow(page)
  for (const type of ['View', 'Diff']) {
    await page.click(currentButton(page, type))
    const box = currentBox(page)
    // a sync's write: a new backup, of the file before it.
    await page.store.addBackup('linear.tabs', handle.text)
    handle.text += `https://${type}.test/\n`
    await page.receive({type: 'Status', status: synced()})
    expect(currentRow(page) === row).toBe(true)
    expect(currentButton(page, type).getAttribute('aria-expanded')).toBe('true')
    // the same box, so it keeps its scroll and height.
    expect(currentBox(page) === box).toBe(true)
    expect(box!.textContent).toContain(`https://${type}.test/`)
    expect(currentCells(page)![3]).toBe('+1/-0 Tabs')
    expect(
      allRowEls(page)
        .slice(0, 2)
        .map(row => row.id)
    ).toEqual(['', 'backup-detail-current'])
  }
  // an edit made in an editor, with no new backup.
  handle.text = page.store.backups.at(-1)!
  await page.receive({type: 'Status', status: synced()})
  expect(currentCells(page)![3]).toBe('No Changes')
  expect(page.text('backup-detail-current')).toBe('No changes.')
})

test('options: each render reads the file once at most', async () => {
  const handle = linked()
  let reads = 0
  const getFile = handle.getFile.bind(handle)
  handle.getFile = async () => {
    const file = await getFile()
    return {
      ...file,
      arrayBuffer: async () => {
        reads++
        return await file.arrayBuffer()
      }
    }
  }
  const page = await open({handle: handle.api, status: synced()})
  expect(reads).toBe(0)
  await page.store.addBackup('linear.tabs', 'https://b.test/ B\n')
  await page.receive({type: 'Status', status: synced()})
  expect(reads).toBe(1)
  await page.click('view')
  expect(reads).toBe(2)
  await page.receive({type: 'Status', status: synced()})
  expect(reads).toBe(3)
  // closing it reads nothing.
  await page.click('view')
  expect(reads).toBe(3)
})

test('options: a slow read of the file never undoes a newer one', async () => {
  const handle = linked()
  const page = await open({handle: handle.api, status: synced()}, {}, [
    'https://b.test/ B\n'
  ])
  await page.click('view')
  const getFile = handle.getFile.bind(handle)
  const {promise, resolve} = Promise.withResolvers<void>()
  handle.getFile = async () => {
    const file = await getFile()
    return {
      ...file,
      arrayBuffer: async () => {
        await promise
        return await file.arrayBuffer()
      }
    }
  }
  await page.receive({type: 'Status', status: synced()})
  handle.getFile = getFile
  handle.text = 'https://b.test/ B\n'
  await page.receive({type: 'Status', status: synced()})
  resolve()
  await page.settle()
  expect(currentCells(page)![3]).toBe('No Changes')
  expect(page.byID('file-text').textContent).toBe(handle.text)
})

test("options: Restore…'s state follows Disable backups on rows already drawn", async () => {
  const {page} = await openBackups(1)
  const restore = backupButton(page, 0, 'Restore…')
  await page.click('disable-backups')
  expect(backupButton(page, 0, 'Restore…') === restore).toBe(true)
  expect(restore.title).toContain('without saving its current text')
})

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
