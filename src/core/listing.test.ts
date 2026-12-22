import {expect, test} from 'bun:test'
import {FakeBrowser} from '../test/fake-browser.ts'
import {readClosing, readOpening} from './diff.ts'
import {
  listChanges,
  type ListLine,
  listText,
  listTextChanges
} from './listing.ts'
import type {Doc} from './model.ts'
import {parse} from './parse.ts'

const browserText: string =
  'pin\n  https://p/ P\nhttps://a/ A\nwork\n  https://b/ B\n' +
  '  https://c/ C\n\nhttps://w/ W\nhttps://x/ X\n'

/** eight lone tabs, t0 to t7, in one window. */
const eight: readonly string[] = Array.from(
  {length: 8},
  (_, i) => `https://t${i}/ T${i}\n`
)

test(
  'listing: a reused window with no tab a snap could read lists without ' +
    'throwing',
  () => {
    const snap = {wins: [{id: 1, tabs: [], activeTabID: undefined}], groups: []}
    expect(listText(listChanges(snap, read('https://a/\n')))).toBe(
      '  Window - \n+   https://a/'
    )
  }
)

function read(text: string): Doc {
  const result = parse(text)
  if (result.type === 'Failed') throw Error("test file doesn't parse")
  return result
}

test('listing: names and titles show as the file writes them', async () => {
  const browser = FakeBrowser.of(
    'https://a/ A\n\\ a\\nb\\ \n  https://b/ B\nWork\\ \n  https://c/ C\n'
  )
  browser.wins[0]!.tabs[0]!.title = 'A\nB'
  const snap = await browser.querySnap()
  expect(
    listText(
      listChanges(
        snap,
        read('https://a/ A\nWork\\  \n  https://c/ C\n  https://d/ D\n')
      )
    )
  ).toBe(
    '  Window - A\\nB\n    https://a/ A\n-   \\ a\\nb\\ \n-     https://b/ B\n' +
      '    Work\\ \n      https://c/ C\n+     https://d/ D'
  )
  expect(
    listText(listChanges(snap, read('https://z/\n\nhttps://a/\n')))
  ).toStartWith('+ Window - https://z/\n+   https://z/\n  Window - A\\nB\n')
})

/**
 * the diff as text, with the counts the question names, for a browser and a
 * file edit.
 */
async function changes(
  browser: string,
  file: string
): Promise<{text: string; closes: [number, number]; opens: [number, number]}> {
  const snap = await FakeBrowser.of(browser).querySnap()
  const doc = read(file)
  const closing = readClosing(snap, doc)
  const opening = readOpening(snap, doc)
  return {
    text: listText(listChanges(snap, doc)),
    closes: [closing.wins.length, closing.tabs.length],
    opens: [opening.wins.length, opening.tabs.length]
  }
}

test(
  "listing: a tab replaced in a window's only place reads as - then + in " +
    'that window, which stays',
  async () => {
    expect(
      await changes(
        'https://p/ Photograph | Music\n',
        'https://a/ Against All Odds | Music\n'
      )
    ).toStrictEqual({
      text: [
        '  Window - Photograph | Music',
        '-   https://p/ Photograph | Music',
        '+   https://a/ Against All Odds | Music'
      ].join('\n'),
      closes: [0, 1],
      opens: [0, 1]
    })
  }
)

test(
  'listing: a window whose every tab changes is reused, so it neither ' +
    'closes nor opens',
  async () => {
    const {text, closes, opens} = await changes(
      'https://a/ A\n\nhttps://w/ W\nhttps://x/ X\n',
      'https://a/ A\n\nhttps://y/ Y\n'
    )
    expect(closes).toStrictEqual([0, 2])
    expect(opens).toStrictEqual([0, 1])
    expect(text).toBe(
      [
        '  Window - W',
        '-   https://w/ W',
        '-   https://x/ X',
        '+   https://y/ Y'
      ].join('\n')
    )
  }
)

test(
  'listing: a change shows its neighbors ' +
    'as context, and collapses the rest',
  async () => {
    const {text} = await changes(
      eight.join(''),
      eight.map((ln, i) => (i === 4 ? 'https://n/ N\n' : ln)).join('')
    )
    expect(text).toBe(
      [
        '  Window - T0',
        '    …',
        '    https://t3/ T3',
        '-   https://t4/ T4',
        '+   https://n/ N',
        '    https://t5/ T5',
        '    …'
      ].join('\n')
    )
  }
)

test(
  'listing: one unchanged line between ' +
    'changes shows rather than collapsing',
  async () => {
    const {text} = await changes(
      eight.join(''),
      eight.filter((_, i) => i !== 2 && i !== 5).join('')
    )
    expect(text).toBe(
      [
        '  Window - T0',
        '    https://t0/ T0',
        '    https://t1/ T1',
        '-   https://t2/ T2',
        '    https://t3/ T3',
        '    https://t4/ T4',
        '-   https://t5/ T5',
        '    https://t6/ T6',
        '    https://t7/ T7'
      ].join('\n')
    )
  }
)

test(
  'listing: a new window is marked on ' +
    'its heading, named for its first tab',
  async () => {
    const {text, opens} = await changes(
      'https://a/ A\n',
      'https://a/ A\n\nhttps://n/ News\nwork\n  https://b/  B\n'
    )
    expect(opens).toStrictEqual([1, 2])
    expect(text).toBe(
      [
        '+ Window - News',
        '+   https://n/ News',
        '+   work',
        '+     https://b/  B'
      ].join('\n')
    )
  }
)

test(
  'listing: a closing window is marked on its heading, named for its ' +
    'active tab',
  async () => {
    const snap = await FakeBrowser.of(
      'https://a/ A\n\nhttps://w/ W\nhttps://x/ X\n'
    ).querySnap()
    const [, win] = snap.wins
    const active = {
      ...snap,
      wins: [snap.wins[0]!, {...win!, activeTabID: win!.tabs[1]!.id}]
    }
    const doc = read('https://a/ A\n')
    expect(readClosing(active, doc).wins.length).toBe(1)
    expect(listText(listChanges(active, doc))).toBe(
      ['- Window - X', '-   https://w/ W', '-   https://x/ X'].join('\n')
    )
  }
)

test('listing: a group keeps its line over a change inside it', async () => {
  const group = Array.from(
    {length: 6},
    (_, i) => `  https://g${i}/ G${i}\n`
  ).join('')
  const {text} = await changes(
    `https://a/ A\nreading\n${group}`,
    `https://a/ A\nreading\n${group}  https://new/ New\n`
  )
  expect(text).toBe(
    [
      '  Window - A',
      '    https://a/ A',
      '    reading',
      '      …',
      '      https://g5/ G5',
      '+     https://new/ New'
    ].join('\n')
  )
})

test(
  'listing: mixed closes and opens sit in place, closing tabs beside their ' +
    'pin or group',
  async () => {
    const {text} = await changes(
      browserText,
      'https://a/ A\nwork\n  https://c/ C\n  https://d/ D\n\nhttps://y/ Y\n'
    )
    expect(text).toBe(
      [
        '  Window - P',
        '-   pin',
        '-     https://p/ P',
        '    https://a/ A',
        '    work',
        '-     https://b/ B',
        '      https://c/ C',
        '+     https://d/ D',
        '  Window - W',
        '-   https://w/ W',
        '-   https://x/ X',
        '+   https://y/ Y'
      ].join('\n')
    )
  }
)

test(
  'listing: windows follow the file, ' + 'with a closing window where it was',
  async () => {
    const {text} = await changes(
      'https://a/ A\n\nhttps://w/ W\n\nhttps://b/ B\n',
      'https://b/ B\nhttps://n/ N\n\nhttps://a/ A\n'
    )
    // the file's first window reuses the browser's third, so the closing second
    // window follows the first browser window, now the file's second.
    expect(text).toBe(
      [
        '  Window - B',
        '    https://b/ B',
        '+   https://n/ N',
        '- Window - W',
        '-   https://w/ W'
      ].join('\n')
    )
  }
)

test('listing: only closing lines carry the IDs a click shows', async () => {
  const snap = await FakeBrowser.of(browserText).querySnap()
  const lines = listChanges(snap, read('https://c/ C\n'))
  const [first, second] = snap.wins
  const ids = (ln: ListLine): (number | undefined)[] => [
    'winID' in ln ? ln.winID : undefined,
    'tabID' in ln ? ln.tabID : undefined
  ]
  expect(lines.map(ln => [ln.mark, ln.kind, ...ids(ln)])).toStrictEqual([
    [' ', 'Window', undefined, undefined],
    ['-', 'Group', undefined, undefined],
    ['-', 'Tab', first!.id, first!.tabs[0]!.id],
    ['-', 'Tab', first!.id, first!.tabs[1]!.id],
    // the file ungroups c, so its group closes with b.
    ['-', 'Group', undefined, undefined],
    ['-', 'Tab', first!.id, first!.tabs[2]!.id],
    [' ', 'Tab', undefined, undefined],
    ['-', 'Window', second!.id, undefined],
    ['-', 'Tab', second!.id, second!.tabs[0]!.id],
    ['-', 'Tab', second!.id, second!.tabs[1]!.id]
  ])
})

test(
  "listing: a file's pin heading " + 'keeps its own spelling, eg Pin',
  async () => {
    const {text} = await changes(
      'https://a/ A\n',
      'Pin\n  https://p/ P\nhttps://a/ A\n'
    )
    expect(text).toInclude('+   Pin')
    expect(text).not.toInclude('pin')
  }
)

test(
  "listing: a Write's text diff drops and adds the file's own lines, " +
    'collapsed, and is empty with no change',
  () => {
    const before =
      'https://a/ A\n  note\nhttps://b/ B\nhttps://c/ C\nhttps://d/ D\n' +
      'https://e/ E\n'
    const after =
      'https://a/ A\n  note\nhttps://b/ B\nhttps://c/ C\nhttps://d/ D\n' +
      'https://f/\n'
    expect(listText(listTextChanges(before, after))).toBe(
      '  …\n  https://d/ D\n- https://e/ E\n+ https://f/'
    )
    expect(listTextChanges(before, before)).toStrictEqual([])
    // Write File… changing only line endings says Text Only, not No changes.
    for (const after of [before.replaceAll('\n', '\r\n'), before.trimEnd()])
      expect(listText(listTextChanges(before, after))).toBe('  Text Only')
  }
)

for (const row of [
  {
    name: 'a window merged into another shows its tabs where they end up',
    browser:
      'https://x/ X\nhttps://y/ Y\nhttps://z/ Z\n\n' +
      'https://b/ B\nhttps://c/ C\n',
    in:
      'https://x/ X\nhttps://y/ Y\nhttps://z/ Z\nhttps://b/ B\n' +
      'https://c/ C\n',
    want: [
      '  Window - X',
      '    …',
      '    https://z/ Z',
      '→   https://b/ B',
      '→   https://c/ C',
      '- Window - B'
    ]
  },
  {
    name: 'a tab moved to a new window opens only the window',
    browser: 'https://a/ A\nhttps://b/ B\nhttps://c/ C\n',
    in: 'https://a/ A\nhttps://b/ B\n\nhttps://c/ C\nhttps://n/ N\n',
    want: ['+ Window - C', '→   https://c/ C', '+   https://n/ N']
  },
  {
    name: 'a tab moved between windows that stay shows once',
    browser: 'https://a/ A\nhttps://b/ B\n\nhttps://c/ C\nhttps://d/ D\n',
    in: 'https://a/ A\n\nhttps://c/ C\nhttps://d/ D\nhttps://b/ B\n',
    want: [
      '  Window - C',
      '    https://c/ C',
      '    https://d/ D',
      '→   https://b/ B'
    ]
  },
  {
    name: "a closing window lists only the tabs that don't move",
    browser: 'https://a/ A\n\nhttps://b/ B\nhttps://c/ C\n',
    in: 'https://a/ A\nhttps://b/ B\n',
    want: [
      '  Window - A',
      '    https://a/ A',
      '→   https://b/ B',
      '- Window - B',
      '-   https://c/ C'
    ]
  },
  {
    name: 'a group moved to a new window stays, though one of its tabs closes',
    browser: 'https://a/ A\nwork\n  https://b/ B\n  https://c/ C\n',
    in: 'https://a/ A\n\nwork\n  https://b/ B\n',
    want: [
      '  Window - A',
      '    https://a/ A',
      '    work',
      '-     https://c/ C',
      '+ Window - B',
      '    work',
      '→     https://b/ B'
    ]
  },
  {
    name: 'a group moved out of a closing window stays too',
    browser: 'https://a/ A\n\nwork\n  https://b/ B\n  https://c/ C\n',
    in: 'https://a/ A\nwork\n  https://b/ B\n',
    want: [
      '  Window - A',
      '    https://a/ A',
      '    work',
      '→     https://b/ B',
      '- Window - B',
      '    work',
      '-     https://c/ C'
    ]
  }
])
  test(`listing: ${row.name}`, async () => {
    expect((await changes(row.browser, row.in)).text).toBe(row.want.join('\n'))
  })

test('listing: a moving tab carries the IDs that show it where it is', async () => {
  const snap = await FakeBrowser.of(
    'https://a/ A\n\nhttps://b/ B\nhttps://c/ C\n'
  ).querySnap()
  const from = snap.wins[1]!
  expect(
    listChanges(snap, read('https://a/ A\nhttps://b/ B\n\nhttps://c/ C\n'))
  ).toContainEqual({
    mark: '→',
    kind: 'Tab',
    indent: '  ',
    text: 'https://b/ B',
    winID: from.id,
    tabID: from.tabs[0]!.id
  })
})
