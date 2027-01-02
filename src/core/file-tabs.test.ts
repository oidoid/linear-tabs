import {expect, test} from 'bun:test'
import {tabs} from '../test/examples.ts'
import {FakeBrowser} from '../test/fake-browser.ts'
import type {TabPlace} from './file-tabs.ts'
import {findTabs, splitTabs} from './file-tabs.ts'
import {tabsOf} from './match.ts'
import type {Doc, Tab} from './model.ts'
import {parse} from './parse.ts'

function parseDoc(text: string): Doc {
  const doc = parse(text)
  if (doc.type === 'Failed') throw Error(JSON.stringify(doc.errors))
  return doc
}

/** each file tab's open tab's ID, in order; undefined for none. */
async function findIDs(
  doc: Doc,
  browser: FakeBrowser,
  prev: ReadonlyMap<Tab, TabPlace> = new Map()
): Promise<(number | undefined)[]> {
  const places = findTabs(doc, await browser.querySnap(), prev)
  return doc.wins.flatMap(tabsOf).map(tab => places.get(tab)?.tabID)
}

for (const [name, text, want] of [
  [
    'comments, groups, and every kind of blank',
    tabs`
      ␣␣

      pin
        https://a.test/ A␣␣
          comment

        https://b.test/
      https://a.test/⇥A


      ⇥https://c.test/ C
      ⇥⇥https://a.test/ a comment, not a tab
      ␣␣

      `,
    [
      'https://a.test/ A  ',
      'https://b.test/',
      'https://a.test/\tA',
      'https://c.test/ C'
    ]
  ],
  [
    'CRLF, and no final newline',
    tabs`
      https://a.test/ A␍
        https://b.test/ a comment␍
      ␍
      https://c.test/ C␄
      `,
    ['https://a.test/ A', 'https://c.test/ C']
  ],
  ['an empty file', '', []],
  ['a blank file', '\n \n', []]
] as const)
  test(`file tabs: the text is cut at each tab, losing nothing: ${name}`, () => {
    const pieces = splitTabs(text, parseDoc(text))
    expect(
      pieces
        .map(piece => (typeof piece === 'string' ? piece : piece.line.text))
        .join('')
    ).toBe(text)
    expect(
      pieces.flatMap(piece =>
        typeof piece === 'string' ? [] : [piece.line.text]
      )
    ).toStrictEqual([...want])
  })

test('file tabs: copies of a URL pair in order, in their own windows', async () => {
  const text = tabs`
    https://a.test/ A
    https://b.test/ B

    https://a.test/ A
    https://a.test/ A
    https://closed.test/ C
    `
  const browser = FakeBrowser.of(text.replace('https://closed.test/ C\n', ''))
  const [l, r] = browser.wins.map(win => win.tabs.map(tab => tab.id))
  expect(await findIDs(parseDoc(text), browser)).toStrictEqual([
    ...l!,
    ...r!,
    undefined
  ])
})

test('file tabs: a line keeps its tab as its copies close and reopen', async () => {
  const text = tabs`
    https://a.test/ A
    https://a.test/ A
    https://a.test/ A
    `
  const doc = parseDoc(text)
  const browser = FakeBrowser.of(text)
  const win = browser.wins[0]!
  const [a, b, c] = win.tabs.map(tab => tab.id) as [number, number, number]
  const prev = findTabs(doc, await browser.querySnap(), new Map())
  await browser.closeTabs([a])
  expect(await findIDs(doc, browser, prev)).toStrictEqual([undefined, b, c])
  const reopened = await browser.createTab(win.id, 'https://a.test/')
  expect(await findIDs(doc, browser, prev)).toStrictEqual([reopened, b, c])
})

test('file tabs: each line keeps its tab as copies move and open', async () => {
  const text = tabs`
    https://a.test/ one
    https://a.test/ two
    `
  const doc = parseDoc(text)
  const browser = FakeBrowser.of(text)
  const win = browser.wins[0]!
  const [one, two] = win.tabs
  const prev = findTabs(doc, await browser.querySnap(), new Map())
  await browser.createTab(win.id, 'https://a.test/')
  win.tabs = [two!, win.tabs[2]!, one!]
  expect(await findIDs(doc, browser, prev)).toStrictEqual([one!.id, two!.id])
})

test("file tabs: a copy opened in a window goes to that window's line", async () => {
  const doc = parseDoc(tabs`
    https://b.test/ B
    https://a.test/ one

    https://c.test/ C
    https://a.test/ two
    `)
  const browser = FakeBrowser.of(tabs`
    https://b.test/ B

    https://c.test/ C
    `)
  const [l, r] = browser.wins
  const prev = findTabs(doc, await browser.querySnap(), new Map())
  const two = await browser.createTab(r!.id, 'https://a.test/')
  expect(await findIDs(doc, browser, prev)).toStrictEqual([
    l!.tabs[0]!.id,
    undefined,
    r!.tabs[0]!.id,
    two
  ])
})

test("file tabs: a tab since navigated is not its line's", async () => {
  const text = tabs`
    https://a.test/ A
    https://b.test/ B
    `
  const doc = parseDoc(text)
  const browser = FakeBrowser.of(text)
  const prev = findTabs(doc, await browser.querySnap(), new Map())
  const [a, b] = browser.wins[0]!.tabs
  a!.url = 'https://elsewhere.test/'
  expect(await findIDs(doc, browser, prev)).toStrictEqual([undefined, b!.id])
})
