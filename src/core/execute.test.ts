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
      await apply(read('https://b/\nhttps://a/\n'), browser)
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
    const failures = await apply(read('https://b/\nhttps://a/\n'), browser)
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
    expect(await apply(read('https://c/\n'), browser)).toStrictEqual([])
    expect(await urls(browser)).toStrictEqual(['https://c/', 'https://user/'])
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
