import {expect, test} from 'bun:test'
import {tabs} from '../test/examples.ts'
import {parse} from './parse.ts'
import {mergeThreeWay, readUnits} from './three-way.ts'

/** merges texts; lost lists each dropped browser change as its lines. */
function merge3(
  base: string,
  file: string,
  browser: string
): {text: string; lost: string[]} {
  const merged = mergeThreeWay(lines(base), lines(file), lines(browser))
  return {
    text: merged.lines.map(ln => `${ln}\n`).join(''),
    lost: merged.lost.map(lost => lost.browser.join('\n'))
  }
}

function lines(text: string): string[] {
  return text ? text.replace(/\n$/, '').split('\n') : []
}

const base = tabs`
  Work
    https://a.example/ A
    https://b.example/ B
  Read
    https://c.example/ C
  `

test('three-way: no change on either side keeps base', () => {
  expect(merge3(base, base, base)).toStrictEqual({text: base, lost: []})
})

test("three-way: one side's change is taken whole", () => {
  const edited = base.replace('B\n', 'B\n    note\n')
  expect(merge3(base, edited, base)).toStrictEqual({text: edited, lost: []})
  expect(merge3(base, base, edited)).toStrictEqual({text: edited, lost: []})
})

test('three-way: the decision example: the file wins each conflict', () => {
  const file = tabs`
    Work
      https://a.example/v2 A
      https://b.example/ B
        ask Jill about this.
    Later
      https://c.example/ C
    `
  const browser = tabs`
    Work
      https://a.example/login A
    Queue
      https://c.example/ C
    `
  expect(merge3(base, file, browser)).toStrictEqual({
    text: file,
    lost: ['  https://a.example/login A', '', 'Queue']
  })
})

test('three-way: edits to neighboring tabs both apply', () => {
  const file = base.replace('/ A', '/ A\n    note')
  const browser = base.replace('  https://b.example/ B\n', '')
  expect(merge3(base, file, browser)).toStrictEqual({
    text: tabs`
      Work
        https://a.example/ A
          note
      Read
        https://c.example/ C
      `,
    lost: []
  })
})

for (const name of [
  'Work: Q3',
  'Work:\tQ3',
  'Work:\u00a0Q3',
  'Work:',
  '\\ Work\\ ',
  '\\ ',
  'a\\nb'
])
  test(`three-way: ${JSON.stringify(name)} is a heading, so edits to its tabs merge`, () => {
    const named = base.replace('Work', name)
    const file = named.replace('/ A', '/ A\n    note')
    const browser = named.replace('  https://b.example/ B\n', '')
    expect(merge3(named, file, browser)).toStrictEqual({
      text: browser.replace('/ A', '/ A\n    note'),
      lost: []
    })
  })

// the parser ends a URL at a space or tab only, so one with other whitespace in
// it is a group name. the merge must agree, or the group merges as one tab.
for (const space of ['\u00a0', '\u2003', '\u3000', '\ufeff'])
  test(`three-way: a URL with U+${space.charCodeAt(0).toString(16)} in it is a heading, as parsed`, () => {
    const text = `https://a.example/${space}b\n  https://c.example/ C\n`
    const result = parse(text)
    const node = result.type === 'Doc' ? result.wins[0]?.nodes[0] : undefined
    expect(node?.type).toBe('Group')
    expect(readUnits(lines(text)).map(unit => unit.kind)).toStrictEqual([
      'Heading',
      'Tab'
    ])
  })

test('three-way: closing two tabs while the file edits one closes the other', () => {
  const before = tabs`
    https://a/ A
    https://b/ B
    https://c/ C
    `
  const file = tabs`
    https://a/ A
    https://b/ B
      keep
    https://c/ C
    `
  expect(merge3(before, file, 'https://c/ C\n')).toStrictEqual({
    text: tabs`
      https://b/ B
        keep
      https://c/ C
      `,
    lost: ['']
  })
})

test("three-way: a browser title change fills a line the file didn't touch", () => {
  const browser = base.replace('/ C', '/ C, Renamed')
  expect(merge3(base, base, browser)).toStrictEqual({
    text: browser,
    lost: []
  })
})

test('three-way: a title change never wins, nor counts as lost', () => {
  const file = base.replace('/ B', '/ my B')
  const browser = base.replace('/ B', '/ B, Renamed')
  expect(merge3(base, file, browser)).toStrictEqual({text: file, lost: []})
  const closed = base.replace('  https://b.example/ B\n', '')
  expect(merge3(base, closed, browser)).toStrictEqual({text: closed, lost: []})
})

test('three-way: both sides closing the same tab is no conflict', () => {
  const closed = base.replace('  https://b.example/ B\n', '')
  expect(merge3(base, closed, closed)).toStrictEqual({text: closed, lost: []})
})

test("three-way: tabs added at the same place keep both, the file's first", () => {
  const file = base.replace('/ B\n', '/ B\n  https://f.example/\n')
  const browser = base.replace('/ B\n', '/ B\n  https://x.example/\n')
  expect(merge3(base, file, browser).text).toBe(
    base.replace('/ B\n', '/ B\n  https://f.example/\n  https://x.example/\n')
  )
})

test('three-way: a group the browser closed stays for a tab the file added to it', () => {
  const file = base + '  https://d.example/\n'
  const browser = tabs`
    Work
      https://a.example/ A
      https://b.example/ B
    `
  expect(merge3(base, file, browser)).toStrictEqual({
    text: file,
    lost: ['', '']
  })
})

test('three-way: a group the browser renamed takes a tab the file added', () => {
  const file = base + '  https://d.example/\n'
  const browser = base.replace('Read', 'Queue')
  expect(merge3(base, file, browser)).toStrictEqual({
    text: file.replace('Read', 'Queue'),
    lost: []
  })
})

test('three-way: a group the file closed drops a tab the browser added to it', () => {
  const file = tabs`
    Work
      https://a.example/ A
      https://b.example/ B
    `
  const browser = base + '  https://d.example/\n'
  expect(merge3(base, file, browser)).toStrictEqual({
    text: file,
    lost: ['  https://d.example/']
  })
})

test('three-way: a tab the browser grouped keeps its new indent', () => {
  const flat = tabs`
    https://a.example/ A
    https://b.example/ B
    `
  const grouped = tabs`
    https://a.example/ A
    New
      https://b.example/ B
    `
  expect(merge3(flat, flat, grouped).text).toBe(grouped)
})

test(
  'three-way: a tab the browser moved, but the file edited, stays where ' +
    'the file has it, once',
  () => {
    const file = base.replace('/ A', '/ A\n    note')
    const browser = tabs`
      Work
        https://b.example/ B
      Read
        https://c.example/ C
        https://a.example/ A
      `
    expect(merge3(base, file, browser)).toStrictEqual({
      text: file,
      lost: ['', '  https://a.example/ A']
    })
  }
)

test('three-way: a tab the browser moved, untouched by the file, moves', () => {
  const browser = tabs`
    Work
      https://b.example/ B
    Read
      https://c.example/ C
      https://a.example/ A
    `
  expect(merge3(base, base, browser).text).toBe(browser)
})

test('three-way: both sides changing a tab that is only a scheme is a conflict', () => {
  expect(merge3('data:\n', 'https://a/\n', 'https://b/\n')).toStrictEqual({
    text: 'https://a/\n',
    lost: ['https://b/']
  })
})

test('three-way: units: a tab with its comments, a heading, or a blank', () => {
  expect(
    readUnits([
      'pin',
      '  https://a/ A',
      '    note',
      'https://b/',
      '  more',
      'Work:',
      '  https://d/',
      'data:',
      '  note',
      '',
      '  https://c/'
    ])
  ).toStrictEqual([
    {kind: 'Heading', lines: ['pin']},
    {kind: 'Tab', lines: ['  https://a/ A', '    note']},
    {kind: 'Tab', lines: ['https://b/', '  more']},
    {kind: 'Heading', lines: ['Work:']},
    {kind: 'Tab', lines: ['  https://d/']},
    {kind: 'Tab', lines: ['data:', '  note']},
    {kind: 'Heading', lines: ['']},
    {kind: 'Tab', lines: ['  https://c/']}
  ])
})

test(
  'three-way: a tab the file moved into a group the browser ungrouped keeps ' +
    'the group, rather than reading as a comment',
  () => {
    const grouped = tabs`
      G
        https://a/ A
      https://b/ B
      `
    const file = tabs`
      G
        https://a/ A
        https://b/ B
      `
    const browser = tabs`
      https://a/ A
      https://b/ B
      `
    expect(merge3(grouped, file, browser)).toStrictEqual({
      text: file,
      lost: ['', 'https://a/ A']
    })
  }
)

for (const [name, base, file, browser, want] of [
  [
    "a tab the browser ungrouped isn't a replacement for one both closed",
    tabs`
      https://a/
      G
        https://b/
      `,
    tabs`
      G
        https://b/
      `,
    'https://b/\n',
    'https://b/\n'
  ],
  [
    'a tab the browser unpinned stays',
    tabs`
      https://a/

      pin
        https://b/
      https://c/
      `,
    tabs`

      pin
        https://b/
      https://c/
      `,
    tabs`
      https://b/
      https://c/
      `,
    tabs`
      https://b/
      https://c/
      `
  ],
  [
    'a tab the browser took out of an unnamed group stays',
    tabs`
      https://a/

        https://b/
      `,
    tabs`

        https://b/
      `,
    'https://b/\n',
    'https://b/\n'
  ],
  [
    'a tab the browser moved to another window stays',
    tabs`
      https://a/
      https://b/

      https://c/
      https://d/
      `,
    tabs`
      https://a/
      https://b/

      https://d/
      `,
    tabs`
      https://a/

      https://b/
      https://d/
      `,
    tabs`
      https://a/

      https://b/
      https://d/
      `
  ],
  [
    'a tab the browser ungrouped keeps its comments',
    tabs`
      https://a/
      G
        https://b/
          note
      `,
    tabs`
      G
        https://b/
          note
      `,
    tabs`
      https://b/
        note
      `,
    tabs`
      https://b/
        note
      `
  ],
  [
    'a tab the browser moved into a group the file closed stays put',
    tabs`
      G
        https://a/
      https://b/
      H
        https://c/
      `,
    tabs`
      G
        https://a/
      https://b/
      `,
    tabs`
      G
        https://a/
      H
        https://b/
        https://c/
      `,
    tabs`
      G
        https://a/
      https://b/
      `
  ],
  [
    'a tab stays in its group if the group it moved to is gone',
    tabs`
      https://a/
      G
        https://b/
      H
        https://c/
      `,
    tabs`
      https://a/
      G
        https://b/
      `,
    tabs`
      https://a/
      H
        https://b/
        https://c/
      `,
    tabs`
      https://a/
      G
        https://b/
      `
  ],
  [
    'a tab both sides moved goes where the file has it, once',
    tabs`
      https://a/
      G
        https://b/
        https://c/
      H
        https://d/
      `,
    tabs`
      https://a/
      G
        https://c/
      H
        https://d/
        https://b/
      `,
    tabs`
      https://b/
      https://a/
      G
        https://c/
      H
        https://d/
      `,
    tabs`
      https://a/
      G
        https://c/
      H
        https://d/
        https://b/
      `
  ],
  [
    'each side closing a different one of two tabs with a URL keeps one',
    tabs`
      https://a/
      https://b/
      https://a/
      `,
    tabs`
      https://b/
      https://a/
      `,
    tabs`
      https://a/
      https://b/
      `,
    tabs`
      https://b/
      https://a/
      `
  ],
  [
    'an opened tab is ungrouped with the tab above it',
    tabs`
      G
        https://a/
        https://b/
        https://c/
      `,
    tabs`
      G
        https://a/
      https://b/
      https://c/
      `,
    tabs`
      G
        https://a/
        https://b/
        https://new/
        https://c/
      `,
    tabs`
      G
        https://a/
      https://b/
      https://new/
      https://c/
      `
  ],
  [
    'an opened tab is unpinned with the tab above it',
    tabs`
      pin
        https://a/
        https://b/
      `,
    tabs`
      pin
        https://a/
      https://b/
      `,
    tabs`
      pin
        https://a/
        https://b/
        https://new/
      `,
    tabs`
      pin
        https://a/
      https://b/
      https://new/
      `
  ],
  [
    'an opened tab leaves an unnamed group with the tab above it',
    tabs`
      https://a/

        https://b/
        https://c/
      `,
    tabs`
      https://a/
      https://b/
      https://c/
      `,
    tabs`
      https://a/

        https://b/
        https://new/
        https://c/
      `,
    tabs`
      https://a/
      https://b/
      https://new/
      https://c/
      `
  ],
  [
    'an opened tab follows the tab above it to another group',
    tabs`
      G
        https://a/
        https://b/
      H
        https://c/
      `,
    tabs`
      G
        https://a/
      H
        https://c/
        https://b/
      `,
    tabs`
      G
        https://a/
        https://b/
        https://new/
      H
        https://c/
      `,
    tabs`
      G
        https://a/
      H
        https://c/
        https://b/
        https://new/
      `
  ],
  [
    'an opened tab follows the tab above it to another window',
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
    tabs`
      https://a/
      https://b/
      https://new/

      https://c/
      `,
    tabs`
      https://a/

      https://c/
      https://b/
      https://new/
      `
  ],
  [
    'an opened tab is grouped with the tab above it',
    tabs`
      https://a/
      https://b/
      `,
    tabs`
      G
        https://a/
        https://b/
      `,
    tabs`
      https://a/
      https://new/
      https://b/
      `,
    tabs`
      G
        https://a/
        https://new/
        https://b/
      `
  ],
  [
    'an opened tab stays in its group when the tab above it closes',
    tabs`
      G
        https://a/
        https://b/
      `,
    tabs`
      G
        https://a/
      `,
    tabs`
      G
        https://a/
        https://b/
        https://new/
      `,
    tabs`
      G
        https://a/
        https://new/
      `
  ],
  [
    'an opened tab stays in its group, before a tab the file adds after it',
    tabs`
      G
        https://a/
      `,
    tabs`
      G
        https://a/
      https://b/
      `,
    tabs`
      G
        https://a/
        https://new/
      `,
    tabs`
      G
        https://a/
        https://new/
      https://b/
      `
  ],
  [
    'an opened tab atop a group the file ungrouped is ungrouped',
    tabs`
      https://a/
      G
        https://b/
      `,
    tabs`
      https://a/
      https://b/
      `,
    tabs`
      https://a/
      G
        https://new/
        https://b/
      `,
    tabs`
      https://a/
      https://new/
      https://b/
      `
  ],
  [
    'a tab the file grouped stays grouped, not a comment under an opened one',
    tabs`
      G
        https://a/
      https://b/
      `,
    tabs`
      G
        https://a/
        https://b/
      `,
    tabs`
      G
        https://a/
      https://new/
      https://b/
      `,
    tabs`
      G
        https://a/
        https://b/
      https://new/
      `
  ],
  [
    'a tab the file added to a group stays there, not under an ungrouped one',
    tabs`
      G
        https://a/
        https://b/
      `,
    tabs`
      G
        https://a/
        https://b/
        https://c/
      `,
    tabs`
      G
        https://a/
      https://b/
      `,
    tabs`
      G
        https://a/
        https://c/
      https://b/
      `
  ],
  [
    'a group whose tabs were closed, some by each side, goes',
    tabs`
      G
        https://a/
        https://b/
      https://c/
      `,
    tabs`
      G
        https://b/
      https://c/
      `,
    tabs`
      G
        https://a/
      https://c/
      https://new/
      `,
    tabs`
      https://c/
      https://new/
      `
  ],
  [
    'an unnamed group whose tabs were closed, some by each side, goes, without splitting its window',
    tabs`
      https://x/

        https://a/
        https://b/
      https://y/
      `,
    tabs`
      https://x/

        https://b/
      https://y/
      `,
    tabs`
      https://x/

        https://a/
      https://y/
      `,
    tabs`
      https://x/
      https://y/
      `
  ],
  [
    'an unnamed group that goes from the start of a window leaves the gap above it',
    tabs`
      https://x/



        https://a/
        https://b/
      https://y/
      `,
    tabs`
      https://x/



        https://b/
      https://y/
      `,
    tabs`
      https://x/



        https://a/
      https://y/
      `,
    tabs`
      https://x/


      https://y/
      `
  ],
  [
    'an unnamed group that goes from the end of a window leaves the gap below it',
    tabs`
      https://x/

        https://a/
        https://b/

      https://y/
      `,
    tabs`
      https://x/

        https://b/

      https://y/
      `,
    tabs`
      https://x/

        https://a/

      https://y/
      `,
    tabs`
      https://x/

      https://y/
      `
  ],
  [
    'an unnamed group that goes from the start of the file leaves no gap',
    tabs`
        https://a/
        https://b/
      https://y/
      `,
    tabs`
        https://b/
      https://y/
      `,
    tabs`
        https://a/
      https://y/
      `,
    'https://y/\n'
  ],
  [
    'an opened tab stays in its window, before one the file adds',
    'https://x/\n',
    tabs`
      https://x/

      https://y/
      `,
    tabs`
      https://x/
      https://new/
      `,
    tabs`
      https://x/
      https://new/

      https://y/
      `
  ],
  [
    'an opened tab after a group stays in its window, before one the file adds',
    tabs`
      G
        https://a/
      `,
    tabs`
      G
        https://a/

      https://y/
      `,
    tabs`
      G
        https://a/
      https://new/
      `,
    tabs`
      G
        https://a/
      https://new/

      https://y/
      `
  ],
  [
    'an opened tab atop a group the file ungrouped stays in its window',
    tabs`
      https://x/

      G
        https://a/
      `,
    tabs`
      https://x/

      https://a/
      `,
    tabs`
      https://x/

      G
        https://new/
        https://a/
      `,
    tabs`
      https://x/

      https://new/
      https://a/
      `
  ]
] as const)
  test(`three-way: ${name}`, () =>
    expect(merge3(base, file, browser).text).toBe(want))
