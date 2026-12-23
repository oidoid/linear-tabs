import {afterEach, expect, test} from 'bun:test'
import {apply} from '../core/execute.ts'
import type {Doc} from '../core/model.ts'
import {parse} from '../core/parse.ts'
import {tabs} from '../test/examples.ts'
import {FakeBrowser} from '../test/fake-browser.ts'
import {FakeChrome} from '../test/fake-chrome.ts'
import {ChromeStrip} from './browser-state.ts'

afterEach(() => {
  delete (globalThis as {browser?: typeof globalThis.browser}).browser
})

test(
  'browser state: a window reads as its tabs, groups, and ' + 'active tab',
  async () => {
    const snap = await stripOver(
      FakeBrowser.of(tabs`
        https://a/ A
        Work
          https://b/ B
        `)
    ).querySnap()
    const [win] = snap.wins
    const [group] = snap.groups
    expect(win!.activeTabID).toBe(win!.tabs[0]!.id)
    expect(win!.tabs.map(tab => [tab.url, tab.title])).toStrictEqual([
      ['https://a/', 'A'],
      ['https://b/', 'B']
    ])
    expect(group).toMatchObject({winID: win!.id, title: 'Work'})
    expect(win!.tabs[1]!.groupID).toBe(group!.id)
  }
)

test(
  'browser state: an incognito window, its tabs, and its groups ' +
    'never reach the snap',
  async () => {
    const browser = FakeBrowser.of('https://a/ A\n')
    browser.add(
      tabs`
        https://secret.test/ Secret
        shh
          https://hidden.test/ Hidden
        `,
      true
    )
    const snap = await stripOver(browser).querySnap()
    expect(JSON.stringify(snap)).not.toMatch(/secret|shh|hidden/i)
    expect(snap.wins.map(win => win.tabs.map(tab => tab.url))).toStrictEqual([
      ['https://a/']
    ])
    expect(snap.groups).toStrictEqual([])
  }
)

test('browser state: only an incognito window open reads as none', async () => {
  const browser = new FakeBrowser()
  browser.add('https://secret.test/ Secret\n', true)
  expect(await stripOver(browser).querySnap()).toStrictEqual({
    wins: [],
    groups: []
  })
})

test(
  'browser state: a sync through Chromium leaves an incognito window, its ' +
    'tabs, and its groups as they were',
  async () => {
    const browser = FakeBrowser.of('https://a/ A\n')
    browser.add(
      tabs`
        https://secret.test/ Secret
        shh
          https://hidden.test/ Hidden
        `,
      true
    )
    const incognito = (): string =>
      JSON.stringify([
        browser.wins.filter(win => win.incognito),
        [...browser.groups].filter(([, group]) =>
          browser.wins.some(win => win.id === group.winID && win.incognito)
        )
      ])
    const before = incognito()
    const chrome = new FakeChrome(browser)
    ;(globalThis as {browser?: typeof globalThis.browser}).browser = chrome.api
    const doc = read(tabs`
      https://b/ B
      Work
        https://c/ C
      `)
    const strip = new ChromeStrip()
    const start = await strip.querySnap()
    expect((await apply(doc, strip, start)).failures).toStrictEqual([])
    expect(incognito()).toBe(before)
    expect(chrome.touched).toStrictEqual([])
    const normal = browser.wins.filter(win => !win.incognito)
    expect(normal.map(win => win.tabs.map(tab => tab.url))).toStrictEqual([
      ['https://b/', 'https://c/']
    ])
  }
)

function read(text: string): Doc {
  const result = parse(text)
  if (result.type === 'Failed') throw Error("test file doesn't parse")
  return result
}

/** a ChromeStrip over the fake, as Chromium shows it to an extension. */
function stripOver(browser: FakeBrowser): ChromeStrip {
  ;(globalThis as {browser?: typeof globalThis.browser}).browser =
    new FakeChrome(browser).api
  return new ChromeStrip()
}
