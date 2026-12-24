import {expect, test} from 'bun:test'
import {tabs} from '../test/examples.ts'
import {strip} from '../test/strip.ts'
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

const base: string = strip`Work:a Work:b Read:c`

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
      https://a/v2 A
      https://b/ B
        ask Jill about this.
    Later
      https://c/ C
    `
  const browser = tabs`
    Work
      https://a/login A
    Queue
      https://c/ C
    `
  expect(merge3(base, file, browser)).toStrictEqual({
    text: file,
    lost: ['  https://a/login A', '', 'Queue']
  })
})

test('three-way: edits to neighboring tabs both apply', () => {
  const file = base.replace('/ A', '/ A\n    note')
  expect(merge3(base, file, strip`Work:a Read:c`)).toStrictEqual({
    text: tabs`
      Work
        https://a/ A
          note
      Read
        https://c/ C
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
    const browser = named.replace('  https://b/ B\n', '')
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
  const file = tabs`
    https://a/ A
    https://b/ B
      keep
    https://c/ C
    `
  expect(merge3(strip`a b c`, file, strip`c`)).toStrictEqual({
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
  const closed = strip`Work:a Read:c`
  expect(merge3(base, closed, browser)).toStrictEqual({text: closed, lost: []})
})

test('three-way: a tab the browser moved, but the file edited, stays where the file has it, once', () => {
  const file = base.replace('/ A', '/ A\n    note')
  expect(merge3(base, file, strip`Work:b Read:c Read:a`)).toStrictEqual({
    text: file,
    lost: ['', '  https://a/ A']
  })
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

for (const row of [
  {
    name: 'both sides closing the same tab is no conflict',
    base,
    file: strip`Work:a Read:c`,
    browser: strip`Work:a Read:c`,
    want: strip`Work:a Read:c`,
    lost: []
  },
  {
    name: 'a group the browser closed stays for a tab the file added to it',
    base,
    file: strip`Work:a Work:b Read:c Read:d`,
    browser: strip`Work:a Work:b`,
    want: strip`Work:a Work:b Read:c Read:d`,
    lost: ['', '']
  },
  {
    name: 'a group the browser renamed takes a tab the file added',
    base,
    file: strip`Work:a Work:b Read:c Read:d`,
    browser: strip`Work:a Work:b Queue:c`,
    want: strip`Work:a Work:b Queue:c Queue:d`,
    lost: []
  },
  {
    name: 'a group the file closed drops a tab the browser added to it',
    base,
    file: strip`Work:a Work:b`,
    browser: strip`Work:a Work:b Read:c Read:d`,
    want: strip`Work:a Work:b`,
    lost: ['  https://d/ D']
  },
  {
    name: 'a tab the file moved into a group the browser ungrouped keeps the group, rather than reading as a comment',
    base: strip`G:a b`,
    file: strip`G:a G:b`,
    browser: strip`a b`,
    want: strip`G:a G:b`,
    lost: ['', 'https://a/ A']
  }
])
  test(`three-way: ${row.name}`, () =>
    expect(merge3(row.base, row.file, row.browser)).toStrictEqual({
      text: row.want,
      lost: row.lost
    }))

for (const row of [
  {
    name: "tabs added at the same place keep both, the file's first",
    base,
    file: strip`Work:a Work:b Work:f Read:c`,
    browser: strip`Work:a Work:b Work:x Read:c`,
    want: strip`Work:a Work:b Work:f Work:x Read:c`
  },
  {
    name: 'a tab the browser grouped keeps its new indent',
    base: strip`a b`,
    file: strip`a b`,
    browser: strip`a New:b`,
    want: strip`a New:b`
  },
  {
    name: 'a tab the browser moved, untouched by the file, moves',
    base,
    file: base,
    browser: strip`Work:b Read:c Read:a`,
    want: strip`Work:b Read:c Read:a`
  },
  {
    name: "a tab the browser ungrouped isn't a replacement for one both closed",
    base: strip`a G:b`,
    file: strip`G:b`,
    browser: strip`b`,
    want: strip`b`
  },
  {
    name: 'a tab the browser unpinned stays',
    base: strip`a | pin:b c`,
    file: tabs`

      pin
        https://b/ B
      https://c/ C
      `,
    browser: strip`b c`,
    want: strip`b c`
  },
  {
    name: 'a tab the browser took out of an unnamed group stays',
    base: strip`a :b`,
    file: tabs`

        https://b/ B
      `,
    browser: strip`b`,
    want: strip`b`
  },
  {
    name: 'a tab the browser moved to another window stays',
    base: strip`a b | c d`,
    file: strip`a b | d`,
    browser: strip`a | b d`,
    want: strip`a | b d`
  },
  {
    name: 'a tab the browser ungrouped keeps its comments',
    base: tabs`
      https://a/
      G
        https://b/
          note
      `,
    file: tabs`
      G
        https://b/
          note
      `,
    browser: tabs`
      https://b/
        note
      `,
    want: tabs`
      https://b/
        note
      `
  },
  {
    name: 'a tab the browser moved into a group the file closed stays put',
    base: strip`G:a b H:c`,
    file: strip`G:a b`,
    browser: strip`G:a H:b H:c`,
    want: strip`G:a b`
  },
  {
    name: 'a tab stays in its group if the group it moved to is gone',
    base: strip`a G:b H:c`,
    file: strip`a G:b`,
    browser: strip`a H:b H:c`,
    want: strip`a G:b`
  },
  {
    name: 'a tab both sides moved goes where the file has it, once',
    base: strip`a G:b G:c H:d`,
    file: strip`a G:c H:d H:b`,
    browser: strip`b a G:c H:d`,
    want: strip`a G:c H:d H:b`
  },
  {
    name: 'each side closing a different one of two tabs with a URL keeps one',
    base: strip`a b a`,
    file: strip`b a`,
    browser: strip`a b`,
    want: strip`b a`
  },
  {
    name: 'an opened tab is ungrouped with the tab above it',
    base: strip`G:a G:b G:c`,
    file: strip`G:a b c`,
    browser: strip`G:a G:b G:new G:c`,
    want: strip`G:a b new c`
  },
  {
    name: 'an opened tab is unpinned with the tab above it',
    base: strip`pin:a pin:b`,
    file: strip`pin:a b`,
    browser: strip`pin:a pin:b pin:new`,
    want: strip`pin:a b new`
  },
  {
    name: 'an opened tab leaves an unnamed group with the tab above it',
    base: strip`a :b :c`,
    file: strip`a b c`,
    browser: strip`a :b :new :c`,
    want: strip`a b new c`
  },
  {
    name: 'an opened tab follows the tab above it to another group',
    base: strip`G:a G:b H:c`,
    file: strip`G:a H:c H:b`,
    browser: strip`G:a G:b G:new H:c`,
    want: strip`G:a H:c H:b H:new`
  },
  {
    name: 'an opened tab follows the tab above it to another window',
    base: strip`a b | c`,
    file: strip`a | c b`,
    browser: strip`a b new | c`,
    want: strip`a | c b new`
  },
  {
    name: 'an opened tab is grouped with the tab above it',
    base: strip`a b`,
    file: strip`G:a G:b`,
    browser: strip`a new b`,
    want: strip`G:a G:new G:b`
  },
  {
    name: 'an opened tab stays in its group when the tab above it closes',
    base: strip`G:a G:b`,
    file: strip`G:a`,
    browser: strip`G:a G:b G:new`,
    want: strip`G:a G:new`
  },
  {
    name: 'an opened tab stays in its group, before a tab the file adds after it',
    base: strip`G:a`,
    file: strip`G:a b`,
    browser: strip`G:a G:new`,
    want: strip`G:a G:new b`
  },
  {
    name: 'an opened tab atop a group the file ungrouped is ungrouped',
    base: strip`a G:b`,
    file: strip`a b`,
    browser: strip`a G:new G:b`,
    want: strip`a new b`
  },
  {
    name: 'a tab the file grouped stays grouped, not a comment under an opened one',
    base: strip`G:a b`,
    file: strip`G:a G:b`,
    browser: strip`G:a new b`,
    want: strip`G:a G:b new`
  },
  {
    name: 'a tab the file added to a group stays there, not under an ungrouped one',
    base: strip`G:a G:b`,
    file: strip`G:a G:b G:c`,
    browser: strip`G:a b`,
    want: strip`G:a G:c b`
  },
  {
    name: 'a group whose tabs were closed, some by each side, goes',
    base: strip`G:a G:b c`,
    file: strip`G:b c`,
    browser: strip`G:a c new`,
    want: strip`c new`
  },
  {
    name: 'an unnamed group whose tabs were closed, some by each side, goes, without splitting its window',
    base: strip`x :a :b y`,
    file: strip`x :b y`,
    browser: strip`x :a y`,
    want: strip`x y`
  },
  {
    name: 'an unnamed group that goes from the start of a window leaves the gap above it',
    base: tabs`
      https://x/



        https://a/
        https://b/
      https://y/
      `,
    file: tabs`
      https://x/



        https://b/
      https://y/
      `,
    browser: tabs`
      https://x/



        https://a/
      https://y/
      `,
    want: tabs`
      https://x/


      https://y/
      `
  },
  {
    name: 'an unnamed group that goes from the end of a window leaves the gap below it',
    base: strip`x :a :b | y`,
    file: strip`x :b | y`,
    browser: strip`x :a | y`,
    want: strip`x | y`
  },
  {
    name: 'an unnamed group that goes from the start of the file leaves no gap',
    base: strip`:a :b y`,
    file: strip`:b y`,
    browser: strip`:a y`,
    want: strip`y`
  },
  {
    name: 'an opened tab stays in its window, before one the file adds',
    base: strip`x`,
    file: strip`x | y`,
    browser: strip`x new`,
    want: strip`x new | y`
  },
  {
    name: 'an opened tab after a group stays in its window, before one the file adds',
    base: strip`G:a`,
    file: strip`G:a | y`,
    browser: strip`G:a new`,
    want: strip`G:a new | y`
  },
  {
    name: 'an opened tab atop a group the file ungrouped stays in its window',
    base: strip`x | G:a`,
    file: strip`x | a`,
    browser: strip`x | G:new G:a`,
    want: strip`x | new a`
  }
])
  test(`three-way: ${row.name}`, () =>
    expect(merge3(row.base, row.file, row.browser).text).toBe(row.want))
