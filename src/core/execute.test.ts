import {expect, test} from 'bun:test'
import {tabs} from '../test/examples.ts'
import {FakeBrowser} from '../test/fake-browser.ts'
import {apply} from './execute.ts'
import type {Doc} from './model.ts'
import {parse} from './parse.ts'
import {serialize} from './serialize.ts'

/** what Chromium says while the user drags a tab. */
const dragging: string =
  'Tabs cannot be edited right now (user may be dragging a tab).'

test(
  'execute: a move Chromium refuses once ' + 'succeeds on the next pass',
  async () => {
    const browser = FakeBrowser.of(tabs`
      https://a/
      https://b/
      `)
    const tries = refuseMoves(browser, 1)
    expect(
      (
        await apply(
          read(tabs`
            https://b/
            https://a/
            `),
          browser,
          await browser.querySnap()
        )
      ).failures
    ).toStrictEqual([])
    expect(await urls(browser)).toStrictEqual(['https://b/', 'https://a/'])
    expect(tries()).toBe(2)
  }
)

test(
  'execute: a move Chromium always refuses ' + 'is reported after 3 passes',
  async () => {
    const browser = FakeBrowser.of(tabs`
      https://a/
      https://b/
      `)
    const tries = refuseMoves(browser, Infinity)
    const {failures} = await apply(
      read(tabs`
        https://b/
        https://a/
        `),
      browser,
      await browser.querySnap()
    )
    expect(failures.length).toBeGreaterThan(0)
    for (const failure of failures) expect(failure.msg).toBe(dragging)
    // each pass tries every move once.
    expect(tries()).toBe(3 * failures.length)
  }
)

test(
  "execute: a tab the user opens during an apply isn't closed by a later " +
    'pass, and a tab the apply opened still can be',
  async () => {
    const browser = FakeBrowser.of(tabs`
      https://a/
      https://b/
      `)
    const createTab = browser.createTab.bind(browser)
    let opened = false
    // eg Ctrl+T while the first pass opens c.
    browser.createTab = async (winID, url) => {
      const tabID = await createTab(winID, url)
      if (!opened) {
        opened = true
        await createTab(winID, 'https://user/')
      }
      return tabID
    }
    expect(
      (await apply(read('https://c/\n'), browser, await browser.querySnap()))
        .failures
    ).toStrictEqual([])
    expect(await urls(browser)).toStrictEqual(['https://c/', 'https://user/'])
  }
)

for (const [label, file, want] of [
  ['alone', 'https://r/\n', [['https://to/']]],
  [
    'between others',
    tabs`
      https://a/
      https://r/
      https://b/
      `,
    [['https://a/', 'https://to/', 'https://b/']]
  ],
  [
    'on two lines',
    tabs`
      https://r/
      https://r/
      `,
    [['https://to/', 'https://to/']]
  ],
  [
    'to the same URL as another line',
    tabs`
      https://r/
      https://r2/
      https://to/
      `,
    [['https://to/', 'https://to/', 'https://to/']]
  ],
  [
    'in a group',
    tabs`
      https://a/
      work
        https://r/
        https://b/
      `,
    [['https://a/', '[work] https://to/', '[work] https://b/']]
  ],
  [
    'pinned',
    tabs`
      pin
        https://r/
      https://a/
      `,
    [['pin https://to/', 'https://a/']]
  ],
  [
    'as a window',
    tabs`
      https://a/

      https://r/

      https://b/
      `,
    [['https://a/'], ['https://to/'], ['https://b/']]
  ]
] as const)
  test(`execute: a tab redirected as it opens, ${label}, opens once`, async () => {
    const browser = FakeBrowser.of('https://a/\n')
    browser.redirects.set('https://r/', 'https://to/')
    browser.redirects.set('https://r2/', 'https://to/')
    const {failures} = await apply(
      read(file),
      browser,
      await browser.querySnap()
    )
    expect(failures).toStrictEqual([])
    expect(
      browser.wins.map(win =>
        win.tabs.map(tab => {
          const group = browser.groups.get(tab.groupID)
          return `${tab.pinned ? 'pin ' : ''}${group ? `[${group.title}] ` : ''}${tab.url}`
        })
      )
    ).toStrictEqual(want.map(tabs => [...tabs]))
  })

test(
  'execute: a tab open before the apply and redirected during it, eg by a ' +
    "slow page, isn't opened again",
  async () => {
    const browser = FakeBrowser.of('https://r/\n')
    const tab = browser.wins[0]!.tabs[0]!
    const createTab = browser.createTab.bind(browser)
    browser.createTab = async (winID, url) => {
      tab.url = 'https://to/'
      return await createTab(winID, url)
    }
    const applied = await apply(
      read(tabs`
        https://r/
        https://b/
        `),
      browser,
      await browser.querySnap()
    )
    expect(applied.failures).toStrictEqual([])
    expect(await urls(browser)).toStrictEqual(['https://to/', 'https://b/'])
    expect(applied.urlsByTabID.get(tab.id)).toBe('https://r/')
  }
)

/** makes the browser's next count moves throw; returns the moves tried. */
function refuseMoves(browser: FakeBrowser, count: number): () => number {
  const moveTab = browser.moveTab.bind(browser)
  let tries = 0
  browser.moveTab = async (tabID, winID, index) => {
    tries++
    if (tries <= count) throw Error(dragging)
    await moveTab(tabID, winID, index)
  }
  return () => tries
}

function read(text: string): Doc {
  const result = parse(text)
  if (result.type === 'Failed') throw Error(`test file doesn't parse`)
  return result
}

async function urls(browser: FakeBrowser): Promise<string[]> {
  return (await browser.querySnap()).wins.flatMap(win =>
    win.tabs.map(tab => tab.url)
  )
}

test("execute: a tab opened since the doc was made isn't closed", async () => {
  const browser = FakeBrowser.of(tabs`
    https://a/
    https://b/
    `)
  const start = await browser.querySnap()
  await browser.createTab(browser.wins[0]!.id, 'https://user/')
  await apply(read('https://a/\n'), browser, start)
  expect(await urls(browser)).toStrictEqual(['https://a/', 'https://user/'])
})

for (const refusal of ['', ', though Chromium refuses at first'])
  test(`execute: a tab sent to another page while the edit that closes it applies closes${refusal}, as a page that changes its own URL would`, async () => {
    const browser = FakeBrowser.of(tabs`
      https://a/
      https://b/
      `)
    const tab = browser.wins[0]!.tabs[0]!
    const createTab = browser.createTab.bind(browser)
    browser.createTab = async (winID, url) => {
      tab.url = 'https://user/'
      return await createTab(winID, url)
    }
    // so a later pass sees it elsewhere too.
    const closeTabs = browser.closeTabs.bind(browser)
    if (refusal)
      browser.closeTabs = async () => {
        browser.closeTabs = closeTabs
        await Promise.reject(Error('Tabs cannot be edited right now.'))
      }
    const edit = tabs`
      https://b/
      https://c/
      `
    const {doc, failures} = await apply(
      read(edit),
      browser,
      await browser.querySnap()
    )
    expect(failures).toStrictEqual([])
    expect(browser.closed).toStrictEqual([tab.id])
    expect(await urls(browser)).toStrictEqual(['https://b/', 'https://c/'])
    expect(serialize(doc)).toBe(edit)
  })

test('execute: a tab closed by hand while an edit applies stays closed', async () => {
  const browser = FakeBrowser.of(tabs`
    https://a/
    https://b/
    `)
  const createTab = browser.createTab.bind(browser)
  browser.createTab = async (winID, url) => {
    browser.createTab = createTab
    await browser.closeTabs([browser.wins[0]!.tabs[0]!.id])
    return await createTab(winID, url)
  }
  const {doc, failures} = await apply(
    read(tabs`
      https://a/
      https://b/
      https://c/
      `),
    browser,
    await browser.querySnap()
  )
  expect(failures).toStrictEqual([])
  expect(await urls(browser)).toStrictEqual(['https://b/', 'https://c/'])
  // or the next write would leave its line in the file.
  expect(serialize(doc)).toBe(tabs`
    https://b/
    https://c/
    `)
})

for (const [i, comment] of ['first', 'second', 'third'].entries())
  test(`execute: the ${comment} of three tabs with the same URL, closed by hand while an edit applies, takes only its own line`, async () => {
    const text = tabs`
      https://same/
        first
      https://a/
      https://same/
        second

      https://b/
      https://same/
        third
      https://new/
      `
    const browser = FakeBrowser.of(text.replace('https://new/\n', ''))
    const start = await browser.querySnap()
    const tabIDs = start.wins.flatMap(win => win.tabs.map(tab => tab.id))
    const closed = start.wins
      .flatMap(win => win.tabs)
      .filter(tab => tab.url === 'https://same/')[i]!.id
    closeOnCreate(browser, 1, () => closed)
    const {doc, failures} = await apply(read(text), browser, start)
    expect(failures).toStrictEqual([])
    expect(serialize(doc)).toBe(
      text.replace(`https://same/\n  ${comment}\n`, '')
    )
    // the others stay where they were, or they'd take each other's comments.
    expect(
      browser.wins.flatMap(win => win.tabs.map(tab => tab.id)).slice(0, -1)
    ).toStrictEqual(tabIDs.filter(tabID => tabID !== closed))
  })

test('execute: the second of two tabs an edit opens with the same URL, closed at once, takes only its own line', async () => {
  const browser = FakeBrowser.of('https://a/\n')
  closeOnCreate(browser, 2, tabID => tabID)
  const {doc, failures} = await apply(
    read(tabs`
      https://a/
      https://same/
        first
      https://same/
        second
      `),
    browser,
    await browser.querySnap()
  )
  expect(failures).toStrictEqual([])
  expect(await urls(browser)).toStrictEqual(['https://a/', 'https://same/'])
  expect(serialize(doc)).toBe(tabs`
    https://a/
    https://same/
      first
    `)
})

test('execute: a new tab closed by hand while an edit applies stays closed, whichever new tab URL the file has', async () => {
  const browser = FakeBrowser.of(tabs`
    https://a/
    chrome://newtab/
    `)
  const newTabID = browser.wins[0]!.tabs[1]!.id
  closeOnCreate(browser, 1, () => newTabID)
  const {doc, failures} = await apply(
    read(tabs`
      https://a/
      about:blank
      https://b/
      `),
    browser,
    await browser.querySnap()
  )
  expect(failures).toStrictEqual([])
  expect(await urls(browser)).toStrictEqual(['https://a/', 'https://b/'])
  expect(serialize(doc)).toBe(tabs`
    https://a/
    https://b/
    `)
})

test('execute: of two tabs with the same URL, one closed by hand as an edit closes the other, one stays', async () => {
  const browser = FakeBrowser.of(tabs`
    https://same/
    https://same/
    https://a/
    `)
  const closed = browser.wins[0]!.tabs[0]!.id
  closeOnCreate(browser, 1, () => closed)
  const edit = tabs`
    https://same/
    https://a/
    https://b/
    `
  const {doc, failures} = await apply(
    read(edit),
    browser,
    await browser.querySnap()
  )
  expect(failures).toStrictEqual([])
  expect(await urls(browser)).toStrictEqual([
    'https://same/',
    'https://a/',
    'https://b/'
  ])
  expect(serialize(doc)).toBe(edit)
})

test('execute: a new tab page that loads while the edit that closes it applies closes', async () => {
  const browser = FakeBrowser.of(tabs`
    https://a/
    chrome://newtab/
    `)
  const newTab = browser.wins[0]!.tabs[1]!
  const createTab = browser.createTab.bind(browser)
  browser.createTab = async (winID, url) => {
    newTab.url = 'chrome://new-tab-page/'
    return await createTab(winID, url)
  }
  // refused at first, so each pass sees it loaded.
  const closeTabs = browser.closeTabs.bind(browser)
  browser.closeTabs = async () => {
    browser.closeTabs = closeTabs
    await Promise.reject(Error('Tabs cannot be edited right now.'))
  }
  const {failures} = await apply(
    read(tabs`
      https://a/
      https://b/
      `),
    browser,
    await browser.querySnap()
  )
  expect(failures).toStrictEqual([])
  expect(await urls(browser)).toStrictEqual(['https://a/', 'https://b/'])
})

test("execute: a tab that gets another ID while an edit applies, as when Chromium frees its memory, isn't taken for closed", async () => {
  const browser = FakeBrowser.of(tabs`
    https://a/
    https://b/
    `)
  const discarded = browser.wins[0]!.tabs[1]!
  const createTab = browser.createTab.bind(browser)
  browser.createTab = async (winID, url) => {
    discarded.id = 1_000
    return await createTab(winID, url)
  }
  const edit = tabs`
    https://a/
    https://b/
      note
    https://c/
    `
  const {doc, failures} = await apply(
    read(edit),
    browser,
    await browser.querySnap()
  )
  expect(failures).toStrictEqual([])
  expect(await urls(browser)).toStrictEqual([
    'https://a/',
    'https://b/',
    'https://c/'
  ])
  expect(serialize(doc)).toBe(edit)
})

/** closes a tab by hand as an edit opens its num-th, by what readID returns. */
function closeOnCreate(
  browser: FakeBrowser,
  num: number,
  readID: (createdID: number) => number
): void {
  const createTab = browser.createTab.bind(browser)
  let count = 0
  browser.createTab = async (winID, url) => {
    const tabID = await createTab(winID, url)
    if (++count === num) await browser.closeTabs([readID(tabID)])
    return tabID
  }
}
