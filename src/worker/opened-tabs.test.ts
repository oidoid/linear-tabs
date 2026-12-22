import {expect, setSystemTime, test} from 'bun:test'
import type {Snap} from '../core/model.ts'
import {noGroupID} from '../core/model.ts'
import {OpenedTabs, restoreWaitMillis} from './opened-tabs.ts'

/**
 * a start opened tabs 1 to 3, `a`, `b`, and `c`, showing 1. each step is a tab
 * switched to, or what's open next, each tab as its ID and page.
 */
for (const row of [
  {
    name: 'every tab restored',
    in: [['1a', '2b', '3c', '4a', '5b', '6c']],
    want: ['1→4', '2→5', '3→6']
  },
  {
    name: 'every tab restored, with tabs the file lacks',
    in: [['1a', '2b', '3c', '4a', '5x', '6b']],
    want: ['1→4', '2→6']
  },
  {
    name: 'one copy opened by hand',
    in: [['1a', '2b', '3c', '4a']],
    want: []
  },
  {
    name: 'copies opened by hand, one at a time',
    in: [
      ['1a', '2b', '3c', '4a'],
      ['1a', '2b', '3c', '4a', '5b']
    ],
    want: []
  },
  {
    name: 'other pages opened together',
    in: [['1a', '2b', '3c', '4x', '5y']],
    want: []
  },
  {
    name: 'new tabs',
    in: [
      ['1chrome://newtab/', '2chrome://newtab/', '4chrome://newtab/'],
      ['1chrome://newtab/', '2chrome://newtab/', '5chrome://newtab/']
    ],
    want: []
  },
  {
    name: 'a tab switched to since',
    in: [2, ['1a', '2b', '3c', '4a', '5b', '6c']],
    want: ['1→4', '3→6']
  },
  {
    name: 'the tab shown first, reported again',
    in: [1, ['1a', '2b', '3c', '4a', '5b', '6c']],
    want: ['1→4', '2→5', '3→6']
  },
  {
    name: 'the tab shown first, switched back to',
    in: [2, 1, ['1a', '2b', '3c', '4a', '5b', '6c']],
    want: []
  },
  {
    name: 'a tab gone to another page since',
    in: [['1x', '2b', '3c', '4a', '5b', '6c']],
    want: ['2→5', '3→6']
  },
  {
    name: 'a tab closed since',
    in: [['1a', '3c', '4a', '5b', '6c']],
    want: ['1→4', '3→6']
  },
  {
    name: 'a page the file lists twice, restored once',
    in: [['1a', '2a', '3c', '4a', '5c']],
    want: ['1→4', '3→5']
  }
])
  test(`opened tabs: ${row.name}`, () => {
    const opened = new OpenedTabs()
    opened.onStart([1, 2, 3], newSnap(['1a', '2b', '3c']))
    let got: string[] = []
    for (const step of row.in)
      if (typeof step === 'number') opened.onActivated(9, step)
      else got = takeDoubles(opened, step)
    expect(got).toStrictEqual([...row.want])
  })

test('opened tabs: a tab open before the start is never a double', () => {
  const opened = new OpenedTabs()
  opened.onStart([2, 3], newSnap(['1a', '2b', '3c']))
  expect(
    takeDoubles(opened, ['1a', '2b', '3c', '4a', '5b', '6c'])
  ).toStrictEqual(['2→5', '3→6'])
})

for (const row of [
  {name: 'two others', in: ['4a', '5b', '6c'], want: ['1→4', '2→5', '3→6']},
  {name: 'one other', in: ['4a', '5b'], want: []}
])
  test(`opened tabs: a pinned tab Chromium opened, restored with ${row.name}`, () => {
    const opened = new OpenedTabs()
    const snap = newSnap(['1a', '2b', '3c'])
    snap.wins[0]!.tabs[0]!.pinned = true
    opened.onStart([2, 3], snap)
    expect(takeDoubles(opened, ['1a', '2b', '3c', ...row.in])).toStrictEqual(
      row.want
    )
  })

test('opened tabs: a file with one tab', () => {
  const opened = new OpenedTabs()
  opened.onStart([1], newSnap(['1a']))
  expect(takeDoubles(opened, ['1a', '2a'])).toStrictEqual([])
})

for (const row of [
  {name: 'soon after a start', in: restoreWaitMillis, want: ['1→4', '2→5']},
  {name: 'later', in: restoreWaitMillis + 1, want: []}
])
  test(`opened tabs: a bookmark folder opened ${row.name}`, () => {
    const now = Date.now()
    try {
      setSystemTime(now)
      const opened = new OpenedTabs()
      opened.onStart([1, 2, 3], newSnap(['1a', '2b', '3c']))
      setSystemTime(now + row.in)
      expect(takeDoubles(opened, ['1a', '2b', '3c', '4a', '5b'])).toStrictEqual(
        row.want
      )
    } finally {
      setSystemTime()
    }
  })

function takeDoubles(opened: OpenedTabs, tabs: readonly string[]): string[] {
  return opened
    .takeDoubles(newSnap(tabs))
    .map(double => `${double.openedID}→${double.restoredID}`)
}

/** one window, 9, each tab a one-digit ID and its URL. */
function newSnap(tabs: readonly string[]): Snap {
  return {
    wins: [
      {
        id: 9,
        activeTabID: 1,
        tabs: tabs.map(tab => ({
          id: Number(tab[0]),
          url: tab.slice(1),
          title: '',
          pinned: false,
          groupID: noGroupID
        }))
      }
    ],
    groups: []
  }
}
