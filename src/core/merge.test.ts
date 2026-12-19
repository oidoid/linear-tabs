import {expect, test} from 'bun:test'
import {FakeBrowser} from '../test/fake-browser.ts'
import {diff} from './diff.ts'
import type {Session} from './merge.ts'
import {merge, readSession} from './merge.ts'
import type {Doc, Snap} from './model.ts'
import {parse} from './parse.ts'
import {serialize} from './serialize.ts'
import {parseURL} from './url.ts'

test(
  'writing: unchanged nodes: keep ' + 'their raw lines, comments included',
  async () => {
    const text =
      'PIN\n\thttps://a/   A\n\t\t odd comment  \nhttps://b/\tB\n\tnote\n\n' +
      '\n\thttps://c/ C\n'
    expect(await write(text, text)).toBe(text)
  }
)

test(
  'writing: indents: use the more ' + 'common level, two spaces on a tie',
  async () => {
    expect(
      await write(
        'w\n\thttps://a/ A\n\t  odd comment\nx\n\thttps://b/ B\n' +
          'https://c/ C\n  ok\n',
        'w\n  https://a/ A\nx\n  https://b/ B\nhttps://c/ C\n'
      )
    ).toBe(
      'w\n\thttps://a/ A\n\t\todd comment\nx\n\thttps://b/ B\n' +
        'https://c/ C\n\tok\n'
    )
    expect(
      await write(
        'w\n\thttps://a/ A\n  https://b/ B\n',
        'w\n  https://a/ A\n  https://b/ B\n'
      )
    ).toBe('w\n  https://a/ A\n  https://b/ B\n')
  }
)

test(
  'writing: line endings: use the ' + 'detected ending, LF on a tie',
  async () => {
    expect(
      await write(
        'https://a/ A\r\nhttps://b/ B\r\n',
        'https://a/ A\nhttps://new/ N\n'
      )
    ).toBe('https://a/ A\r\nhttps://new/ N\r\n')
    expect(
      await write(
        'https://a/ A\r\nhttps://b/ B\n',
        'https://new/ N\nhttps://a/ A\n'
      )
    ).toBe('https://new/ N\nhttps://a/ A\n')
  }
)

test(
  'writing: line endings: a missing final newline stays missing; a new ' +
    'file ends with LF',
  async () => {
    expect(await write('https://a/ A', 'https://a/ A\nhttps://b/ B\n')).toBe(
      'https://a/ A\nhttps://b/ B'
    )
    expect(await write(undefined, 'https://a/ A\n')).toBe('https://a/ A\n')
  }
)

test(
  'writing: blank lines: leading and ' + 'trailing blank lines are dropped',
  async () => {
    expect(await write('\n\nhttps://a/ A\n\n\n', 'https://a/ A\n')).toBe(
      'https://a/ A\n'
    )
  }
)

test(
  'writing: cleaning: titles and group names lose newlines, tabs, and ' +
    'outer space',
  () => {
    const snap = snapOf(
      [[{url: 'https://a/', title: ' a\tb\r\nc ', groupID: 7}]],
      [[7, '\tx\ny ']]
    )
    expect(serialize(merge(undefined, snap, new Map(), new Map()))).toBe(
      'x y\n  https://a/ a b  c\n'
    )
  }
)

test('writing: cleaning: group names are otherwise exact', async () => {
  const browser = FakeBrowser.of('Docs https://x.example/\n  https://a/ A\n')
  expect(await write(undefined, browser)).toBe(
    'Docs https://x.example/\n  https://a/ A\n'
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
        'https://a/\tA\nhttps://b/   B\n',
        'https://a/ A2\nhttps://b/ B\n'
      )
    ).toBe('https://a/ A2\nhttps://b/   B\n')
  }
)

test(
  'writing: tab form: a URL, one ' + 'space, and the title, or a bare URL',
  async () => {
    expect(await write(undefined, 'https://a/ A b\nhttps://b/\n')).toBe(
      'https://a/ A b\nhttps://b/\n'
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
    expect(text).toBe('data:text/plain,hi%20there D\ntel:123 T\n')
    expect(diff(snap, read(text))).toStrictEqual([])
  }
)

test('writing: empty group names: written as an unnamed group', () => {
  const snap = snapOf(
    [
      [
        {url: 'https://a/', title: 'A'},
        {url: 'https://b/', title: 'B', groupID: 7}
      ]
    ],
    [[7, '  ']]
  )
  expect(serialize(merge(undefined, snap, new Map(), new Map()))).toBe(
    'https://a/ A\n\n  https://b/ B\n'
  )
})

test('writing: pin header: keeps its casing', async () => {
  expect(
    await write(
      'PIN\n  https://a/ A\n',
      'pin\n  https://a/ A\n  https://b/ B\n'
    )
  ).toBe('PIN\n  https://a/ A\n  https://b/ B\n')
})

test('writing: pin header: a new one is written pin', async () => {
  expect(await write('https://a/ A\n', 'Pin\n  https://a/ A\n')).toBe(
    'pin\n  https://a/ A\n'
  )
})

test("writing: indents: a new level uses the file's unit", async () => {
  expect(
    await write(
      'https://a/ A\n\tnote\n',
      'https://a/ A\nwork\n  https://b/ B\n'
    )
  ).toBe('https://a/ A\n\tnote\nwork\n\thttps://b/ B\n')
  expect(await write('https://a/ A\n', 'work\n\thttps://a/ A\n')).toBe(
    'work\n  https://a/ A\n'
  )
})

test(
  'writing: indents: comments are re-indented when a tab moves into or out ' +
    'of a group',
  async () => {
    expect(
      await write(
        'https://a/ A\n  note\n    deeper\n',
        'work\n  https://a/ A\n'
      )
    ).toBe('work\n  https://a/ A\n    note\n      deeper\n')
    expect(
      await write('work\n  https://a/ A\n    note\n', 'https://a/ A\n')
    ).toBe('https://a/ A\n  note\n')
  }
)

test(
  'writing: separators: kept, and ' + 'one blank line for a new window',
  async () => {
    expect(
      await write(
        'https://a/ A\n\n\n\nhttps://b/ B\n',
        'https://a/ A\n\nhttps://b/ B\n\nhttps://c/ C\n'
      )
    ).toBe('https://a/ A\n\n\n\nhttps://b/ B\n\nhttps://c/ C\n')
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
      'https://a/ A\n\n\n  https://b/ B\n'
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
      '  https://a/ A\nhttps://b/ B\n'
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
  expect(await write('chrome://newtab/\n  note\n', 'chrome://newtab/\n')).toBe(
    'chrome://newtab/\n  note\n'
  )
  expect(await write(undefined, 'chrome://newtab/\nhttps://a/\n')).toBe(
    'chrome://newtab/\nhttps://a/\n'
  )
})

test(
  'writing: group escapes: names that would misread are escaped and read ' +
    'back the same',
  () => {
    const names = [
      'Work:',
      'Todo: later',
      'https://x.example/ notes',
      'Pin',
      'a\\b',
      'plain name'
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
      'Work\\:',
      'Todo\\: later',
      'https\\://x.example/ notes',
      '\\Pin',
      'a\\\\b',
      'plain name',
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

test(
  'writing: group escapes: an ordinary group named pin that becomes first ' +
    'is escaped',
  () => {
    const snap = snapOf(
      [[{url: 'https://b/', title: 'B', groupID: 7}]],
      [[7, 'pin']]
    )
    const prev = read('https://a/ A\npin\n  https://b/ B\n')
    expect(serialize(merge(prev, snap, new Map(), new Map()))).toBe(
      '\\pin\n  https://b/ B\n'
    )
  }
)

test(
  'known-misreads: cleaned names: the Chrome name is unchanged after ' +
    'cleaning',
  () => {
    const snap = snapOf(
      [[{url: 'https://a/', title: 'A', groupID: 7}]],
      [[7, ' work\t']]
    )
    const text = serialize(merge(undefined, snap, new Map(), new Map()))
    expect(text).toBe('work\n  https://a/ A\n')
    expect(diff(snap, read(text))).toStrictEqual([])
  }
)

test(
  'comments: follow a tab ID across ' + 'a move, a regroup, and a pin',
  async () => {
    const browser = FakeBrowser.of(
      'https://a/ A\nhttps://b/ B\nwork\n  https://c/ C\n'
    )
    const prev = read(
      'https://a/ A\n  on a\nhttps://b/ B\n  on b\nwork\n  https://c/ C\n' +
        '    on c\n'
    )
    const session = readSession(prev, await browser.querySnap())
    const [a, b, c] = browser.windows[0]!.tabs.map(tab => tab.tabID)
    await browser.moveTab(a!, browser.windows[0]!.windowID, 3)
    await browser.group([b!], undefined, browser.windows[0]!.windowID)
    await browser.setPinned(c!, true)
    // navigating changes the URL, so only the ID can carry the comment.
    browser.windows[0]!.tabs = browser.windows[0]!.tabs.map(tab =>
      tab.tabID === a ? {...tab, url: 'https://a2/'} : tab
    )
    expect(await write(prev, browser, session)).toBe(
      'pin\n  https://c/ C\n    on c\n\n  https://b/ B\n    on b\n' +
        'https://a2/ A\n  on a\n'
    )
  }
)

test(
  'comments: re-attach by URL after a ' + 'restart, including duplicate URLs',
  async () => {
    const prev = 'https://a/ A\n  first\nhttps://a/ A\n  second\nhttps://b/ B\n'
    expect(
      await write(prev, 'https://a/ A\nhttps://b/ B\nhttps://a/ A\n')
    ).toBe('https://a/ A\n  first\nhttps://b/ B\nhttps://a/ A\n  second\n')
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
      session?.gapsByWindowID ?? new Map()
    )
  )
}

/** a snapshot built by hand, for titles and URLs a `.tabs` file can't hold. */
function snapOf(
  windows: readonly (readonly {
    url: string
    title: string
    groupID?: number
    pinned?: boolean
  }[])[],
  groups: readonly (readonly [number, string])[]
): Snap {
  let tabID = 100
  return {
    windows: windows.map((tabs, i) => ({
      windowID: i + 1,
      tabs: tabs.map(tab => ({
        tabID: tabID++,
        url: tab.url,
        title: tab.title,
        pinned: tab.pinned ?? false,
        groupID: tab.groupID ?? -1
      }))
    })),
    groups: groups.map(([groupID, title]) => ({
      groupID,
      title,
      windowID:
        windows.findIndex(tabs => tabs.some(tab => tab.groupID === groupID)) + 1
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
      'pin\n  about:blank\n'
    )
    const grouped = snapOf(
      [[{url: 'about:blank', title: '', groupID: 7}]],
      [[7, 'work']]
    )
    expect(serialize(merge(undefined, grouped, new Map(), new Map()))).toBe(
      'work\n  about:blank\n'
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
      'pin\n  about:blank\n',
      'work\n\tabout:blank\n',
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
      'pin\n  chrome://newtab/ New Tab\nhttps://a/ A\n'
    )
    expect(await write('pin\n  about:blank\n', browser)).toBe(
      'pin\n  chrome://newtab/ New Tab\nhttps://a/ A\n'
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
        'https://a/ A\nchrome://newtab/ New Tab\n',
        'https://a/ A\nchrome://new-tab-page-third-party/ New Tab\n'
      )
    ).toBe('https://a/ A\nchrome://newtab/ New Tab\n')
  }
)
