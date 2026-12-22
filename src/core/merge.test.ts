import {expect, test} from 'bun:test'
import {tabs} from '../test/examples.ts'
import {FakeBrowser} from '../test/fake-browser.ts'
import {diff} from './diff.ts'
import type {Session} from './merge.ts'
import {forgetStaleTabs, merge, readSession} from './merge.ts'
import type {Doc, Snap} from './model.ts'
import {parse} from './parse.ts'
import {serialize} from './serialize.ts'
import {parseURL} from './url.ts'

test(
  'writing: unchanged nodes: keep ' + 'their raw lines, comments included',
  async () => {
    const text = tabs`
      PIN
      ⇥https://a/   A
      ⇥⇥ odd comment ␣
      https://b/⇥B
      ⇥note


      ⇥https://c/ C
      `
    expect(await write(text, text)).toBe(text)
  }
)

test(
  'writing: indents: use the more ' + 'common level, two spaces on a tie',
  async () => {
    expect(
      await write(
        tabs`
          w
          ⇥https://a/ A
          ⇥  odd comment
          x
          ⇥https://b/ B
          https://c/ C
            ok
          `,
        tabs`
          w
            https://a/ A
          x
            https://b/ B
          https://c/ C
          `
      )
    ).toBe(
      tabs`
        w
        ⇥https://a/ A
        ⇥⇥odd comment
        x
        ⇥https://b/ B
        https://c/ C
        ⇥ok
        `
    )
    expect(
      await write(
        tabs`
          w
          ⇥https://a/ A
            https://b/ B
          `,
        tabs`
          w
            https://a/ A
            https://b/ B
          `
      )
    ).toBe(tabs`
      w
        https://a/ A
        https://b/ B
      `)
  }
)

test(
  'writing: line endings: use the ' + 'detected ending, LF on a tie',
  async () => {
    expect(
      await write(
        'https://a/ A\r\nhttps://b/ B\r\n',
        tabs`
          https://a/ A
          https://new/ N
          `
      )
    ).toBe('https://a/ A\r\nhttps://new/ N\r\n')
    expect(
      await write(
        'https://a/ A\r\nhttps://b/ B\n',
        tabs`
          https://new/ N
          https://a/ A
          `
      )
    ).toBe(tabs`
      https://new/ N
      https://a/ A
      `)
  }
)

test(
  'writing: line endings: a missing final newline stays missing; a new ' +
    'file ends with LF',
  async () => {
    expect(
      await write(
        'https://a/ A',
        tabs`
          https://a/ A
          https://b/ B
          `
      )
    ).toBe(
      tabs`
        https://a/ A
        https://b/ B␄
        `
    )
    expect(await write(undefined, 'https://a/ A\n')).toBe('https://a/ A\n')
  }
)

test(
  'writing: blank lines: leading and ' + 'trailing blank lines are dropped',
  async () => {
    expect(
      await write(
        tabs`


          https://a/ A


          `,
        'https://a/ A\n'
      )
    ).toBe('https://a/ A\n')
  }
)

for (const row of [
  {in: 'a\nb', want: 'a\\nb'},
  {in: 'a\r\nb', want: 'a\\r\\nb'},
  {in: 'a\tb  c', want: 'a\tb  c'},
  {in: ' \n a\t', want: 'a'},
  // only line endings are escaped, so a title with a backslash stays as is.
  {in: 'C:\\new', want: 'C:\\new'}
] as const)
  test(`writing: title escapes: ${JSON.stringify(row.in)} is written, then its line is kept`, () => {
    const snap = snapOf([[{url: 'https://a/', title: row.in}]], [])
    const text = serialize(merge(undefined, snap, new Map(), new Map()))
    expect(text).toBe(`https://a/ ${row.want}\n`)
    // spacing the merge wouldn't write itself.
    const kept = text.replace(' ', '   ')
    expect(serialize(merge(read(kept), snap, new Map(), new Map()))).toBe(kept)
  })

test('writing: group escapes: a URL past the first word is bare', async () => {
  const browser = FakeBrowser.of(tabs`
    Docs https://x.example/
      https://a/ A
    `)
  expect(await write(undefined, browser)).toBe(
    tabs`
      Docs https://x.example/
        https://a/ A
      `
  )
})

test(
  'writing: titles: a title edited by ' + "hand is replaced by the browser's",
  async () => {
    expect(await write('https://a/ edited\n', 'https://a/ A\n')).toBe(
      'https://a/ A\n'
    )
  }
)

test(
  'writing: titles: a browser title ' + "change rewrites only that tab's line",
  async () => {
    expect(
      await write(
        tabs`
          https://a/⇥A
          https://b/   B
          `,
        tabs`
          https://a/ A2
          https://b/ B
          `
      )
    ).toBe(tabs`
      https://a/ A2
      https://b/   B
      `)
  }
)

test('writing: titles: a tab with none keeps its line as written', async () => {
  const text = tabs`
    w
      https://a/ ⇥ My Notes␣
    https://b/
    `
  expect(
    await write(
      text,
      tabs`
        w
          https://a/
        https://b/
        `
    )
  ).toBe(text)
  // even as the tab moves to another indent.
  expect(
    await write(
      text,
      tabs`
        https://a/
        https://b/
        `
    )
  ).toBe(
    tabs`
      https://a/ ⇥ My Notes␣
      https://b/
      `
  )
})

test("writing: titles: a tab at another URL doesn't keep the old one's", async () => {
  expect(await write('https://a/ A\n', 'https://b/\n')).toBe('https://b/\n')
})

test(
  'writing: tab form: a URL, one ' + 'space, and the title, or a bare URL',
  async () => {
    expect(
      await write(
        undefined,
        tabs`
          https://a/ A b
          https://b/
          `
      )
    ).toBe(
      tabs`
        https://a/ A b
        https://b/
        `
    )
  }
)

test(
  'writing: URL form: data: URL spaces are written as %20, and the next ' +
    'diff sees no change',
  () => {
    const snap = snapOf(
      [
        [
          {url: parseURL('data:text/plain,hi there')!, title: 'D'},
          {url: 'tel:123', title: 'T'}
        ]
      ],
      []
    )
    const text = serialize(merge(undefined, snap, new Map(), new Map()))
    expect(text).toBe(tabs`
      data:text/plain,hi%20there D
      tel:123 T
      `)
    expect(diff(snap, read(text))).toStrictEqual([])
  }
)

test('writing: empty group names: only an empty name is unnamed', () => {
  const snap = snapOf(
    [
      [
        {url: 'https://a/', title: 'A'},
        {url: 'https://b/', title: 'B', groupID: 7},
        {url: 'https://c/', title: 'C', groupID: 8}
      ]
    ],
    [
      [7, ''],
      [8, '  ']
    ]
  )
  expect(serialize(merge(undefined, snap, new Map(), new Map()))).toBe(
    tabs`
      https://a/ A

        https://b/ B
      \ \␣
        https://c/ C
      `
  )
})

test('writing: pin heading: keeps its casing', async () => {
  expect(
    await write(
      tabs`
        PIN
          https://a/ A
        `,
      tabs`
        pin
          https://a/ A
          https://b/ B
        `
    )
  ).toBe(tabs`
    PIN
      https://a/ A
      https://b/ B
    `)
})

test('writing: pin heading: a new one is written pin', async () => {
  expect(
    await write(
      'https://a/ A\n',
      tabs`
        Pin
          https://a/ A
        `
    )
  ).toBe(
    tabs`
      pin
        https://a/ A
      `
  )
})

test("writing: indents: a new level uses the file's unit", async () => {
  expect(
    await write(
      tabs`
        https://a/ A
        ⇥note
        `,
      tabs`
        https://a/ A
        work
          https://b/ B
        `
    )
  ).toBe(tabs`
    https://a/ A
    ⇥note
    work
    ⇥https://b/ B
    `)
  expect(
    await write(
      'https://a/ A\n',
      tabs`
        work
        ⇥https://a/ A
        `
    )
  ).toBe(
    tabs`
      work
        https://a/ A
      `
  )
})

test(
  'writing: indents: comments are re-indented when a tab moves into or out ' +
    'of a group',
  async () => {
    expect(
      await write(
        tabs`
          https://a/ A
            note
              deeper
          `,
        tabs`
          work
            https://a/ A
          `
      )
    ).toBe(tabs`
      work
        https://a/ A
          note
            deeper
      `)
    expect(
      await write(
        tabs`
          work
            https://a/ A
              note
          `,
        'https://a/ A\n'
      )
    ).toBe(tabs`
      https://a/ A
        note
      `)
  }
)

test(
  'writing: separators: kept, and ' + 'one blank line for a new window',
  async () => {
    expect(
      await write(
        tabs`
          https://a/ A



          https://b/ B
          `,
        tabs`
          https://a/ A

          https://b/ B

          https://c/ C
          `
      )
    ).toBe(tabs`
      https://a/ A



      https://b/ B

      https://c/ C
      `)
  }
)

test(
  'writing: separators: a window starting with an unnamed group gets at ' +
    'least two',
  () => {
    const snap = snapOf(
      [
        [{url: 'https://a/', title: 'A'}],
        [{url: 'https://b/', title: 'B', groupID: 7}]
      ],
      [[7, '']]
    )
    expect(serialize(merge(undefined, snap, new Map(), new Map()))).toBe(
      tabs`
        https://a/ A


          https://b/ B
        `
    )
  }
)

test(
  'writing: separators: a first window starting with an unnamed group ' +
    'opens with an indented line',
  () => {
    const snap = snapOf(
      [
        [
          {url: 'https://a/', title: 'A', groupID: 7},
          {url: 'https://b/', title: 'B'}
        ]
      ],
      [[7, '']]
    )
    expect(serialize(merge(undefined, snap, new Map(), new Map()))).toBe(
      tabs`
          https://a/ A
        https://b/ B
        `
    )
  }
)

test(
  'writing: empty file: one window ' + 'with one new tab is written empty',
  async () => {
    for (const url of [
      'chrome://newtab/',
      'chrome://new-tab-page/',
      'about:blank',
      'edge://newtab/',
      'brave://newtab/'
    ])
      expect(await write('https://a/ A\n', `${url} New Tab\n`)).toBe('')
  }
)

test('writing: empty file: not with a comment or a second tab', async () => {
  expect(
    await write(
      tabs`
        chrome://newtab/
          note
        `,
      'chrome://newtab/\n'
    )
  ).toBe(
    tabs`
      chrome://newtab/
        note
      `
  )
  expect(
    await write(
      undefined,
      tabs`
        chrome://newtab/
        https://a/
        `
    )
  ).toBe(
    tabs`
      chrome://newtab/
      https://a/
      `
  )
})

test(
  'writing: group escapes: names that would misread are escaped and read ' +
    'back the same',
  () => {
    const names = [
      'Work:',
      'Todo: later',
      'File: taxes',
      'Todo:later',
      'localhost:3000',
      'C:\\dev',
      'https://x.example/ notes',
      'Pin',
      'a\\b',
      'plain name',
      'a\tb  c',
      'a\nb\r\nc',
      'a\\nb',
      ' Work ',
      '\tWork\\ ',
      '  ',
      ' ',
      '\n',
      '\ufeffWork\u00a0',
      ' pin',
      'Work: ',
      'Work:\n'
    ]
    const snap = snapOf(
      [
        names.map((_, i) => ({
          url: `https://${i}/`,
          title: '',
          groupID: i + 10
        }))
      ],
      names.map((name, i) => [i + 10, name])
    )
    const text = serialize(merge(undefined, snap, new Map(), new Map()))
    expect(text.split('\n').filter(ln => !ln.startsWith(' '))).toStrictEqual([
      'Work:',
      'Todo: later',
      'File: taxes',
      'Todo\\:later',
      'localhost\\:3000',
      'C\\:\\\\dev',
      'https\\://x.example/ notes',
      '\\Pin',
      'a\\\\b',
      'plain name',
      'a\tb  c',
      'a\\nb\\r\\nc',
      'a\\\\nb',
      '\\ Work\\ ',
      '\\\tWork\\\\\\ ',
      '\\ \\ ',
      '\\ ',
      '\\n',
      '\\\ufeffWork\\\u00a0',
      '\\ pin',
      'Work\\:\\ ',
      'Work\\:\\n',
      ''
    ])
    const doc = read(text)
    expect(
      doc.wins[0]!.nodes.map(node =>
        node.type === 'Group' ? [node.name, node.pinned] : []
      )
    ).toStrictEqual(names.map(name => [name, false]))
  }
)

test('writing: comment escapes: only where a comment would read as a tab', () => {
  const comments = [
    'https://ref/ see',
    '  https://deep/',
    'hello:',
    'example.com',
    'TODO: x',
    '\\https://old/',
    '\\ old'
  ]
  const snap = snapOf(
    [
      [
        {url: 'https://a/', title: ''},
        {url: 'data:', title: 'data: page'},
        {url: 'https://b/', title: ''},
        {url: 'https://c/', title: '', groupID: 9},
        {url: 'work:', title: '', groupID: 9},
        {url: 'https://d/', title: ''}
      ]
    ],
    [[9, 'Work:']]
  )
  const text = serialize(
    merge(
      undefined,
      snap,
      new Map(
        snap.wins[0]!.tabs.map(tab => [
          tab.id,
          comments.map(text => ({line: {indent: '  ', text}, text}))
        ])
      ),
      new Map()
    )
  )
  const escaped = [
    '\\https://ref/ see',
    '  \\https://deep/',
    '\\hello:',
    'example.com',
    'TODO: x',
    '\\https://old/',
    '\\ old'
  ]
  const want = (indent: string, url: string, texts: string[]): string[] => [
    indent + url,
    ...texts.map(text => `${indent}  ${text}`)
  ]
  expect(text.split('\n')).toStrictEqual([
    ...want('', 'https://a/', comments),
    ...want('', 'data:', escaped),
    ...want('', 'https://b/', comments),
    'Work:',
    ...want('  ', 'https://c/', comments),
    ...want('  ', 'work:', escaped),
    ...want('', 'https://d/', comments),
    ''
  ])
  const doc = read(text)
  expect(serialize(merge(doc, snap, new Map(), new Map()))).toBe(text)
})

test('writing: group escapes: one no longer needed is kept', async () => {
  expect(
    await write(
      tabs`
        Work\: Q3
          https://a/ A
        `,
      tabs`
        Work: Q3
          https://a/ A2
        `
    )
  ).toBe(tabs`
    Work\: Q3
      https://a/ A2
    `)
})

test(
  'writing: group escapes: an ordinary group named pin that becomes first ' +
    'is escaped',
  () => {
    const snap = snapOf(
      [[{url: 'https://b/', title: 'B', groupID: 7}]],
      [[7, 'pin']]
    )
    const prev = read(tabs`
      https://a/ A
      pin
        https://b/ B
      `)
    expect(serialize(merge(prev, snap, new Map(), new Map()))).toBe(
      tabs`
        \pin
          https://b/ B
        `
    )
  }
)

test(
  'comments: follow a tab ID across ' + 'a move, a regroup, and a pin',
  async () => {
    const browser = FakeBrowser.of(
      tabs`
        https://a/ A
        https://b/ B
        work
          https://c/ C
        `
    )
    const prev = read(
      tabs`
        https://a/ A
          on a
        https://b/ B
          on b
        work
          https://c/ C
            on c
        `
    )
    const session = readSession(prev, await browser.querySnap(), new Map())
    const [a, b, c] = browser.wins[0]!.tabs.map(tab => tab.id)
    await browser.moveTab(a!, browser.wins[0]!.id, 3)
    await browser.group([b!], undefined, browser.wins[0]!.id)
    await browser.setPinned(c!, true)
    // navigating changes the URL, so only the ID can carry the comment.
    browser.wins[0]!.tabs = browser.wins[0]!.tabs.map(tab =>
      tab.id === a ? {...tab, url: 'https://a2/'} : tab
    )
    expect(await write(prev, browser, session)).toBe(
      tabs`
        pin
          https://c/ C
            on c

          https://b/ B
            on b
        https://a2/ A
          on a
        `
    )
  }
)

test('comments: remember the URL of each tab matched to the file', async () => {
  const browser = FakeBrowser.of(tabs`
    https://a/ A
    https://b/ B
    `)
  const doc = read(tabs`
    https://a/ A
      on a
    `)
  const session = readSession(doc, await browser.querySnap(), new Map())
  const a = browser.wins[0]!.tabs[0]!.id
  expect(session.urlsByTabID).toStrictEqual(new Map([[a, 'https://a/']]))
})

test(
  'comments: forget a saved tab ID now showing another URL, or gone, but ' +
    'not one moved between new-tab URLs',
  () => {
    // tab IDs 100 to 102.
    const snap = snapOf(
      [
        [
          {url: 'https://a/', title: 'A'},
          {url: 'https://other/', title: 'Other'},
          {url: 'chrome://new-tab-page/', title: 'New Tab'}
        ]
      ],
      []
    )
    const urlsByTabID = new Map([
      [100, 'https://a/'],
      [101, 'https://b/'],
      [102, 'chrome://newtab/'],
      [103, 'https://c/']
    ])
    const note = [{line: {indent: '  ', text: 'note'}, text: 'note'}]
    const kept = forgetStaleTabs(
      {
        commentsByTabID: new Map([...urlsByTabID.keys()].map(id => [id, note])),
        urlsByTabID
      },
      snap
    )
    expect([...kept.commentsByTabID.keys()]).toStrictEqual([100, 102])
    expect([...kept.urlsByTabID.keys()]).toStrictEqual([100, 102])
  }
)

test(
  'comments: re-attach by URL after a ' + 'restart, including duplicate URLs',
  async () => {
    const prev = tabs`
      https://a/ A
        first
      https://a/ A
        second
      https://b/ B
      `
    expect(
      await write(
        prev,
        tabs`
          https://a/ A
          https://b/ B
          https://a/ A
          `
      )
    ).toBe(tabs`
      https://a/ A
        first
      https://b/ B
      https://a/ A
        second
      `)
  }
)

function read(text: string): Doc {
  const result = parse(text)
  if (result.type === 'Failed')
    throw Error(`test file doesn't parse: ${JSON.stringify(result.errors)}`)
  return result
}

/**
 * the file written over prev for a browser holding the windows of a `.tabs`
 * text.
 */
async function write(
  prev: string | Readonly<Doc> | undefined,
  browser: string | FakeBrowser,
  session?: Readonly<Session>
): Promise<string> {
  const fake = typeof browser === 'string' ? FakeBrowser.of(browser) : browser
  const doc = typeof prev === 'string' ? read(prev) : prev
  return serialize(
    merge(
      doc,
      await fake.querySnap(),
      session?.commentsByTabID ?? new Map(),
      session?.gapsByWinID ?? new Map()
    )
  )
}

/** a snapshot built by hand, for titles and URLs a `.tabs` file can't hold. */
function snapOf(
  wins: readonly (readonly {
    url: string
    title: string
    groupID?: number
    pinned?: boolean
  }[])[],
  groups: readonly (readonly [number, string])[]
): Snap {
  let tabID = 100
  return {
    wins: wins.map((tabs, i) => ({
      id: i + 1,
      activeTabID: undefined,
      tabs: tabs.map(tab => ({
        id: tabID++,
        url: tab.url,
        title: tab.title,
        pinned: tab.pinned ?? false,
        groupID: tab.groupID ?? -1
      }))
    })),
    groups: groups.map(([groupID, title]) => ({
      id: groupID,
      title,
      winID:
        wins.findIndex(tabs => tabs.some(tab => tab.groupID === groupID)) + 1
    }))
  }
}

test(
  'writing: empty file: a lone pinned or grouped new tab is written as ' +
    'about:blank',
  () => {
    const pinned = snapOf(
      [[{url: 'chrome://newtab/', title: 'New Tab', pinned: true}]],
      []
    )
    expect(serialize(merge(undefined, pinned, new Map(), new Map()))).toBe(
      tabs`
        pin
          about:blank
        `
    )
    const grouped = snapOf(
      [[{url: 'about:blank', title: '', groupID: 7}]],
      [[7, 'work']]
    )
    expect(serialize(merge(undefined, grouped, new Map(), new Map()))).toBe(
      tabs`
        work
          about:blank
        `
    )
    const unnamed = snapOf(
      [[{url: 'edge://newtab/', title: 'New tab', groupID: 7}]],
      [[7, '']]
    )
    expect(serialize(merge(undefined, unnamed, new Map(), new Map()))).toBe(
      '  about:blank\n'
    )
  }
)

test(
  'writing: empty file: each about:blank ' + 'form round-trips with no ops',
  async () => {
    for (const text of [
      tabs`
        pin
          about:blank
        `,
      tabs`
        work
        ⇥about:blank
        `,
      '  about:blank\n'
    ]) {
      const browser = FakeBrowser.of(text)
      const snap = await browser.querySnap()
      expect(diff(snap, read(text))).toStrictEqual([])
      expect(serialize(merge(read(text), snap, new Map(), new Map()))).toBe(
        text
      )
    }
  }
)

test(
  "writing: empty file: an about:blank line becomes the tab's own URL once " +
    'it has company',
  async () => {
    const browser = FakeBrowser.of(
      tabs`
        pin
          chrome://newtab/ New Tab
        https://a/ A
        `
    )
    expect(
      await write(
        tabs`
          pin
            about:blank
          `,
        browser
      )
    ).toBe(
      tabs`
        pin
          chrome://newtab/ New Tab
        https://a/ A
        `
    )
  }
)

test(
  "writing: empty file: Chromium's third-party new tab page counts as a " +
    'new tab',
  async () => {
    expect(
      await write(
        'https://a/ A\n',
        'chrome://new-tab-page-third-party/ New Tab\n'
      )
    ).toBe('')
  }
)

test(
  'writing: a new tab line keeps its text when Chromium swaps one new tab ' +
    'URL for another',
  async () => {
    expect(
      await write(
        tabs`
          https://a/ A
          chrome://newtab/ New Tab
          `,
        tabs`
          https://a/ A
          chrome://new-tab-page-third-party/ New Tab
          `
      )
    ).toBe(tabs`
      https://a/ A
      chrome://newtab/ New Tab
      `)
  }
)
