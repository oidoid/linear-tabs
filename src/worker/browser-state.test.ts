import {afterEach, expect, test} from 'bun:test'
import {apply} from '../core/execute.ts'
import type {Doc} from '../core/model.ts'
import {parse} from '../core/parse.ts'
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
      FakeBrowser.of('https://a/ A\nWork\n  https://b/ B\n')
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
      'https://secret.test/ Secret\nshh\n  https://hidden.test/ Hidden\n',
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

test(
  'browser state: a sync through Chromium leaves an incognito window, its ' +
    'tabs, and its groups as they were',
  async () => {
    const browser = FakeBrowser.of('https://a/ A\n')
    browser.add(
      'https://secret.test/ Secret\nshh\n  https://hidden.test/ Hidden\n',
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
    const doc = read('https://b/ B\nWork\n  https://c/ C\n')
    expect(await apply(doc, new ChromeStrip())).toStrictEqual([])
    expect(incognito()).toBe(before)
    expect(chrome.touched).toStrictEqual([])
    const normal = browser.wins.filter(win => !win.incognito)
    expect(normal.map(win => win.tabs.map(tab => tab.url))).toStrictEqual([
      ['https://b/', 'https://c/']
    ])
  }
)

test(
  'browser state: a tab whose URL is only a scheme never reaches the snap, ' +
    'and a sync leaves it open',
  async () => {
    const browser = FakeBrowser.of('https://a/ A\n')
    const [win] = browser.wins
    // Chromium shows a blank tab for work:, and keeps data: as is.
    await browser.createTab(win!.id, 'work:')
    await browser.createTab(win!.id, 'data:')
    const strip = stripOver(browser)
    const snap = await strip.querySnap()
    expect(snap.wins.map(win => win.tabs.map(tab => tab.url))).toStrictEqual([
      ['https://a/']
    ])
    expect(await apply(read('https://b/ B\n'), strip)).toStrictEqual([])
    expect(win!.tabs.map(tab => tab.url)).toStrictEqual([
      'https://b/',
      'work:',
      'data:'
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
