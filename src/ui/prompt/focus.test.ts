import {expect, test} from 'bun:test'
import type {ListLine} from '../../core/listing.ts'
import {listChanges} from '../../core/listing.ts'
import {parse} from '../../core/parse.ts'
import {tabs} from '../../test/examples.ts'
import {FakeBrowser} from '../../test/fake-browser.ts'
import type {Focuser} from './focus.ts'
import {activatesButton, showLine} from './focus.ts'

/** a Focuser over the fake browser, recording what it showed. */
function focuser(browser: FakeBrowser, shown: string[]): Focuser {
  const hasWin = (winID: number): boolean =>
    browser.wins.some(win => win.id === winID)
  return {
    async focusTab(tabID, winID) {
      const has = browser.wins.some(
        win => win.id === winID && win.tabs.some(tab => tab.id === tabID)
      )
      if (has) shown.push(`tab ${tabID}`)
      return await Promise.resolve(has)
    },
    async focusWin(winID) {
      if (hasWin(winID)) shown.push(`window ${winID}`)
      return await Promise.resolve(hasWin(winID))
    }
  }
}

async function closingLines(browser: FakeBrowser): Promise<ListLine[]> {
  const snap = await browser.querySnap()
  const result = parse('https://a/ A\n')
  if (result.type === 'Failed') throw Error('parse')
  return listChanges(snap, result)
}

test(
  'focus: a closing tab line shows its ' + 'tab, and a window line its window',
  async () => {
    const browser = FakeBrowser.of(
      tabs`
        https://a/ A
        https://b/ B

        https://w/ W
        `
    )
    const lines = await closingLines(browser)
    const shown: string[] = []
    for (const line of lines)
      expect(await showLine(line, focuser(browser, shown))).toBeUndefined()
    const [first, second] = browser.wins
    expect(shown).toStrictEqual([
      `tab ${first!.tabs[1]!.id}`,
      `window ${second!.id}`,
      `tab ${second!.tabs[0]!.id}`
    ])
  }
)

test('focus: a tab closed since says so instead of throwing', async () => {
  const browser = FakeBrowser.of(tabs`
    https://a/ A
    https://b/ B
    `)
  const line = (await closingLines(browser)).find(ln => 'tabID' in ln)
  await browser.closeTabs([line!.tabID])
  expect(await showLine(line!, focuser(browser, []))).toBe(
    'Already closed: https://b/ B'
  )
})

test('prompt: a closing line answers Enter and Space, as a button does', () => {
  expect(activatesButton('Enter')).toBe(true)
  expect(activatesButton(' ')).toBe(true)
  expect(activatesButton('a')).toBe(false)
  expect(activatesButton('Tab')).toBe(false)
})
