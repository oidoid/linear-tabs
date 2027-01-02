/** @jest-environment jsdom */
// the prompt page's wiring, run in jsdom; what needs Chromium, eg closing the
// window by its X, is in the e2e tests.
import {afterEach, expect, test} from 'bun:test'
import type {ListLine} from '../../core/listing.ts'
import {DOMPage, PageStore} from '../../test/dom-page.ts'
import {tabs} from '../../test/examples.ts'
import {confirmScope} from '../../worker/confirm-scope.ts'
import type {Confirmation} from '../../worker/store.ts'

let page: DOMPage | undefined
afterEach(() => {
  expect(page?.errors ?? []).toEqual([])
  page?.[Symbol.dispose]()
  page = undefined
})

/** loads the prompt over this pending question, if any. */
async function open(
  pendingConfirm?: Readonly<Confirmation>,
  backups: readonly string[] = []
): Promise<DOMPage> {
  // a test may open several. two at once would fake each other's timers.
  page?.[Symbol.dispose]()
  page = await DOMPage.open(
    'prompt',
    new PageStore({}, pendingConfirm ? {pendingConfirm} : {}, backups)
  )
  return page
}

/** a file edit closing a tab and a window, and opening a tab. */
const lines: ListLine[] = [
  {mark: '-', kind: 'Window', indent: '', text: 'A', winID: 1},
  {
    mark: '-',
    kind: 'Tab',
    indent: '',
    text: 'https://a.test/ A',
    winID: 1,
    tabID: 11
  },
  {mark: ' ', kind: 'Gap', indent: '', text: ''},
  {mark: '+', kind: 'Tab', indent: '', text: 'https://b.test/ B'}
]
const edit: Confirmation = {
  hash: 'h1',
  closing: {tabs: 11, wins: 1},
  opening: undefined,
  lines,
  firstApply: undefined,
  origin: {type: 'Edit', filename: 'linear.tabs'},
  closingTabIDs: [11]
}

/** the list's lines, one element each. */
function listed(page: DOMPage): HTMLElement[] {
  return [...page.byID('changes').querySelectorAll<HTMLElement>('.line')]
}

test('prompt: a second page opened in one test has working timers', async () => {
  await open()
  await open()
  expect(() => setTimeout(() => {}, 0)).not.toThrow()
})

test('prompt: closes its window when nothing is pending', async () => {
  const page = await open()
  expect(page.closed).toBe(true)
  expect(page.sent).toEqual([])
})

test('prompt: shows the question, its changes, and Apply', async () => {
  const page = await open(edit)
  expect(document.title).toStartWith('Linear Tabs: Close ')
  expect(page.text('changes')).toStartWith('Changes · Closes')
  expect(listed(page).map(el => el.textContent)).toEqual([
    '- A',
    '- https://a.test/ A',
    '  ',
    '+ https://b.test/ B'
  ])
  expect(page.byID('yes').textContent).toBe('Apply')
  expect(page.byID('yes').className).toBe('primary')
  expect(page.byID('other').hidden).toBe(true)
  expect(document.body.hasAttribute('data-loading')).toBe(false)
})

test(
  'prompt: Clear Backups… lists each backup and asks with a ' +
    'destructive Delete',
  async () => {
    const page = await open(
      {
        ...edit,
        closing: undefined,
        lines: [],
        origin: {type: 'ClearBackups', count: 2},
        closingTabIDs: []
      },
      [
        'https://a.test/ A\n',
        tabs`
          https://a.test/ A
          https://b.test/ B
          `
      ]
    )
    expect(page.text('question')).toBe('Delete all 2 backups?')
    expect(page.byID('changes').querySelector('h2')!.textContent).toBe(
      'Backups'
    )
    expect(listed(page)).toHaveLength(2)
    for (const el of listed(page)) expect(el.textContent).toStartWith('- ')
    expect(page.byID('yes').textContent).toBe('Delete')
    expect(page.byID('yes').className).toBe('primary destructive')
  }
)

test(
  'prompt: the buttons are enabled once filled, and either answers ' + 'once',
  async () => {
    for (const [id, ok] of [
      ['yes', true],
      ['cancel', false]
    ] as const) {
      const page = await open(edit)
      const buttons = ['yes', 'cancel'].map(id =>
        page.byID<HTMLButtonElement>(id)
      )
      expect(buttons.map(button => button.disabled)).toEqual([false, false])
      await page.click(id)
      expect(buttons.map(button => button.disabled)).toEqual([true, true])
      expect(page.sent).toEqual([
        {type: 'ConfirmAnswer', key: confirmScope(edit), ok}
      ])
      expect(page.answers).toEqual([ok])
      expect(page.closed).toBe(true)
      // a second click on either is ignored.
      await page.click('yes')
      await page.click('cancel')
      expect(page.sent).toHaveLength(1)
      page[Symbol.dispose]()
    }
  }
)

test(
  'prompt: an answer to a question since dropped answers nothing, and the ' +
    'window closes',
  async () => {
    const page = await open(edit)
    await page.store.setSession('pendingConfirm', undefined)
    await page.click('yes')
    expect(page.answers).toEqual([])
    expect(page.closed).toBe(true)
  }
)

test('prompt: a status with the question dropped closes the window', async () => {
  const page = await open(edit)
  await page.receive({
    type: 'Status',
    status: {filename: 'linear.tabs', lastSyncAt: 0, problems: []}
  })
  expect(page.closed).toBe(false)
  await page.store.setSession('pendingConfirm', undefined)
  await page.receive({
    type: 'Status',
    status: {filename: 'linear.tabs', lastSyncAt: 0, problems: []}
  })
  expect(page.closed).toBe(true)
  expect(page.sent).toEqual([])
})

test(
  'prompt: a closing line shows its tab or window on click, Enter, ' +
    'and Space alike',
  async () => {
    const page = await open(edit)
    const [win, tab, gap, opening] = listed(page)
    for (const el of [win!, tab!]) {
      expect(el.role).toBe('button')
      expect(el.tabIndex).toBe(0)
    }
    expect(win!.title).toBe('Show this window.')
    expect(tab!.title).toBe('Show this tab.')
    await page.click(win!)
    await page.key(win!, 'Enter')
    await page.click(tab!)
    await page.key(tab!, 'Enter')
    await page.key(tab!, ' ')
    expect(page.shown).toEqual([
      'win 1',
      'win 1',
      'tab 11',
      'win 1',
      'tab 11',
      'win 1',
      'tab 11',
      'win 1'
    ])
    // other keys do nothing, and the confirm stays pending.
    await page.key(tab!, 'a')
    expect(page.shown).toHaveLength(8)
    expect(page.sent).toEqual([])
    expect(page.closed).toBe(false)
    // only closing lines are clickable.
    for (const el of [gap!, opening!]) {
      expect(el.role).toBeNull()
      await page.click(el)
      await page.key(el, 'Enter')
    }
    expect(page.shown).toHaveLength(8)
  }
)

test("prompt: a drag that selects a closing line's text doesn't show its tab", async () => {
  const page = await open(edit)
  const [win] = listed(page)
  await page.drag(win!, 20)
  expect(page.shown).toEqual([])
  // a click does, though it's selected.
  getSelection()!.selectAllChildren(win!)
  await page.drag(win!, 1)
  expect(page.shown).toEqual(['win 1'])
})

test("prompt: Shift+click extends a selection, and doesn't show a closing line's tab", async () => {
  const page = await open(edit)
  await page.drag(listed(page)[0]!, 0, {shiftKey: true})
  expect(page.shown).toEqual([])
})

test("prompt: a tab's URL ends at a tab character too", async () => {
  const page = await open({
    ...edit,
    lines: [{mark: '+', kind: 'Tab', indent: '', text: 'https://a.test/\tA'}]
  })
  const [line] = listed(page)
  expect(line!.textContent).toBe('+ https://a.test/\tA')
  expect(line!.querySelector('.url')!.textContent).toBe('https://a.test/')
})

test('prompt: a closing line whose tab has closed says so', async () => {
  const page = await open(edit)
  page.gone.add('tab 11')
  await page.key(listed(page)[1]!, 'Enter')
  expect(page.text('note')).toBe('Already closed: https://a.test/ A')
  await page.click(listed(page)[0]!)
  expect(page.text('note')).toBe('')
})

test('prompt: a Restore shows its errors and warnings in their colors', async () => {
  const page = await open({
    ...edit,
    closing: undefined,
    lines: [],
    origin: {
      type: 'Restore',
      backupID: 1,
      savedAt: 0,
      filename: 'linear.tabs',
      parses: false,
      backsUp: false,
      notUTF8: false
    }
  })
  expect(
    [...document.querySelectorAll('.error, .warning')].map(el => [
      el.className,
      el.textContent.trim()
    ])
  ).toStrictEqual([
    ['error', "It has parse errors, so syncing pauses until they're fixed."],
    ['warning', "Backups are off, so the current text won't be saved first."],
    ['error', 'The backup has parse errors, so the browser stays as it is.']
  ])
  expect(listed(page)).toHaveLength(1)
})

/** edit, rebuilt by a read after its closing tab retitled. */
const retitled: Confirmation = {
  ...edit,
  lines: edit.lines.map(ln =>
    'tabID' in ln ? {...ln, text: 'https://a.test/ A (1)'} : ln
  )
}

test(
  'prompt: a tab retitled while the question waits shows its new title in ' +
    'place',
  async () => {
    const page = await open(edit)
    const yes = page.byID('yes')
    await page.store.setSession('pendingConfirm', retitled)
    await page.receive({
      type: 'Status',
      status: {filename: 'linear.tabs', lastSyncAt: 0, problems: []}
    })
    expect(listed(page)[1]!.textContent).toBe('- https://a.test/ A (1)')
    // updated, not reloaded.
    expect(page.byID('yes')).toBe(yes)
    expect(page.closed).toBe(false)
    expect(page.sent).toEqual([])
  }
)

test(
  'prompt: a click answers a question rebuilt with new titles the first ' +
    'time, as Cancel once only reloaded',
  async () => {
    for (const [id, ok] of [
      ['yes', true],
      ['cancel', false]
    ] as const) {
      const page = await open(edit)
      // no Status yet: the worker finds the retitle first.
      await page.store.setSession('pendingConfirm', retitled)
      await page.click(id)
      expect(page.sent).toEqual([
        {type: 'ConfirmAnswer', key: confirmScope(edit), ok}
      ])
      expect(page.answers).toEqual([ok])
      expect(page.closed).toBe(true)
      page[Symbol.dispose]()
    }
  }
)

test(
  'prompt: a click on a question rebuilt to close another tab shows the ' +
    'new one and answers nothing until clicked again',
  async () => {
    const page = await open(edit)
    const more: Confirmation = {
      ...edit,
      closing: {tabs: 12, wins: 1},
      lines: [
        ...edit.lines,
        {
          mark: '-',
          kind: 'Tab',
          indent: '',
          text: 'https://c.test/ C',
          winID: 1,
          tabID: 12
        }
      ],
      closingTabIDs: [11, 12]
    }
    await page.store.setSession('pendingConfirm', more)
    await page.click('yes')
    expect(page.answers).toEqual([])
    expect(page.closed).toBe(false)
    expect(listed(page).at(-1)!.textContent).toBe('- https://c.test/ C')
    expect(page.byID<HTMLButtonElement>('yes').disabled).toBe(false)
    await page.click('yes')
    expect(page.sent).toEqual([
      {type: 'ConfirmAnswer', key: confirmScope(edit), ok: true},
      {type: 'ConfirmAnswer', key: confirmScope(more), ok: true}
    ])
    expect(page.answers).toEqual([true])
    expect(page.closed).toBe(true)
  }
)

test('prompt: a click whose worker stops first leaves the question up, its buttons on again', async () => {
  const page = await open(edit)
  page.workerStops = true
  await page.click('yes')
  expect(page.closed).toBe(false)
  for (const id of ['yes', 'cancel'])
    expect(page.byID<HTMLButtonElement>(id).disabled).toBe(false)
  page.workerStops = false
  await page.click('yes')
  expect(page.answers).toEqual([true])
  expect(page.closed).toBe(true)
})

test('prompt: a moving tab shows itself on a click, its mark read as words', async () => {
  const page = await open({
    ...edit,
    lines: [
      {
        mark: '→',
        kind: 'Tab',
        indent: '  ',
        text: 'https://m.test/ M',
        winID: 1,
        tabID: 12
      }
    ]
  })
  const [line] = listed(page)
  // the label isn't text, so a copy gives the same line.
  expect(line!.textContent).toBe('→   https://m.test/ M')
  expect(line!.className).toBe('line tab move')
  const mark = line!.querySelector('.mark')!
  expect([mark.role, mark.ariaLabel]).toStrictEqual(['img', 'moves here'])
  await page.click(line!)
  expect(page.shown).toStrictEqual(['tab 12', 'win 1'])
})
