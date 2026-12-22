import {expect, test} from 'bun:test'
import {tabs} from '../test/examples.ts'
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

const browserText: string = tabs`
  pin
    https://p/ P
  https://a/ A
  work
    https://b/ B
    https://c/ C

  https://w/ W
  https://x/ X
  `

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
      tabs`
          Window -␣
        +   https://a/␄
        `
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
    tabs`
      https://a/ A
      \ a\nb\␣
        https://b/ B
      Work\␣
        https://c/ C
      `
  )
  browser.wins[0]!.tabs[0]!.title = 'A\nB'
  const snap = await browser.querySnap()
  expect(
    listText(
      listChanges(
        snap,
        read(tabs`
          https://a/ A
          Work\ ␣
            https://c/ C
            https://d/ D
          `)
      )
    )
  ).toBe(
    tabs`
        Window - A\nB
          https://a/ A
      -   \ a\nb\␣
      -     https://b/ B
          Work\␣
            https://c/ C
      +     https://d/ D␄
      `
  )
  expect(
    listText(
      listChanges(
        snap,
        read(tabs`
          https://z/

          https://a/
          `)
      )
    )
  ).toStartWith(tabs`
    + Window - https://z/
    +   https://z/
      Window - A\nB
    `)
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
    text: `${listText(listChanges(snap, doc))}\n`,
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
      text: tabs`
          Window - Photograph | Music
        -   https://p/ Photograph | Music
        +   https://a/ Against All Odds | Music
        `,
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
      tabs`
        https://a/ A

        https://w/ W
        https://x/ X
        `,
      tabs`
        https://a/ A

        https://y/ Y
        `
    )
    expect(closes).toStrictEqual([0, 2])
    expect(opens).toStrictEqual([0, 1])
    expect(text).toBe(
      tabs`
          Window - W
        -   https://w/ W
        -   https://x/ X
        +   https://y/ Y
        `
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
      tabs`
          Window - T0
            …
            https://t3/ T3
        -   https://t4/ T4
        +   https://n/ N
            https://t5/ T5
            …
        `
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
      tabs`
          Window - T0
            https://t0/ T0
            https://t1/ T1
        -   https://t2/ T2
            https://t3/ T3
            https://t4/ T4
        -   https://t5/ T5
            https://t6/ T6
            https://t7/ T7
        `
    )
  }
)

test(
  'listing: a new window is marked on ' +
    'its heading, named for its first tab',
  async () => {
    const {text, opens} = await changes(
      'https://a/ A\n',
      tabs`
        https://a/ A

        https://n/ News
        work
          https://b/  B
        `
    )
    expect(opens).toStrictEqual([1, 2])
    expect(text).toBe(
      tabs`
        + Window - News
        +   https://n/ News
        +   work
        +     https://b/  B
        `
    )
  }
)

test(
  'listing: a closing window is marked on its heading, named for its ' +
    'active tab',
  async () => {
    const snap = await FakeBrowser.of(
      tabs`
        https://a/ A

        https://w/ W
        https://x/ X
        `
    ).querySnap()
    const [, win] = snap.wins
    const active = {
      ...snap,
      wins: [snap.wins[0]!, {...win!, activeTabID: win!.tabs[1]!.id}]
    }
    const doc = read('https://a/ A\n')
    expect(readClosing(active, doc).wins.length).toBe(1)
    expect(`${listText(listChanges(active, doc))}\n`).toBe(
      tabs`
        - Window - X
        -   https://w/ W
        -   https://x/ X
        `
    )
  }
)

test('listing: a group keeps its line over a change inside it', async () => {
  const {text} = await changes(
    tabs`
      https://a/ A
      reading
        https://g0/ G0
        https://g1/ G1
        https://g2/ G2
        https://g3/ G3
        https://g4/ G4
        https://g5/ G5
      `,
    tabs`
      https://a/ A
      reading
        https://g0/ G0
        https://g1/ G1
        https://g2/ G2
        https://g3/ G3
        https://g4/ G4
        https://g5/ G5
        https://new/ New
      `
  )
  expect(text).toBe(
    tabs`
        Window - A
          https://a/ A
          reading
            …
            https://g5/ G5
      +     https://new/ New
      `
  )
})

test(
  'listing: mixed closes and opens sit in place, closing tabs beside their ' +
    'pin or group',
  async () => {
    const {text} = await changes(
      browserText,
      tabs`
        https://a/ A
        work
          https://c/ C
          https://d/ D

        https://y/ Y
        `
    )
    expect(text).toBe(
      tabs`
          Window - P
        -   pin
        -     https://p/ P
            https://a/ A
            work
        -     https://b/ B
              https://c/ C
        +     https://d/ D
          Window - W
        -   https://w/ W
        -   https://x/ X
        +   https://y/ Y
        `
    )
  }
)

test(
  'listing: windows follow the file, ' + 'with a closing window where it was',
  async () => {
    const {text} = await changes(
      tabs`
        https://a/ A

        https://w/ W

        https://b/ B
        `,
      tabs`
        https://b/ B
        https://n/ N

        https://a/ A
        `
    )
    // the file's first window reuses the browser's third, so the closing second
    // window follows the first browser window, now the file's second.
    expect(text).toBe(
      tabs`
          Window - B
            https://b/ B
        +   https://n/ N
        - Window - W
        -   https://w/ W
        `
    )
  }
)

test('listing: only closing and moving lines carry the IDs a click shows', async () => {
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
    ['←', 'Tab', first!.id, first!.tabs[3]!.id],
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
      tabs`
        Pin
          https://p/ P
        https://a/ A
        `
    )
    expect(text).toInclude('+   Pin')
    expect(text).not.toInclude('pin')
  }
)

test(
  "listing: a Write's text diff drops and adds the file's own lines, " +
    'collapsed, and is empty with no change',
  () => {
    const before = tabs`
      https://a/ A
        note
      https://b/ B
      https://c/ C
      https://d/ D
      https://e/ E
      `
    const after = tabs`
      https://a/ A
        note
      https://b/ B
      https://c/ C
      https://d/ D
      https://f/
      `
    expect(listText(listTextChanges(before, after))).toBe(
      tabs`
          …
          https://d/ D
        - https://e/ E
        + https://f/␄
        `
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
    browser: tabs`
      https://x/ X
      https://y/ Y
      https://z/ Z

      https://b/ B
      https://c/ C
      `,
    in: tabs`
      https://x/ X
      https://y/ Y
      https://z/ Z
      https://b/ B
      https://c/ C
      `,
    want: tabs`
        Window - X
          …
          https://z/ Z
      →   https://b/ B
      →   https://c/ C
      - Window - B
      `
  },
  {
    name: 'a tab moved to a new window opens only the window',
    browser: tabs`
      https://a/ A
      https://b/ B
      https://c/ C
      `,
    in: tabs`
      https://a/ A
      https://b/ B

      https://c/ C
      https://n/ N
      `,
    want: tabs`
      + Window - C
      →   https://c/ C
      +   https://n/ N
      `
  },
  {
    name: 'a tab moved between windows that stay shows once',
    browser: tabs`
      https://a/ A
      https://b/ B

      https://c/ C
      https://d/ D
      `,
    in: tabs`
      https://a/ A

      https://c/ C
      https://d/ D
      https://b/ B
      `,
    want: tabs`
        Window - C
          https://c/ C
          https://d/ D
      →   https://b/ B
      `
  },
  {
    name: "a closing window lists only the tabs that don't move",
    browser: tabs`
      https://a/ A

      https://b/ B
      https://c/ C
      `,
    in: tabs`
      https://a/ A
      https://b/ B
      `,
    want: tabs`
        Window - A
          https://a/ A
      →   https://b/ B
      - Window - B
      -   https://c/ C
      `
  },
  {
    name: 'a group moved to a new window stays, though one of its tabs closes',
    browser: tabs`
      https://a/ A
      work
        https://b/ B
        https://c/ C
      `,
    in: tabs`
      https://a/ A

      work
        https://b/ B
      `,
    want: tabs`
        Window - A
          https://a/ A
          work
      -     https://c/ C
      + Window - B
          work
      →     https://b/ B
      `
  },
  {
    name: 'a group moved out of a closing window stays too',
    browser: tabs`
      https://a/ A

      work
        https://b/ B
        https://c/ C
      `,
    in: tabs`
      https://a/ A
      work
        https://b/ B
      `,
    want: tabs`
        Window - A
          https://a/ A
          work
      →     https://b/ B
      - Window - B
          work
      -     https://c/ C
      `
  },
  {
    name: 'a group that goes shows its name over the tabs that stay open',
    browser: tabs`
      work
        https://a/ A
        https://b/ B
        https://c/ C
      `,
    in: tabs`
      https://a/ A
      https://b/ B
      `,
    want: tabs`
        Window - A
      -   work
      ←   https://a/ A
      ←   https://b/ B
      -     https://c/ C
      `
  },
  {
    name: 'a group that opens around open tabs shows them joining',
    browser: tabs`
      https://a/ A
      https://b/ B
      `,
    in: tabs`
      play
        https://a/ A
        https://b/ B
      `,
    want: tabs`
        Window - A
      +   play
      →     https://a/ A
      →     https://b/ B
      `
  },
  {
    name: 'a tab going straight from one group to another shows once',
    browser: tabs`
      work
        https://a/ A
      play
        https://b/ B
        https://c/ C
      `,
    in: tabs`
      play
        https://a/ A
        https://b/ B
        https://c/ C
      `,
    want: tabs`
        Window - A
      -   work
          play
      ↔     https://a/ A
            https://b/ B
            https://c/ C
      `
  },
  {
    name: 'a tab from a group that stays shows it came from another',
    browser: tabs`
      work
        https://a/ A
        https://b/ B
      play
        https://c/ C
        https://d/ D
      `,
    in: tabs`
      work
        https://a/ A
      play
        https://b/ B
        https://c/ C
        https://d/ D
      `,
    want: tabs`
        Window - A
          …
          play
      ↔     https://b/ B
            https://c/ C
            https://d/ D
      `
  },
  {
    name: 'a tab going from a pin to a group shows it came from another',
    browser: tabs`
      pin
        https://a/ A
      work
        https://b/ B
      `,
    in: tabs`
      work
        https://a/ A
        https://b/ B
      `,
    want: tabs`
        Window - A
      -   pin
          work
      ↔     https://a/ A
            https://b/ B
      `
  },
  {
    name: 'a renamed group shows both names, and its tabs as unchanged',
    browser: tabs`
      work
        https://a/ A
        https://b/ B
      `,
    in: tabs`
      play
        https://a/ A
        https://b/ B
      `,
    want: tabs`
        Window - A
      -   work
      +   play
            https://a/ A
            https://b/ B
      `
  },
  {
    name: 'an unnamed group says so',
    browser: tabs`

        https://a/ A
      https://b/ B
      `,
    in: tabs`
      https://a/ A

        https://b/ B
      `,
    want: tabs`
        Window - A
      -   (unnamed group)
      ←   https://a/ A
      +   (unnamed group)
      →     https://b/ B
      `
  },
  {
    name: 'pins work like a group',
    browser: tabs`
      pin
        https://a/ A
      work
        https://b/ B
        https://c/ C
      `,
    in: tabs`
      pin
        https://b/ B
      https://a/ A
      work
        https://c/ C
      `,
    want: tabs`
        Window - A
      +   pin
      ↔     https://b/ B
      -   pin
      ←   https://a/ A
          work
            https://c/ C
      `
  },
  {
    name: 'a tab that changes both window and group shows once',
    browser: tabs`
      https://a/ A
      https://b/ B
      work
        https://c/ C


      https://d/ D
      https://e/ E
      `,
    in: tabs`
      https://a/ A
      https://b/ B

      https://d/ D
      https://e/ E
      play
        https://c/ C
      `,
    want: tabs`
        Window - D
          https://d/ D
          https://e/ E
      -   work
      +   play
      →     https://c/ C
      `
  },
  {
    name: 'every tab of a long run shows',
    browser: tabs`
      work
        https://t0/ T0
        https://t1/ T1
        https://t2/ T2
        https://t3/ T3
        https://t4/ T4
        https://t5/ T5
        https://t6/ T6
        https://t7/ T7
      `,
    in: tabs`
      https://t0/ T0
      https://t1/ T1
      https://t2/ T2
      https://t3/ T3
      https://t4/ T4
      https://t5/ T5
      https://t6/ T6
      https://t7/ T7
      `,
    want: tabs`
        Window - T0
      -   work
      ←   https://t0/ T0
      ←   https://t1/ T1
      ←   https://t2/ T2
      ←   https://t3/ T3
      ←   https://t4/ T4
      ←   https://t5/ T5
      ←   https://t6/ T6
      ←   https://t7/ T7
      `
  },
  {
    name: "a tab that closes doesn't read as in the group its mate joins",
    browser: tabs`
      work
        https://a/ A
        https://b/ B
      play
        https://c/ C
        https://d/ D
      `,
    in: tabs`
      play
        https://a/ A
        https://c/ C
        https://d/ D
      `,
    want: tabs`
        Window - A
      -   work
      -     https://b/ B
          play
      ↔     https://a/ A
            https://c/ C
            https://d/ D
      `
  }
])
  test(`listing: ${row.name}`, async () => {
    expect((await changes(row.browser, row.in)).text).toBe(row.want)
  })

test('listing: a moving tab carries the IDs that show it where it is', async () => {
  const snap = await FakeBrowser.of(
    tabs`
      https://a/ A

      https://b/ B
      https://c/ C
      `
  ).querySnap()
  const from = snap.wins[1]!
  expect(
    listChanges(
      snap,
      read(tabs`
        https://a/ A
        https://b/ B

        https://c/ C
        `)
    )
  ).toContainEqual({
    mark: '→',
    kind: 'Tab',
    indent: '  ',
    text: 'https://b/ B',
    winID: from.id,
    tabID: from.tabs[0]!.id
  })
})

test('listing: a group that goes is listed though its tabs moved away', async () => {
  const {text} = await changes(
    tabs`
      https://a/ A
      https://b/ B

      work
        https://c/ C
      `,
    tabs`
      https://a/ A
      https://b/ B
      https://c/ C
      `
  )
  expect(text).toBe(
    tabs`
        Window - A
          https://a/ A
          https://b/ B
      →   https://c/ C
      - Window - C
      -   work
      `
  )
})
