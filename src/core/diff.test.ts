import {expect, test} from 'bun:test'
import {tabs} from '../test/examples.ts'
import {FakeBrowser} from '../test/fake-browser.ts'
import {fmtReading} from '../test/reading.ts'
import {countMoves, diff, isSameTabs, readClosing, readOpening} from './diff.ts'
import {apply} from './execute.ts'
import {match, tabsOf} from './match.ts'
import {merge} from './merge.ts'
import type {Doc, Snap, TabSnap} from './model.ts'
import {noGroupID} from './model.ts'
import {parse} from './parse.ts'
import {serialize} from './serialize.ts'
import {readUnits} from './three-way.ts'
import {isNewTab} from './url.ts'

test('diff: reorder', async () => {
  await sync(
    tabs`
      https://a/
      https://b/
      https://c/
      `,
    tabs`
      https://c/
      https://a/
      https://b/
      `
  )
})

for (const row of [
  {in: 'a\tb', want: 'a\tb'},
  {in: 'Work\u00a0', want: 'Work\u00a0'},
  {in: 'Work \t', want: 'Work'},
  {in: '\\ Work\\ ', want: ' Work '},
  {
    in: 'a\\nb',
    want: 'a\nb'
  },
  {in: '\\ ', want: ' '}
] as const)
  test(`diff: a group is renamed exactly ${JSON.stringify(row.want)} once, then matches`, async () => {
    const browser = FakeBrowser.of(tabs`
      https://x/
      w
        https://a/
      `)
    const doc = read(`https://x/\n${row.in}\n  https://a/\n`)
    expect(
      (await apply(doc, browser, await browser.querySnap())).failures
    ).toStrictEqual([])
    const snap = await browser.querySnap()
    expect(snap.groups.map(group => group.title)).toStrictEqual([row.want])
    expect(diff(snap, doc)).toStrictEqual([])
  })

test('diff: random group names are held exactly', () => {
  const rnd = newRandom(1)
  const pick = <T>(vals: readonly T[]): T =>
    vals[Math.floor(rnd() * vals.length)]!
  const pieces = [
    ...['\\', '\t', '\r', '\n', ' ', '\u00a0', '\ufeff', ':', 'n', 'r'],
    ...['pin', 'Work:', 'https://a/', 'data:', 'x']
  ]
  for (let i = 0; i < 20_000; i++) {
    const [first, second] = [0, 1].map(() =>
      Array.from({length: Math.floor(rnd() * 6)}, () => pick(pieces)).join('')
    ) as [string, string]
    const tab = {title: '', pinned: false}
    const snap: Snap = {
      wins: [
        {
          id: 1,
          activeTabID: undefined,
          tabs: [
            {...tab, id: 2, url: 'https://b/', groupID: 4},
            {...tab, id: 3, url: 'https://c/', groupID: 5}
          ]
        }
      ],
      groups: [
        {id: 4, winID: 1, title: first},
        {id: 5, winID: 1, title: second}
      ]
    }
    const text = serialize(merge(undefined, snap, new Map(), new Map()))
    const label = JSON.stringify([first, second, text])
    const doc = read(text)
    expect(
      doc.wins.map(win =>
        win.nodes.map(node =>
          node.type === 'Group' ? [node.name, node.pinned] : node.url
        )
      ),
      label
    ).toStrictEqual([
      [
        [first, false],
        [second, false]
      ]
    ])
    expect(diff(snap, doc), label).toStrictEqual([])
    expect(serialize(merge(doc, snap, new Map(), new Map())), label).toBe(text)
    // the three-way merge reads the same lines as headings.
    expect(
      readUnits(text.split('\n').slice(0, -1)).map(unit => unit.kind),
      label
    ).toStrictEqual([
      ...(first ? ['Heading' as const] : []),
      'Tab',
      'Heading',
      'Tab'
    ])
  }
})

test('reuse: groups whose tabs all changed match by exact name', async () => {
  const browser = FakeBrowser.of(
    tabs`
      a b
        https://a/
      a⇥b
        https://b/
      \ a b
        https://c/
      `
  )
  const idsByName = async (): Promise<[string, number][]> =>
    (await browser.querySnap()).groups
      .map(({title, id}): [string, number] => [title, id])
      .sort()
  const ids = await idsByName()
  await sync(
    browser,
    tabs`
      \ a b
        https://d/
      a⇥b
        https://e/
      a b
        https://f/
      `
  )
  expect(await idsByName()).toStrictEqual(ids)
})

for (const [label, from, to, moves] of [
  [
    'an appended tab',
    tabs`
      https://a/
      https://b/
      https://c/
      `,
    tabs`
      https://a/
      https://b/
      https://c/
      https://d/
      `,
    0
  ],
  [
    'a tab opened first',
    tabs`
      https://a/
      https://b/
      `,
    tabs`
      https://x/
      https://a/
      https://b/
      `,
    0
  ],
  [
    'a closed tab',
    tabs`
      https://a/
      https://b/
      https://c/
      `,
    tabs`
      https://a/
      https://c/
      `,
    0
  ],
  [
    'a pin in place',
    tabs`
      https://a/
      https://b/
      w
        https://d/
      `,
    tabs`
      pin
        https://a/
      https://b/
      w
        https://d/
      `,
    0
  ],
  [
    'a swap',
    tabs`
      https://a/
      https://b/
      `,
    tabs`
      https://b/
      https://a/
      `,
    1
  ],
  [
    'a group moved first',
    tabs`
      https://a/
      https://b/
      w
        https://d/
        https://e/
      `,
    tabs`
      w
        https://d/
        https://e/
      https://a/
      https://b/
      `,
    2
  ],
  [
    'a tab to another window',
    tabs`
      https://a/
      https://b/


      https://c/
      `,
    tabs`
      https://a/


      https://c/
      https://b/
      `,
    1
  ]
] as const)
  test(
    `diff: the confirm counts as moved only tabs that change place: ` +
      `${label}`,
    async () => {
      const browser = FakeBrowser.of(from)
      const snap = await browser.querySnap()
      const doc = read(to)
      expect(countMoves(snap, doc)).toBe(moves)
    }
  )

test('diff: open and close', async () => {
  await sync(
    tabs`
      https://a/
      https://b/
      `,
    tabs`
      https://b/
      https://new/
      `
  )
})

test('diff: pin and unpin', async () => {
  await sync(
    tabs`
      pin
        https://a/
      https://b/
      https://c/
      `,
    tabs`
      pin
        https://c/
      https://a/
      https://b/
      `
  )
})

test('diff: group, ungroup, and regroup', async () => {
  await sync(
    tabs`
      https://a/
      https://b/
      work
        https://c/
        https://d/
      `,
    tabs`
      play
        https://a/
        https://c/
      https://b/
      https://d/
      `
  )
})

test('diff: a group joins and reorders', async () => {
  await sync(
    tabs`
      https://x/
      work
        https://a/
        https://c/
      https://b/
      `,
    tabs`
      work
        https://a/
        https://b/
        https://c/
      https://x/
      `
  )
})

test('diff: an unnamed group gains a name', async () => {
  await sync(
    tabs`
      https://x/

        https://a/
      `,
    tabs`
      https://x/
      work
        https://a/
      `
  )
})

test('diff: a new window seeded by moving an existing tab', async () => {
  const browser = FakeBrowser.of(tabs`
    https://a/
    https://b/
    `)
  const ops = diff(
    await browser.querySnap(),
    read(tabs`
      https://a/

      https://b/
      `)
  )
  expect(ops[0]).toMatchObject({type: 'CreateWin', seed: {type: 'Move'}})
  await sync(
    browser,
    tabs`
      https://a/

      https://b/
      `
  )
})

test('diff: duplicate URLs', async () => {
  await sync(
    tabs`
      https://a/
      https://a/
      https://b/

      https://a/
      `,
    tabs`
      https://a/

      https://a/
      https://b/
      https://a/
      https://a/
      `
  )
})

test('diff: a title edited by hand gives no ops', async () => {
  const browser = FakeBrowser.of(tabs`
    https://a/ A
    https://b/ B
    `)
  expect(
    diff(
      await browser.querySnap(),
      read(tabs`
        https://a/ edited
        https://b/
        `)
    )
  ).toStrictEqual([])
})

test('diff: reuses the startup new tab window', async () => {
  const browser = FakeBrowser.of('chrome://newtab/\n')
  const winID = browser.wins[0]!.id
  await sync(
    browser,
    tabs`
      https://a/
      https://b/
      `
  )
  expect(browser.wins.map(win => win.id)).toStrictEqual([winID])
})

test('diff: an empty file reduces the browser to one new tab', async () => {
  const browser = FakeBrowser.of(tabs`
    https://a/
    https://b/

    https://c/
    `)
  await apply(read(''), browser, await browser.querySnap())
  expect(browser.wins.map(win => win.tabs.map(tab => tab.url))).toStrictEqual([
    ['chrome://newtab/']
  ])
})

test(
  'diff: an empty file read while the browser holds one new tab gives no ' +
    'ops',
  async () => {
    for (const url of [
      'edge://newtab/',
      'about:blank',
      'chrome://new-tab-page/'
    ]) {
      const browser = FakeBrowser.of(`${url}\n`)
      expect(diff(await browser.querySnap(), read(''))).toStrictEqual([])
    }
  }
)

test('diff: opening counts tabs and windows', async () => {
  const browser = FakeBrowser.of('https://a/\n')
  const opening = readOpening(
    await browser.querySnap(),
    read(tabs`
      https://a/
      https://b/

      https://c/
      https://d/
      `)
  )
  expect({
    tabs: opening.tabs.map(tab => tab.url),
    wins: opening.wins.length
  }).toStrictEqual({
    tabs: ['https://b/', 'https://c/', 'https://d/'],
    wins: 1
  })
})

test(
  'diff: opening marks a new window of only new tabs blank, and skips tabs ' +
    'the browser has',
  async () => {
    const browser = FakeBrowser.of(tabs`
      https://a/

      https://b/
      `)
    const opening = readOpening(
      await browser.querySnap(),
      read(tabs`
        https://b/

        https://a/

        chrome://newtab/
        `)
    )
    expect({
      tabs: opening.tabs.length,
      wins: opening.wins
    }).toStrictEqual({
      tabs: 1,
      wins: [{position: 3, tabs: 1, blank: true}]
    })
  }
)

test('diff: closing marks a window of only new tabs blank', async () => {
  const browser = FakeBrowser.of(tabs`
    https://a/

    chrome://newtab/
    `)
  expect(
    readClosing(await browser.querySnap(), read('https://a/\n')).wins
  ).toStrictEqual([{position: 2, tabs: 1, blank: true}])
})

test('diff: closing counts tabs and windows', async () => {
  const browser = FakeBrowser.of(tabs`
    https://a/
    https://b/

    https://c/
    `)
  const closing = readClosing(await browser.querySnap(), read('https://a/\n'))
  expect({
    tabs: closing.tabs.map(tab => tab.url),
    wins: closing.wins.length
  }).toStrictEqual({
    tabs: ['https://b/', 'https://c/'],
    wins: 1
  })
})

test('diff: a big shuffle converges', async () => {
  await sync(
    tabs`
      pin
        https://p/
      https://a/
      work
        https://b/
        https://c/

        https://d/

      https://e/
      play
        https://f/
      `,
    tabs`
      https://f/
      play
        https://c/
        https://e/


        https://b/
      work
        https://a/
        https://d/
      pin
        https://g/

      pin
        https://p/
        https://h/
      `
  )
})

for (const row of [
  {name: 'nothing', snap: newTabSnap({}, 'G'), want: true},
  {name: 'a title', snap: newTabSnap({title: 'B'}, 'G'), want: true},
  {name: 'a URL', snap: newTabSnap({url: 'https://b/'}, 'G'), want: false},
  {name: 'a pin', snap: newTabSnap({pinned: true}, 'G'), want: false},
  {name: "a tab's group", snap: newTabSnap({groupID: -1}, 'G'), want: false},
  {name: 'another tab', snap: newTabSnap({id: 4}, 'G'), want: false},
  {name: 'a group name', snap: newTabSnap({}, 'H'), want: false}
])
  test(`isSameTabs(): ${row.name} differing is ${row.want ? 'the same' : 'a change'}`, () =>
    expect(isSameTabs(newTabSnap({}, 'G'), row.snap)).toBe(row.want))

function read(text: string): Doc {
  const result = parse(text)
  if (result.type === 'Failed')
    throw Error(`test file doesn't parse: ${JSON.stringify(result.errors)}`)
  return result
}

/**
 * applies the file to the browser and checks that the browser then reads as
 * the file, apart from titles, that no matched tab or group was closed or
 * recreated, and that a second diff is empty.
 */
async function sync(from: string | FakeBrowser, to: string): Promise<void> {
  const browser = typeof from === 'string' ? FakeBrowser.of(from) : from
  const doc = read(to)
  const before = await browser.querySnap()
  const matching = match(doc, before)
  expect(
    (await apply(doc, browser, await browser.querySnap())).failures
  ).toStrictEqual([])
  const after = await browser.querySnap()
  const written = merge(doc, after, new Map(), new Map())
  expect(untitled(written)).toBe(untitled(doc))
  const closed = new Set(browser.closed)
  expect(
    [...matching.tabs.values()].filter(tab => closed.has(tab.id))
  ).toStrictEqual([])
  const groupIDs = new Set(after.groups.map(group => group.id))
  expect(
    [...matching.groups.values()]
      .filter(group => !groupIDs.has(group.id))
      .map(group => group.title)
  ).toStrictEqual([])
  expect(diff(after, doc)).toStrictEqual([])
  expectReuse(before, after, doc, browser.closed)
}

/**
 * no window, tab, or tab group that could be reused is closed and replaced: each
 * URL closes and opens only its surplus, and nothing is created where one
 * holding a closed tab went away.
 */
function expectReuse(
  before: Readonly<Snap>,
  after: Readonly<Snap>,
  doc: Readonly<Doc>,
  closedIDs: readonly number[]
): void {
  const key = (url: string): string => (isNewTab(url) ? 'newtab' : url)
  const beforeTabs = before.wins.flatMap(win => win.tabs)
  const afterTabs = after.wins.flatMap(win => win.tabs)
  const beforeIDs = new Set(beforeTabs.map(tab => tab.id))
  const afterIDs = new Set(afterTabs.map(tab => tab.id))
  const closed = beforeTabs.filter(tab => closedIDs.includes(tab.id))
  const opened = afterTabs.filter(tab => !beforeIDs.has(tab.id))
  const count = (urls: readonly string[]): Map<string, number> =>
    urls.reduce(
      (counts, url) => counts.set(key(url), (counts.get(key(url)) ?? 0) + 1),
      new Map<string, number>()
    )
  const had = count(beforeTabs.map(tab => tab.url))
  const wants = count(doc.wins.flatMap(tabsOf).map(tab => tab.url))
  const surplus = (
    from: Map<string, number>,
    to: Map<string, number>
  ): string[] =>
    [...from]
      .flatMap(([url, num]) =>
        Array<string>(Math.max(0, num - (to.get(url) ?? 0))).fill(url)
      )
      .sort()
  expect(closed.map(tab => key(tab.url)).sort()).toStrictEqual(
    surplus(had, wants)
  )
  expect(opened.map(tab => key(tab.url)).sort()).toStrictEqual(
    surplus(wants, had)
  )

  const lostTab = (ids: readonly number[]): boolean =>
    ids.some(id => closedIDs.includes(id) && !afterIDs.has(id))
  const groupTabs = (groupID: number): number[] =>
    beforeTabs.filter(tab => tab.groupID === groupID).map(tab => tab.id)
  const afterGroupIDs = new Set(after.groups.map(group => group.id))
  const beforeGroupIDs = new Set(before.groups.map(group => group.id))
  const reusableGroupLost = before.groups.filter(
    group => !afterGroupIDs.has(group.id) && lostTab(groupTabs(group.id))
  )
  const createdGroups = after.groups.filter(
    group => !beforeGroupIDs.has(group.id)
  )
  expect(
    createdGroups.filter(group =>
      reusableGroupLost.some(lost => lost.winID === group.winID)
    )
  ).toStrictEqual([])
  const afterWinIDs = new Set(after.wins.map(win => win.id))
  const beforeWinIDs = new Set(before.wins.map(win => win.id))
  // a closed tab holds its window only if no kept tab of its group carries
  // the group, and it, away first.
  const keptGroupIDs = new Set(
    beforeTabs.filter(tab => afterIDs.has(tab.id)).map(tab => tab.groupID)
  )
  const reusableWinLost = before.wins.some(
    win =>
      !afterWinIDs.has(win.id) &&
      lostTab(
        win.tabs
          .filter(
            tab => tab.groupID === noGroupID || !keptGroupIDs.has(tab.groupID)
          )
          .map(tab => tab.id)
      )
  )
  const createdWins = after.wins.filter(win => !beforeWinIDs.has(win.id))
  if (reusableWinLost) expect(createdWins).toStrictEqual([])
}

/** the reading without titles, and with every new tab URL alike. */
function untitled(doc: Readonly<Doc>): string {
  return fmtReading(doc).replace(
    /^( *tab )"(?:[^"\\]|\\.)*" (\S+)$/gm,
    (_, tab: string, url: string) =>
      `${tab}"" ${isNewTab(url) ? 'newtab' : url}`
  )
}

test('diff: random files converge from random browsers', async () => {
  const rnd = newRandom(1)
  for (let i = 0; i < 500; i++) {
    const from = randomText(rnd)
    const to = randomText(rnd)
    try {
      await sync(from, to)
    } catch (err) {
      throw Error(
        `case ${i}: ${JSON.stringify(from)} → ${JSON.stringify(to)}`,
        {
          cause: err
        }
      )
    }
  }
})

/** a seeded PRNG (mulberry32), so failures reproduce. */
function newRandom(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d_2b_79_f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  }
}

/**
 * group names for random browsers: plain, unnamed, and ones a file must
 * escape, eg a name that reads as the pinned group or a tab.
 */
const names: readonly string[] = [
  'work',
  'play',
  '',
  'pin',
  'Pin',
  'https://x/ y',
  'Todo: later',
  'a\tb',
  ' edge\u00a0',
  ' edge ',
  'a\r\nb',
  ' ',
  'w\\'
]

/** a valid file, written by merge from a random browser. */
function randomText(rnd: () => number): string {
  const pick = (n: number): number => Math.floor(rnd() * n)
  const urls = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map(
    host => `https://${host}/`
  )
  let tabID = 1
  let groupID = 1000
  const wins: Snap['wins'][number][] = []
  const groups: Snap['groups'][number][] = []
  for (let w = 0; w < 1 + pick(3); w++) {
    const winID = w + 1
    const tabs: Snap['wins'][number]['tabs'][number][] = []
    const add = (pinned: boolean, group: number): void => {
      tabs.push({
        id: tabID++,
        url: urls[pick(urls.length)]!,
        title: '',
        pinned,
        groupID: group
      })
    }
    for (let p = pick(3) - 1; p > 0; p--) add(true, -1)
    for (let n = 0; n < 1 + pick(4); n++) {
      if (pick(2)) {
        add(false, -1)
        continue
      }
      const id = groupID++
      groups.push({id: id, winID, title: names[pick(names.length)]!})
      for (let t = 0; t < 1 + pick(3); t++) add(false, id)
    }
    wins.push({id: winID, tabs, activeTabID: undefined})
  }
  return serialize(merge(undefined, {wins, groups}, new Map(), new Map()))
}

test(
  'diff: a new tab is opened with no URL, ' +
    'so the browser shows its own page',
  async () => {
    const browser = FakeBrowser.of('https://a/\n')
    const created: (string | undefined)[] = []
    const createTab = browser.createTab.bind(browser)
    browser.createTab = async (winID, url) => {
      created.push(url)
      return await createTab(winID, url)
    }
    expect(
      (
        await apply(
          read(tabs`
            https://a/
            about:blank
            edge://newtab/
            https://b/
            `),
          browser,
          await browser.querySnap()
        )
      ).failures
    ).toStrictEqual([])
    expect(created).toStrictEqual([undefined, undefined, 'https://b/'])
    expect(browser.wins[0]!.tabs.map(tab => tab.url)).toStrictEqual([
      'https://a/',
      'chrome://newtab/',
      'chrome://newtab/',
      'https://b/'
    ])
  }
)

test('diff: a file of a lone pinned new tab pins a new tab', async () => {
  await sync(
    'https://a/\n',
    tabs`
      pin
        about:blank
      `
  )
})

// reuse: a window, tab, or tab group that can be matched is never closed and
// recreated (readme: .tabs ↔ Browser Sync). sync() also checks the counts.

test('reuse: a tab moved to another window keeps its ID', async () => {
  const browser = FakeBrowser.of(tabs`
    https://a/
    https://b/

    https://c/
    `)
  const ids = tabIDs(browser)
  await sync(
    browser,
    tabs`
      https://a/

      https://c/
      https://b/
      `
  )
  expect(tabIDs(browser)).toStrictEqual(ids)
})

test(
  'reuse: a tab moved into, out of, ' + 'and between groups keeps its ID',
  async () => {
    const browser = FakeBrowser.of(
      tabs`
        https://a/
        work
          https://b/
          https://c/
        play
          https://d/
        `
    )
    const ids = tabIDs(browser)
    await sync(
      browser,
      tabs`
        work
          https://a/
          https://c/
        https://b/
        play
          https://d/
        `
    )
    await sync(
      browser,
      tabs`
        work
          https://a/
        play
          https://d/
          https://c/
        https://b/
        `
    )
    expect(tabIDs(browser)).toStrictEqual(ids)
  }
)

test('reuse: pinning and unpinning keep the tab', async () => {
  const browser = FakeBrowser.of(tabs`
    pin
      https://a/
    https://b/
    `)
  const ids = tabIDs(browser)
  await sync(
    browser,
    tabs`
      pin
        https://b/
      https://a/
      `
  )
  expect(tabIDs(browser)).toStrictEqual(ids)
})

test(
  'reuse: duplicate URLs keep the nearest copies and close or open only ' +
    'the surplus',
  async () => {
    const browser = FakeBrowser.of(
      tabs`
        https://a/
        https://a/
        https://a/

        https://a/
        `
    )
    const [first, second, , other] = browser.wins.flatMap(win =>
      win.tabs.map(tab => tab.id)
    )
    await sync(
      browser,
      tabs`
        https://a/
        https://a/

        https://a/
        https://a/
        `
    )
    const [kept, opened] = browser.wins.map(win => win.tabs.map(tab => tab.id))
    expect(kept).toStrictEqual([first!, second!])
    expect(opened?.[0]).toBe(other)
    expect(opened?.length).toBe(2)
  }
)

test(
  'reuse: URLs that normalize the ' + 'same, and every new tab URL, match',
  async () => {
    const browser = FakeBrowser.of(tabs`
      https://a.example/
      about:blank
      `)
    const ids = tabIDs(browser)
    await sync(
      browser,
      tabs`
        HTTPS://A.EXAMPLE
        chrome://newtab/
        `
    )
    expect(Object.values(tabIDs(browser)).sort()).toStrictEqual(
      Object.values(ids).sort()
    )
  }
)

test(
  'reuse: a group renamed, made unnamed, ' + 'and named again keeps its ID',
  async () => {
    const browser = FakeBrowser.of(tabs`
      work
        https://a/
        https://b/
      `)
    const groupIDs = [...browser.groups.keys()]
    for (const text of [
      tabs`
        play
          https://a/
          https://b/
        `,
      tabs`
          https://a/
          https://b/
        `,
      tabs`
        work
          https://a/
          https://b/
        `
    ]) {
      await sync(browser, text)
      expect([...browser.groups.keys()]).toStrictEqual(groupIDs)
    }
  }
)

test('reuse: a group moved to another window keeps its ID', async () => {
  const browser = FakeBrowser.of(
    tabs`
      https://x/
      work
        https://a/

      https://y/
      `
  )
  const groupIDs = [...browser.groups.keys()]
  await sync(
    browser,
    tabs`
      https://x/

      https://y/
      work
        https://a/
      `
  )
  expect([...browser.groups.keys()]).toStrictEqual(groupIDs)
})

test(
  'reuse: a group whose tabs all changed ' + 'keeps its ID, matched by name',
  async () => {
    const browser = FakeBrowser.of(
      tabs`
        play
          https://p/
        work
          https://a/
          https://b/
        `
    )
    const workID = [...browser.groups].find(
      ([, group]) => group.title === 'work'
    )![0]
    await sync(
      browser,
      tabs`
        play
          https://p/
        work
          https://c/
          https://d/
        `
    )
    expect(browser.groups.has(workID)).toBe(true)
  }
)

test(
  'reuse: a group whose tabs and name all changed keeps its ID, matched by ' +
    'order',
  async () => {
    const browser = FakeBrowser.of(tabs`
      work
        https://a/
        https://b/
      `)
    const groupIDs = [...browser.groups.keys()]
    await sync(
      browser,
      tabs`
        play
          https://c/
        `
    )
    expect([...browser.groups.keys()]).toStrictEqual(groupIDs)
  }
)

test(
  'reuse: a group whose tabs all left for other groups goes, as Chromium ' +
    'removes it once empty',
  async () => {
    const browser = FakeBrowser.of(tabs`
      work
        https://a/
      play
        https://b/
      `)
    const [workID, playID] = [...browser.groups.keys()]
    await sync(
      browser,
      tabs`
        play
          https://b/
          https://a/
        work
          https://c/
        `
    )
    expect(browser.groups.has(playID!)).toBe(true)
    expect(browser.groups.has(workID!)).toBe(false)
  }
)

test('reuse: a window whose tabs all changed is kept', async () => {
  const browser = FakeBrowser.of(tabs`
    https://a/

    https://b/
    https://c/
    `)
  const winIDs = browser.wins.map(win => win.id)
  await sync(
    browser,
    tabs`
      https://a/

      https://d/
      https://e/
      `
  )
  expect(browser.wins.map(win => win.id)).toStrictEqual(winIDs)
})

test(
  'reuse: a window whose tabs move ' + 'elsewhere is not counted as closing',
  async () => {
    const browser = FakeBrowser.of(tabs`
      https://a/

      https://b/
      https://c/
      `)
    const closing = readClosing(
      await browser.querySnap(),
      read(tabs`
        https://a/
        https://b/
        https://c/
        `)
    )
    expect(closing).toStrictEqual({tabs: [], wins: []})
  }
)

test(
  'reuse: a window whose every tab closes is not closing when the file ' +
    'keeps it for another',
  async () => {
    const browser = FakeBrowser.of(tabs`
      https://a/

      https://b/
      https://c/
      `)
    const closing = readClosing(
      await browser.querySnap(),
      read(tabs`
        https://a/

        https://d/
        `)
    )
    expect({
      tabs: closing.tabs.map(tab => tab.url),
      wins: closing.wins.length
    }).toStrictEqual({
      tabs: ['https://b/', 'https://c/'],
      wins: 0 // the ops reuse it for d, so the window stays.
    })
  }
)

/** each URL's tab ID. */
function tabIDs(browser: FakeBrowser): {[url: string]: number} {
  return Object.fromEntries(
    browser.wins.flatMap(win => win.tabs.map(tab => [tab.url, tab.id]))
  )
}

function newTabSnap(change: Readonly<Partial<TabSnap>>, title: string): Snap {
  return {
    wins: [
      {
        id: 2,
        tabs: [
          {
            id: 1,
            url: 'https://a/',
            title: 'A',
            pinned: false,
            groupID: 3,
            ...change
          }
        ],
        activeTabID: undefined
      }
    ],
    groups: [{id: 3, winID: 2, title}]
  }
}
