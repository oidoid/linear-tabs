import {expect, test} from 'bun:test'
import {example, roundTrip, tabs} from '../test/examples.ts'
import {fmtReading} from '../test/reading.ts'
import {parse} from './parse.ts'

example(
  'lines: mixed endings, tab indents, and no final newline',
  tabs`
https://a.example/ A␍
reading
⇥https://b.example/ B␍
␣␣⇥comment indented by two spaces and a tab
⇥https://c.example/ C
␣⇥␍
https://d.example/ D␄
`,
  tabs`
win
  tab 'A' https://a.example/
  group 'reading'
    tab 'B' https://b.example/
      comment 'comment indented by two spaces and a tab'
    tab 'C' https://c.example/
win
  tab 'D' https://d.example/
`
)

example(
  'lines: a stray space after a level is E3',
  tabs`
reading
␣␣␣https://a.example/ A
`,
  tabs`
error 2 E3 'uneven indent: a level is two spaces or one tab'
`
)

example(
  'tab-lines: titles and the whitespace around them',
  tabs`
https://a.example/
https://b.example/ Docs
https://c.example/⇥Tab-separated
https://d.example/␣␣⇥␣Run of whitespace
https://e.example/ Two␣␣spaces
https://f.example/ a · b https://x.example/
https://g.example/ Trailing whitespace␣⇥
https://h.example/␣␣
https://i.example/Title
`,
  tabs`
win
  tab '' https://a.example/
  tab 'Docs' https://b.example/
  tab 'Tab-separated' https://c.example/
  tab 'Run of whitespace' https://d.example/
  tab 'Two␣␣spaces' https://e.example/
  tab 'a · b https://x.example/' https://f.example/
  tab 'Trailing whitespace' https://g.example/
  tab '' https://h.example/
  tab '' https://i.example/Title
`
)

example(
  'tab-lines: quotes and apostrophes in titles, names, and comments',
  tabs`
https://a.example/ Ann's "A"
  it's a "comment"
Bob's "work"
  https://b.example/ B
`,
  tabs`
win
  tab 'Ann\'s "A"' https://a.example/
    comment 'it\'s a "comment"'
  group 'Bob\'s "work"'
    tab 'B' https://b.example/
`
)

example(
  "lines-at-indent-0: a line's own text decides",
  tabs`
https://a.example/ A
  https://b.example/ B is a comment, not a tab
Docs https://x.example/
  https://c.example/ C
example.com
  https://d.example/ D
`,
  tabs`
win
  tab 'A' https://a.example/
    comment 'https://b.example/ B is a comment, not a tab'
  group 'Docs https://x.example/'
    tab 'C' https://c.example/
  group 'example.com'
    tab 'D' https://d.example/
`
)

example(
  'lines-at-indent-0: a group name with no tab is E1',
  tabs`
https://a.example/ A
example.com notes
`,
  tabs`
error 2 E1 'group "example.com notes" has no indented tab after it; URLs need a scheme, eg https://example.com'
`
)

example(
  'lines-at-indent-0: a first word that is only a scheme starts a group name',
  tabs`
Work:
  https://a.example/ A
Work: Q3
  about:blank
  https://b.example/ B
File: taxes
  https://c.example/ C
`,
  tabs`
win
  group 'Work:'
    tab 'A' https://a.example/
  group 'Work: Q3'
    tab '' about:blank
    tab 'B' https://b.example/
  group 'File: taxes'
    tab 'C' https://c.example/
`
)

for (const row of [
  {in: 'Work: Q3', want: 'Work: Q3'},
  {in: 'Work:\tQ3', want: 'Work:\tQ3'},
  {in: 'Work:\u00a0Q3', want: 'Work:\u00a0Q3'},
  {in: 'Work:', want: 'Work:'},
  {in: 'Work: ', want: 'Work:'},
  {in: 'data:', want: 'data:'},
  {in: 'Work:Q3', want: undefined}
] as const)
  test(`lines-at-indent-0: ${JSON.stringify(row.in)} is a ${row.want == null ? 'tab' : 'group name'}`, () => {
    const result = parse(`${row.in}\n  https://a/ A\n`)
    const node = result.type === 'Doc' ? result.wins[0]?.nodes[0] : undefined
    expect(node?.type).toBe(row.want == null ? 'Tab' : 'Group')
    if (node?.type === 'Group') expect(node.name).toBe(row.want!)
  })

for (const row of [
  {in: 'Work \t', want: 'Work'},
  {in: 'Work\\ ', want: 'Work '},
  {in: 'Work\\  \t', want: 'Work '},
  {in: 'Work\\\t ', want: 'Work\t'},
  {in: 'Work\\\\ ', want: 'Work\\'},
  {in: 'Work\\\\\\ ', want: 'Work\\ '},
  {in: 'Work\\', want: 'Work\\'},
  {in: '\\ Work', want: ' Work'},
  {in: '\\ ', want: ' '},
  {in: 'a\\nb\\rc', want: 'a\nb\rc'},
  {in: 'a\\\\nb', want: 'a\\nb'},
  {in: 'a\\bc', want: 'abc'}
] as const)
  test(`group-names: ${JSON.stringify(row.in)} is ${JSON.stringify(row.want)}`, () => {
    const result = parse(`${row.in}\n  https://a/ A\n`)
    const node = result.type === 'Doc' ? result.wins[0]?.nodes[0] : undefined
    expect(node?.type === 'Group' && node.name).toBe(row.want)
  })

test('group-names: an error shows a name on one line, as typed', () => {
  expect(parse('a\\nb\\  \n')).toStrictEqual({
    type: 'Failed',
    errors: [
      {
        line: 1,
        code: 'E1',
        msg: 'group "a\\nb\\ " has no indented tab after it'
      }
    ]
  })
})

example(
  'lines-at-indent-0: a URL with no // is a tab, even over a URL',
  tabs`
about:blank
  https://a.example/
mailto:a@example.com
  TODO: reply
localhost:3000
  https://b.example/ B
`,
  tabs`
win
  tab '' about:blank
    comment 'https://a.example/'
  tab '' mailto:a@example.com
    comment 'TODO: reply'
  tab '' localhost:3000
    comment 'https://b.example/ B'
`
)

example(
  'lines-at-indent-0: Work: Q3 with its tabs deleted is E1',
  tabs`
https://a.example/ A
Work: Q3
`,
  tabs`
error 2 E1 'group "Work: Q3" has no indented tab after it'
`
)

example(
  'lines-at-indent-0: Work: Q3 over a tab missing its indent is E1',
  tabs`
Work: Q3
https://a.example/ A
  https://b.example/ B
`,
  tabs`
error 1 E1 'group "Work: Q3" has no indented tab after it'
`
)

for (const row of [
  {in: 'data:\n', want: 'Tab'},
  {in: 'data:\n  hello\n', want: 'Tab'},
  {in: 'data:\n  \\\n', want: 'Tab'},
  {in: 'data:\n  \\hello:\n', want: 'Tab'},
  {in: 'data:\n  \\example.com\n', want: 'Tab'},
  {in: 'data:\n  TODO: x\n', want: 'Tab'},
  // only a URL under it makes a group, and a blank line isn't one.
  {in: 'data:\n  \n', want: 'Tab'},
  {in: 'data:\n\n  https://a/\n', want: 'Tab'},
  {in: 'data:\n  \u00a0\n  https://a/\n', want: 'Tab'},
  {in: 'data:\n  hello:\n', want: 'Group'},
  {in: 'data:\n  https://a/\n', want: 'Group'},
  // any line under it, not just the next.
  {in: 'data:\n  hello\n  https://a/\n', want: 'E2 line 2'},
  {in: 'data:\n    https://a/\n', want: 'E3 line 2'},
  {in: 'data:\n  hello\n  hello:\n', want: 'E2 line 2'}
] as const)
  test(`only-a-scheme: ${JSON.stringify(row.in)} is ${row.want}`, () => {
    const result = parse(row.in)
    expect(
      result.type === 'Doc'
        ? result.wins[0]!.nodes[0]!.type
        : result.errors.map(err => `${err.code} line ${err.line}`).join()
    ).toBe(row.want)
  })

example(
  'only-a-scheme: lines after it at indent 0 are their own',
  tabs`
Work:
https://a.example.com
  https://b.example.com

about:
https://a.example.com
  todo:read.
`,
  tabs`
win
  tab '' work:
  tab '' https://a.example.com/
    comment 'https://b.example.com'
win
  tab '' about:
  tab '' https://a.example.com/
    comment 'todo:read.'
`
)

example(
  'only-a-scheme: a host with no scheme under it is a comment',
  tabs`
Work:
  a.example.com
`,
  tabs`
win
  tab '' work:
    comment 'a.example.com'
`
)

example(
  'only-a-scheme: a tab in a group, and a group nested in one',
  tabs`
Work:
  data:
    note
    \https://a.example/
  data:
    https://b.example/
`,
  tabs`
error 5 E2 'expected a tab in a group: a URL, then an optional title'
`
)

example(
  'groups: tabs at indent level 1 and comments deeper',
  tabs`
reading
  https://bun.sh/ Bun
    a comment
    https://nodejs.org/ Node, in a comment
  https://deno.com/ Deno
other
⇥https://a.example/ A
⇥⇥tab-indented comment
https://b.example/ B
`,
  tabs`
win
  group 'reading'
    tab 'Bun' https://bun.sh/
      comment 'a comment'
      comment 'https://nodejs.org/ Node, in a comment'
    tab 'Deno' https://deno.com/
  group 'other'
    tab 'A' https://a.example/
      comment 'tab-indented comment'
  tab 'B' https://b.example/
`
)

example(
  'groups: a non-tab line at indent level 1 is E2',
  tabs`
reading
  https://a.example/ A
  notes
`,
  tabs`
error 3 E2 'expected a tab in a group: a URL, then an optional title'
`
)

example(
  "groups: TODO: x at a tab's indent is E2",
  tabs`
reading
  TODO: x
  https://a.example/ A
    TODO: y
`,
  tabs`
error 2 E2 'expected a tab in a group: a URL, then an optional title'
`
)

example(
  'groups: a nested group is one E2',
  tabs`
reading
  sub
    https://a.example/ A
`,
  tabs`
error 2 E2 'expected a tab in a group: a URL, then an optional title'
`
)

example(
  "groups: a comment before a group's first tab is E3",
  tabs`
reading
    a comment before any tab
  https://a.example/ A
`,
  tabs`
error 2 E3 'comment before the group\'s first tab'
`
)

example(
  "unnamed-groups-and-blank-lines: an unnamed group's first line must be a tab",
  tabs`
https://a.example/ A

  notes
`,
  tabs`
error 3 E2 'expected a tab in a group: a URL, then an optional title'
`
)

example(
  'windows: blank lines separate windows',
  tabs`


https://a.example/ A

https://b.example/ B


https://c.example/ C
␣⇥
https://d.example/ D


`,
  tabs`
win
  tab 'A' https://a.example/
win
  tab 'B' https://b.example/
win
  tab 'C' https://c.example/
win
  tab 'D' https://d.example/
`
)

// `~` stands for the whitespace.
for (const space of ['\u00a0', '\u2003', '\u3000', '\ufeff'])
  for (const row of [
    {name: 'between windows', in: 'https://a/ A\n~\nhttps://b/ B\n'},
    {name: 'over indented tabs', in: 'https://a/ A\n~\n  https://b/ B\n'},
    {name: 'in a group', in: 'Work\n  https://a/\n  ~\n  https://b/\n'},
    {name: 'under a tab', in: 'https://a/ A\n  ~\nhttps://b/ B\n'},
    {name: 'first', in: '~\nhttps://a/ A\n'},
    {name: 'last', in: 'https://a/ A\n~'},
    {name: 'alone', in: '~\n'},
    {name: 'in a CR LF file', in: 'https://a/\r\n~\r\nhttps://b/\r\n'}
  ] as const)
    test(`blank-lines: a line of only U+${space.charCodeAt(0).toString(16)} ${row.name} is blank`, () => {
      expect(fmtReading(parse(row.in.replace('~', space)))).toBe(
        fmtReading(parse(row.in.replace('~', '')))
      )
    })

example(
  'pinned-tabs: only a first group named pin is pinned',
  tabs`
Pin
  https://mail.example/ Mail
https://a.example/ A
pin
  https://b.example/ B

PIN
  https://cal.example/ Cal

Pinned
  https://d.example/ D
`,
  tabs`
win
  pinned
    tab 'Mail' https://mail.example/
  tab 'A' https://a.example/
  group 'pin'
    tab 'B' https://b.example/
win
  pinned
    tab 'Cal' https://cal.example/
win
  group 'Pinned'
    tab 'D' https://d.example/
`
)

example(
  'group-name-escapes: escapes in group names',
  tabs`
\pin
  https://p.example/ P
Work\:
  https://a.example/ A
Todo\: later
  https://b.example/ B
https\://x.example/ notes
  https://c.example/ C
a\\b and \x
  https://d.example/ D
trailing\
  https://e.example/ E
Todo\:later
  https://f.example/ F
Todo:later
  https://g.example/ G
`,
  tabs`
win
  group 'pin'
    tab 'P' https://p.example/
  group 'Work:'
    tab 'A' https://a.example/
  group 'Todo: later'
    tab 'B' https://b.example/
  group 'https://x.example/ notes'
    tab 'C' https://c.example/
  group 'a\\b and x'
    tab 'D' https://d.example/
  group 'trailing\\'
    tab 'E' https://e.example/
  group 'Todo:later'
    tab 'F' https://f.example/
  tab '' todo:later
    comment 'https://g.example/ G'
`
)

example(
  'empty-files: an empty file is one new tab',
  tabs`
`,
  tabs`
win
  tab '' about:blank
`
)

example(
  'empty-files: a blank file is one new tab',
  tabs`

␣⇥

`,
  tabs`
win
  tab '' about:blank
`
)

example(
  'errors: every error is reported, in line order',
  tabs`
example.com
reading
  notes
https://a.example/ A
␣stray
`,
  tabs`
error 1 E1 'group "example.com" has no indented tab after it; URLs need a scheme, eg https://example.com'
error 3 E2 'expected a tab in a group: a URL, then an optional title'
error 5 E3 'indented line under a tab with no whole indent level'
`
)

example(
  'round-trip: outer blank lines dropped and CR LF kept',
  tabs`

Pin␍
⇥https://mail.example/ Mail␍
https://a.example/ A
  note with trailing spaces␣␣
␍
reading␍
  https://b.example/ B␍

`,
  tabs`
win
  pinned
    tab 'Mail' https://mail.example/
  tab 'A' https://a.example/
    comment 'note with trailing spaces␣␣'
win
  group 'reading'
    tab 'B' https://b.example/
`,
  tabs`
Pin␍
␣␣https://mail.example/ Mail␍
https://a.example/ A␍
  note with trailing spaces␣␣␍
␍
reading␍
  https://b.example/ B␍
`
)

example(
  'round-trip: a tie uses LF and a missing final newline stays missing',
  tabs`
https://a.example/ A␍
https://b.example/ B
https://c.example/ C␄
`,
  tabs`
win
  tab 'A' https://a.example/
  tab 'B' https://b.example/
  tab 'C' https://c.example/
`,
  tabs`
https://a.example/ A
https://b.example/ B
https://c.example/ C␄
`
)

roundTrip(
  'round-trip: windows',
  tabs`
https://a.example/ A

https://b.example/ B


https://c.example/ C
`
)

roundTrip(
  'round-trip: pinned tabs',
  tabs`
pin
  https://mail.example/ Mail
  https://cal.example/ Calendar
https://a.example/ A
`
)

roundTrip(
  'round-trip: named groups',
  tabs`
Reading
  https://a.example/ A
  https://b.example/
Work stuff
  https://c.example/ C – “quoted”
`
)

roundTrip(
  'round-trip: comments',
  tabs`
https://a.example/ A
  under a top-level tab␣␣
    deeper
work
  https://b.example/ B
    under a grouped tab
      deeper still
`
)

roundTrip(
  'round-trip: blank lines and unnamed groups',
  tabs`
https://a.example/ A

  https://b.example/ unnamed, same window


  https://c.example/ unnamed, new window
`
)

roundTrip(
  'round-trip: a blank line of a no-break space between windows',
  'https://a.example/ A\n\u00a0\nhttps://b.example/ B\n'
)

roundTrip(
  'round-trip: no final newline',
  tabs`
work
  https://a.example/ A␄
`
)

roundTrip(
  'round-trip: CR LF',
  tabs`
pin␍
  https://a.example/ A␍
␍
https://b.example/ B␍
  a comment␍
`
)

roundTrip(
  'round-trip: CR LF and no final newline',
  tabs`
https://a.example/ A␍
https://b.example/ B␄
`
)

roundTrip(
  'round-trip: group name escapes',
  tabs`
\pin
  https://a.example/ A
https\://b.example/ notes
  https://b.example/ B
a\\b
  https://c.example/ C
`
)

example(
  'writing: a file written from the browser',
  tabs`
pin
  https://mail.example/ Mail
https://a.example/
data:text/plain,hi%20there Docs
  my comment
reading
  https://b.example/ B
    note under a grouped tab

  https://c.example/ C


  https://d.example/ D
`,
  tabs`
win
  pinned
    tab 'Mail' https://mail.example/
  tab '' https://a.example/
  tab 'Docs' data:text/plain,hi%20there
    comment 'my comment'
  group 'reading'
    tab 'B' https://b.example/
      comment 'note under a grouped tab'
  unnamed
    tab 'C' https://c.example/
win
  unnamed
    tab 'D' https://d.example/
`
)

example(
  'known-misreads: chrome://newtab/ alone is written back empty',
  tabs`
chrome://newtab/ New Tab
`,
  tabs`
win
  tab 'New Tab' chrome://newtab/
`,
  tabs`
`
)

example(
  'known-misreads: about:blank alone is written back empty',
  tabs`
about:blank
`,
  tabs`
win
  tab '' about:blank
`,
  tabs`
`
)

example(
  'empty-files: about:blank first in a pinned group is a new tab',
  tabs`
Pin
  about:blank
`,
  tabs`
win
  pinned
    tab '' about:blank
`
)

example(
  'empty-files: about:blank opening the file is a new tab in an unnamed group',
  tabs`
␣␣about:blank
`,
  tabs`
win
  unnamed
    tab '' about:blank
`
)

example(
  'empty-files: a lone backslash is E2, even first in a group',
  tabs`
work
  \
`,
  tabs`
error 2 E2 'expected a tab in a group: a URL, then an optional title'
`
)
