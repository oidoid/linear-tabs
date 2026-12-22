import {expect, test} from 'bun:test'
import {FakeBrowser} from '../test/fake-browser.ts'
import {apply} from './execute.ts'
import type {Doc} from './model.ts'
import {parse} from './parse.ts'

/** what Chromium says while the user drags a tab. */
const dragging: string =
  'Tabs cannot be edited right now (user may be dragging a tab).'

test(
  'execute: a move Chromium refuses once ' + 'succeeds on the next pass',
  async () => {
    const browser = FakeBrowser.of('https://a/\nhttps://b/\n')
    const tries = refuseMoves(browser, 1)
    expect(
      (await apply(read('https://b/\nhttps://a/\n'), browser)).failures
    ).toStrictEqual([])
    expect(await urls(browser)).toStrictEqual(['https://b/', 'https://a/'])
    expect(tries()).toBe(2)
  }
)

test(
  'execute: a move Chromium always refuses ' + 'is reported after 3 passes',
  async () => {
    const browser = FakeBrowser.of('https://a/\nhttps://b/\n')
    const tries = refuseMoves(browser, Infinity)
    const {failures} = await apply(read('https://b/\nhttps://a/\n'), browser)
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
    const browser = FakeBrowser.of('https://a/\nhttps://b/\n')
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
    expect((await apply(read('https://c/\n'), browser)).failures).toStrictEqual(
      []
    )
    expect(await urls(browser)).toStrictEqual(['https://c/', 'https://user/'])
  }
)

for (const [label, file, want] of [
  ['alone', 'https://r/\n', [['https://to/']]],
  [
    'between others',
    'https://a/\nhttps://r/\nhttps://b/\n',
    [['https://a/', 'https://to/', 'https://b/']]
  ],
  [
    'on two lines',
    'https://r/\nhttps://r/\n',
    [['https://to/', 'https://to/']]
  ],
  [
    'to the same URL as another line',
    'https://r/\nhttps://r2/\nhttps://to/\n',
    [['https://to/', 'https://to/', 'https://to/']]
  ],
  [
    'in a group',
    'https://a/\nwork\n  https://r/\n  https://b/\n',
    [['https://a/', '[work] https://to/', '[work] https://b/']]
  ],
  [
    'pinned',
    'pin\n  https://r/\nhttps://a/\n',
    [['pin https://to/', 'https://a/']]
  ],
  [
    'as a window',
    'https://a/\n\nhttps://r/\n\nhttps://b/\n',
    [['https://a/'], ['https://to/'], ['https://b/']]
  ]
] as const)
  test(`execute: a tab redirected as it opens, ${label}, opens once`, async () => {
    const browser = FakeBrowser.of('https://a/\n')
    browser.redirects.set('https://r/', 'https://to/')
    browser.redirects.set('https://r2/', 'https://to/')
    const {failures} = await apply(read(file), browser)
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
    const applied = await apply(read('https://r/\nhttps://b/\n'), browser)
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
