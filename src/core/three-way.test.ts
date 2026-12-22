import {expect, test} from 'bun:test'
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

const base =
  'Work\n' +
  '  https://a.example/ A\n' +
  '  https://b.example/ B\n' +
  'Read\n' +
  '  https://c.example/ C\n'

test('three-way: no change on either side keeps base', () => {
  expect(merge3(base, base, base)).toStrictEqual({text: base, lost: []})
})

test("three-way: one side's change is taken whole", () => {
  const edited = base.replace('B\n', 'B\n    note\n')
  expect(merge3(base, edited, base)).toStrictEqual({text: edited, lost: []})
  expect(merge3(base, base, edited)).toStrictEqual({text: edited, lost: []})
})

test('three-way: the decision example: the file wins each conflict', () => {
  const file =
    'Work\n' +
    '  https://a.example/v2 A\n' +
    '  https://b.example/ B\n' +
    '    ask Jill about this.\n' +
    'Later\n' +
    '  https://c.example/ C\n'
  const browser =
    'Work\n' +
    '  https://a.example/login A\n' +
    'Queue\n' +
    '  https://c.example/ C\n'
  expect(merge3(base, file, browser)).toStrictEqual({
    text: file,
    lost: ['  https://a.example/login A', '', 'Queue']
  })
})

test('three-way: edits to neighboring tabs both apply', () => {
  const file = base.replace('/ A', '/ A\n    note')
  const browser = base.replace('  https://b.example/ B\n', '')
  expect(merge3(base, file, browser)).toStrictEqual({
    text:
      'Work\n' +
      '  https://a.example/ A\n' +
      '    note\n' +
      'Read\n' +
      '  https://c.example/ C\n',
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
  const tabs = 'https://a/ A\nhttps://b/ B\nhttps://c/ C\n'
  const file = 'https://a/ A\nhttps://b/ B\n  keep\nhttps://c/ C\n'
  expect(merge3(tabs, file, 'https://c/ C\n')).toStrictEqual({
    text: 'https://b/ B\n  keep\nhttps://c/ C\n',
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
  const browser = 'Work\n  https://a.example/ A\n  https://b.example/ B\n'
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
  const file = 'Work\n  https://a.example/ A\n  https://b.example/ B\n'
  const browser = base + '  https://d.example/\n'
  expect(merge3(base, file, browser)).toStrictEqual({
    text: file,
    lost: ['  https://d.example/']
  })
})

test('three-way: a tab the browser grouped keeps its new indent', () => {
  const flat = 'https://a.example/ A\nhttps://b.example/ B\n'
  const grouped = 'https://a.example/ A\nNew\n  https://b.example/ B\n'
  expect(merge3(flat, flat, grouped).text).toBe(grouped)
})

test(
  'three-way: a tab the browser moved, but the file edited, stays where ' +
    'the file has it, once',
  () => {
    const file = base.replace('/ A', '/ A\n    note')
    const browser =
      'Work\n' +
      '  https://b.example/ B\n' +
      'Read\n' +
      '  https://c.example/ C\n' +
      '  https://a.example/ A\n'
    expect(merge3(base, file, browser)).toStrictEqual({
      text: file,
      lost: ['', '  https://a.example/ A']
    })
  }
)

test('three-way: a tab the browser moved, untouched by the file, moves', () => {
  const browser =
    'Work\n' +
    '  https://b.example/ B\n' +
    'Read\n' +
    '  https://c.example/ C\n' +
    '  https://a.example/ A\n'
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
    const grouped = 'G\n  https://a/ A\nhttps://b/ B\n'
    const file = 'G\n  https://a/ A\n  https://b/ B\n'
    const browser = 'https://a/ A\nhttps://b/ B\n'
    expect(merge3(grouped, file, browser)).toStrictEqual({
      text: file,
      lost: ['', 'https://a/ A']
    })
  }
)

for (const [name, base, file, browser, want] of [
  [
    "a tab the browser ungrouped isn't a replacement for one both closed",
    'https://a/\nG\n  https://b/\n',
    'G\n  https://b/\n',
    'https://b/\n',
    'https://b/\n'
  ],
  [
    'a tab the browser unpinned stays',
    'https://a/\n\npin\n  https://b/\nhttps://c/\n',
    '\npin\n  https://b/\nhttps://c/\n',
    'https://b/\nhttps://c/\n',
    'https://b/\nhttps://c/\n'
  ],
  [
    'a tab the browser took out of an unnamed group stays',
    'https://a/\n\n  https://b/\n',
    '\n  https://b/\n',
    'https://b/\n',
    'https://b/\n'
  ],
  [
    'a tab the browser moved to another window stays',
    'https://a/\nhttps://b/\n\nhttps://c/\nhttps://d/\n',
    'https://a/\nhttps://b/\n\nhttps://d/\n',
    'https://a/\n\nhttps://b/\nhttps://d/\n',
    'https://a/\n\nhttps://b/\nhttps://d/\n'
  ],
  [
    'a tab the browser ungrouped keeps its comments',
    'https://a/\nG\n  https://b/\n    note\n',
    'G\n  https://b/\n    note\n',
    'https://b/\n  note\n',
    'https://b/\n  note\n'
  ],
  [
    'a tab the browser moved into a group the file closed stays put',
    'G\n  https://a/\nhttps://b/\nH\n  https://c/\n',
    'G\n  https://a/\nhttps://b/\n',
    'G\n  https://a/\nH\n  https://b/\n  https://c/\n',
    'G\n  https://a/\nhttps://b/\n'
  ],
  [
    'a tab stays in its group if the group it moved to is gone',
    'https://a/\nG\n  https://b/\nH\n  https://c/\n',
    'https://a/\nG\n  https://b/\n',
    'https://a/\nH\n  https://b/\n  https://c/\n',
    'https://a/\nG\n  https://b/\n'
  ],
  [
    'a tab both sides moved goes where the file has it, once',
    'https://a/\nG\n  https://b/\n  https://c/\nH\n  https://d/\n',
    'https://a/\nG\n  https://c/\nH\n  https://d/\n  https://b/\n',
    'https://b/\nhttps://a/\nG\n  https://c/\nH\n  https://d/\n',
    'https://a/\nG\n  https://c/\nH\n  https://d/\n  https://b/\n'
  ],
  [
    'each side closing a different one of two tabs with a URL keeps one',
    'https://a/\nhttps://b/\nhttps://a/\n',
    'https://b/\nhttps://a/\n',
    'https://a/\nhttps://b/\n',
    'https://b/\nhttps://a/\n'
  ],
  [
    'an opened tab is ungrouped with the tab above it',
    'G\n  https://a/\n  https://b/\n  https://c/\n',
    'G\n  https://a/\nhttps://b/\nhttps://c/\n',
    'G\n  https://a/\n  https://b/\n  https://new/\n  https://c/\n',
    'G\n  https://a/\nhttps://b/\nhttps://new/\nhttps://c/\n'
  ],
  [
    'an opened tab is unpinned with the tab above it',
    'pin\n  https://a/\n  https://b/\n',
    'pin\n  https://a/\nhttps://b/\n',
    'pin\n  https://a/\n  https://b/\n  https://new/\n',
    'pin\n  https://a/\nhttps://b/\nhttps://new/\n'
  ],
  [
    'an opened tab leaves an unnamed group with the tab above it',
    'https://a/\n\n  https://b/\n  https://c/\n',
    'https://a/\nhttps://b/\nhttps://c/\n',
    'https://a/\n\n  https://b/\n  https://new/\n  https://c/\n',
    'https://a/\nhttps://b/\nhttps://new/\nhttps://c/\n'
  ],
  [
    'an opened tab follows the tab above it to another group',
    'G\n  https://a/\n  https://b/\nH\n  https://c/\n',
    'G\n  https://a/\nH\n  https://c/\n  https://b/\n',
    'G\n  https://a/\n  https://b/\n  https://new/\nH\n  https://c/\n',
    'G\n  https://a/\nH\n  https://c/\n  https://b/\n  https://new/\n'
  ],
  [
    'an opened tab follows the tab above it to another window',
    'https://a/\nhttps://b/\n\nhttps://c/\n',
    'https://a/\n\nhttps://c/\nhttps://b/\n',
    'https://a/\nhttps://b/\nhttps://new/\n\nhttps://c/\n',
    'https://a/\n\nhttps://c/\nhttps://b/\nhttps://new/\n'
  ],
  [
    'an opened tab is grouped with the tab above it',
    'https://a/\nhttps://b/\n',
    'G\n  https://a/\n  https://b/\n',
    'https://a/\nhttps://new/\nhttps://b/\n',
    'G\n  https://a/\n  https://new/\n  https://b/\n'
  ],
  [
    'an opened tab stays in its group when the tab above it closes',
    'G\n  https://a/\n  https://b/\n',
    'G\n  https://a/\n',
    'G\n  https://a/\n  https://b/\n  https://new/\n',
    'G\n  https://a/\n  https://new/\n'
  ],
  [
    'an opened tab stays in its group, before a tab the file adds after it',
    'G\n  https://a/\n',
    'G\n  https://a/\nhttps://b/\n',
    'G\n  https://a/\n  https://new/\n',
    'G\n  https://a/\n  https://new/\nhttps://b/\n'
  ],
  [
    'an opened tab atop a group the file ungrouped is ungrouped',
    'https://a/\nG\n  https://b/\n',
    'https://a/\nhttps://b/\n',
    'https://a/\nG\n  https://new/\n  https://b/\n',
    'https://a/\nhttps://new/\nhttps://b/\n'
  ],
  [
    'a tab the file grouped stays grouped, not a comment under an opened one',
    'G\n  https://a/\nhttps://b/\n',
    'G\n  https://a/\n  https://b/\n',
    'G\n  https://a/\nhttps://new/\nhttps://b/\n',
    'G\n  https://a/\n  https://b/\nhttps://new/\n'
  ],
  [
    'a tab the file added to a group stays there, not under an ungrouped one',
    'G\n  https://a/\n  https://b/\n',
    'G\n  https://a/\n  https://b/\n  https://c/\n',
    'G\n  https://a/\nhttps://b/\n',
    'G\n  https://a/\n  https://c/\nhttps://b/\n'
  ],
  [
    'a group whose tabs were closed, some by each side, goes',
    'G\n  https://a/\n  https://b/\nhttps://c/\n',
    'G\n  https://b/\nhttps://c/\n',
    'G\n  https://a/\nhttps://c/\nhttps://new/\n',
    'https://c/\nhttps://new/\n'
  ],
  [
    'an unnamed group whose tabs were closed, some by each side, goes, without splitting its window',
    'https://x/\n\n  https://a/\n  https://b/\nhttps://y/\n',
    'https://x/\n\n  https://b/\nhttps://y/\n',
    'https://x/\n\n  https://a/\nhttps://y/\n',
    'https://x/\nhttps://y/\n'
  ],
  [
    'an unnamed group that goes from the start of a window leaves the gap above it',
    'https://x/\n\n\n\n  https://a/\n  https://b/\nhttps://y/\n',
    'https://x/\n\n\n\n  https://b/\nhttps://y/\n',
    'https://x/\n\n\n\n  https://a/\nhttps://y/\n',
    'https://x/\n\n\nhttps://y/\n'
  ],
  [
    'an unnamed group that goes from the end of a window leaves the gap below it',
    'https://x/\n\n  https://a/\n  https://b/\n\nhttps://y/\n',
    'https://x/\n\n  https://b/\n\nhttps://y/\n',
    'https://x/\n\n  https://a/\n\nhttps://y/\n',
    'https://x/\n\nhttps://y/\n'
  ],
  [
    'an unnamed group that goes from the start of the file leaves no gap',
    '  https://a/\n  https://b/\nhttps://y/\n',
    '  https://b/\nhttps://y/\n',
    '  https://a/\nhttps://y/\n',
    'https://y/\n'
  ],
  [
    'an opened tab stays in its window, before one the file adds',
    'https://x/\n',
    'https://x/\n\nhttps://y/\n',
    'https://x/\nhttps://new/\n',
    'https://x/\nhttps://new/\n\nhttps://y/\n'
  ],
  [
    'an opened tab after a group stays in its window, before one the file adds',
    'G\n  https://a/\n',
    'G\n  https://a/\n\nhttps://y/\n',
    'G\n  https://a/\nhttps://new/\n',
    'G\n  https://a/\nhttps://new/\n\nhttps://y/\n'
  ],
  [
    'an opened tab atop a group the file ungrouped stays in its window',
    'https://x/\n\nG\n  https://a/\n',
    'https://x/\n\nhttps://a/\n',
    'https://x/\n\nG\n  https://new/\n  https://a/\n',
    'https://x/\n\nhttps://new/\nhttps://a/\n'
  ]
] as const)
  test(`three-way: ${name}`, () =>
    expect(merge3(base, file, browser).text).toBe(want))
