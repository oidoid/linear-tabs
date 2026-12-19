import {afterEach, expect, test} from 'bun:test'
import {FakeBrowser} from '../test/fake-browser.ts'
import {chromeAPI} from '../test/fake-chrome.ts'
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

/** a ChromeStrip over the fake, as Chrome shows it to an extension. */
function stripOver(browser: FakeBrowser): ChromeStrip {
  ;(globalThis as {browser?: typeof globalThis.browser}).browser =
    chromeAPI(browser).api
  return new ChromeStrip()
}
