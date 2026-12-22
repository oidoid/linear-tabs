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
    {kind: 'Blank', lines: ['']},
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
