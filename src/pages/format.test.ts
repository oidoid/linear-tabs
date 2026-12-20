import {expect, test} from 'bun:test'
import type {Change, ConfirmOrigin} from '../worker/store.ts'
import {
  formatBackupChange,
  formatChangeLabel,
  formatChangesLabel,
  formatClearBackups,
  formatConfirm,
  formatConfirmButtonClass,
  formatConfirmIntro,
  formatNoChanges,
  formatOtherItems,
  statusNodes,
  statusText
} from './format.ts'

test('format: a status name renders as <strong> text, never markup', () => {
  const created: string[] = []
  const doc = {
    createTextNode: (text: string) => ({text}),
    createElement: (tag: string) => {
      created.push(tag)
      const el = {
        tag,
        textContent: '',
        children: [] as unknown[],
        appendChild: (child: unknown) => (el.children.push(child), child)
      }
      return el
    }
  } as unknown as Document
  const nodes = statusNodes(['Syncing ', {name: '<b>x</b>.tabs'}, '.'], doc)
  expect(created).toStrictEqual(['strong', 'code'])
  expect(nodes).toEqual([
    {text: 'Syncing '},
    expect.objectContaining({
      tag: 'strong',
      textContent: '',
      children: [
        expect.objectContaining({tag: 'code', textContent: '<b>x</b>.tabs'})
      ]
    }),
    {text: '.'}
  ] as unknown as Node[])
})

/** a side of tabs and windows with n tabs. */
function side(tabs: number, wins: number): Change {
  return {tabs, wins}
}

for (const [label, closing, opening, want] of [
  [
    'a big close',
    side(13, 1),
    undefined,
    {question: 'Close 1 window and 13 tabs?', button: 'Apply'}
  ],
  [
    'a big open',
    undefined,
    side(12, 1),
    {question: 'Open 1 window and 12 tabs?', button: 'Apply'}
  ],
  [
    'a window of one tab',
    undefined,
    side(1, 1),
    {question: 'Open 1 window and 1 tab?', button: 'Apply'}
  ],
  [
    'both',
    side(11, 0),
    side(12, 2),
    {
      question: 'Close 11 tabs and open 2 windows and 12 tabs?',
      button: 'Apply'
    }
  ]
] as const)
  test(`format: confirm for ${label}`, () => {
    const {question, button} = formatConfirm({
      hash: 'h',
      lines: [],
      closing,
      opening,
      closingTabIDs: [],
      firstApply: undefined,
      origin: {type: 'Edit', filename: 'linear.tabs'}
    })
    expect({question: statusText(question), button}).toStrictEqual(want)
  })

for (const [verb, change, want] of [
  ['Closes', side(2, 1), 'Closes 1 window, 2 tabs'],
  ['Opens', side(12, 0), 'Opens 12 tabs'],
  ['Closes', side(0, 1), 'Closes 1 window']
] as const)
  test(`format: a list label counts its ${verb} side`, () => {
    expect(formatChangeLabel(verb, change)).toBe(want)
  })

for (const [closing, want] of [
  [side(2, 0), 'Close 2 tabs?'],
  [side(0, 1), 'Close 1 window?'],
  [side(2, 1), 'Close 1 window and 2 tabs?']
] as const)
  test(
    `format: a close heading names windows first and leaves out zeros: ` +
      `${want}`,
    () => {
      expect(
        formatConfirm({
          hash: 'h',
          lines: [],
          closing,
          opening: undefined,
          closingTabIDs: [],
          firstApply: undefined,
          origin: {type: 'Edit', filename: 'linear.tabs'}
        }).question
      ).toStrictEqual([want])
    }
  )

test('format: a newly loaded file asks to apply it, by name', () => {
  expect(
    formatConfirm({
      hash: 'h',
      lines: [],
      closing: side(1, 0),
      opening: undefined,
      closingTabIDs: [],
      firstApply: {filename: 'linear.tabs', moves: 0, pins: 0, groups: 0},
      origin: {type: 'FirstApply', filename: 'linear.tabs'}
    })
  ).toStrictEqual({
    question: ['Apply ', {name: 'linear.tabs'}, ' to the browser?'],
    button: 'Apply'
  })
})

test(
  'format: the confirm intro names a newly loaded file, and says Cancel ' +
    'unsyncs it, by name',
  () => {
    const cancel = [
      ' Cancel unsyncs the ',
      {name: 'linear.tabs'},
      ' file and changes nothing; open it again to resync.'
    ]
    expect(
      formatConfirmIntro({
        hash: 'h',
        lines: [],
        closing: side(1, 0),
        opening: undefined,
        closingTabIDs: [],
        firstApply: {filename: 'linear.tabs', moves: 0, pins: 0, groups: 0},
        origin: {type: 'FirstApply', filename: 'linear.tabs'}
      })
    ).toStrictEqual([
      {name: 'linear.tabs'},
      ' was just loaded, so Linear Tabs asks before making the browser ' +
        'match it.',
      ...cancel
    ])
    expect(
      formatConfirmIntro({
        hash: 'h',
        lines: [],
        closing: side(11, 0),
        opening: undefined,
        closingTabIDs: [],
        firstApply: undefined,
        origin: {type: 'Edit', filename: 'linear.tabs'}
      })
    ).toStrictEqual(['Your file edit would make these changes.', ...cancel])
  }
)

test(
  'format: a newly loaded file lists ' + 'its moves, pins, and group changes',
  () => {
    expect(
      formatOtherItems({filename: 'linear.tabs', moves: 2, pins: 1, groups: 3})
    ).toStrictEqual([
      'Moves 2 tabs or groups.',
      'Pins or unpins 1 tab.',
      'Groups, ungroups, or renames the groups of 3 tabs.'
    ])
    expect(
      formatOtherItems({filename: 'linear.tabs', moves: 0, pins: 0, groups: 0})
    ).toStrictEqual([])
  }
)

test(
  'format: the diff label counts both sides, and leaves out one with no ' +
    'change',
  () => {
    expect(formatChangesLabel({tabs: 1, wins: 0}, {tabs: 1, wins: 0})).toBe(
      'Changes · Closes 1 tab · Opens 1 tab'
    )
    expect(formatChangesLabel(undefined, {tabs: 12, wins: 1})).toBe(
      'Changes · Opens 1 window, 12 tabs'
    )
  }
)

test(
  "format: a Restore asks by the backup's time, and says Cancel keeps " +
    'everything',
  () => {
    const restore = (
      parses: boolean,
      backsUp = true
    ): Parameters<typeof formatConfirm>[0] => ({
      hash: 'h',
      lines: [],
      closing: side(2, 0),
      opening: side(3, 0),
      closingTabIDs: [],
      firstApply: undefined,
      origin: {
        type: 'Restore',
        backupID: 1,
        savedAt: new Date(2026, 11, 17, 18, 19).getTime(),
        filename: 'linear.tabs',
        parses,
        backsUp
      }
    })
    expect(formatConfirm(restore(true))).toStrictEqual({
      question: ['Restore the backup from 2026-12-17 Thu 6:19p?'],
      button: 'Apply'
    })
    expect(formatConfirmIntro(restore(true))).toStrictEqual([
      'Restore writes the backup to ',
      {name: 'linear.tabs'},
      ", after backing up the file's current text, and the browser changes " +
        'to match it. Cancel changes nothing.'
    ])
    expect(statusText(formatConfirmIntro(restore(false)))).toInclude(
      "It has parse errors, so syncing pauses until they're fixed."
    )
    // with backups off, nothing saves the current text first, so it says so.
    expect(formatConfirmIntro(restore(true, false))).toStrictEqual([
      'Restore writes the backup to ',
      {name: 'linear.tabs'},
      ', and the browser changes to match it. Backups are off, so the ' +
        "current text won't be saved first. Cancel changes nothing."
    ])
  }
)

test(
  "format: a backup Diff cell pairs each kind's counts, windows first, " +
    'with ASCII signs',
  () => {
    const cell = (change: Parameters<typeof formatBackupChange>[0]): string =>
      formatBackupChange(change)
        .map(part =>
          part.sign === 'Added'
            ? `[${part.text}]`
            : part.sign === 'Removed'
              ? `{${part.text}}`
              : part.text
        )
        .join('')
    // [green] and {red}; the slash, comma, and words are plain.
    expect(
      cell({
        type: 'Counts',
        opened: {wins: 1, tabs: 5},
        closed: {wins: 3, tabs: 1}
      })
    ).toBe('[+1]/{-3} Windows, [+5]/{-1} Tabs')
    expect(
      cell({
        type: 'Counts',
        opened: {wins: 0, tabs: 2},
        closed: {wins: 0, tabs: 0}
      })
    ).toBe('[+2]/{-0} Tabs')
    expect(
      cell({
        type: 'Counts',
        opened: {wins: 0, tabs: 0},
        closed: {wins: 1, tabs: 1}
      })
    ).toBe('[+0]/{-1} Windows, [+0]/{-1} Tabs')
    expect(
      (['Oldest', 'Errors', 'None', 'TextOnly', 'Rearranged'] as const).map(
        type => cell({type})
      )
    ).toStrictEqual(['—', 'Errors', 'No Changes', 'Text Only', 'Rearranged'])
  }
)

test(
  'format: every prompt approves with a blue Apply but Clear Backups…, a ' +
    'red Delete',
  () => {
    const base = {
      hash: 'h',
      lines: [],
      closing: {tabs: 11, wins: 0},
      opening: {tabs: 11, wins: 0},
      closingTabIDs: [],
      firstApply: undefined
    }
    const origins: Parameters<typeof formatConfirm>[0]['origin'][] = [
      {type: 'Edit', filename: 'linear.tabs'},
      {type: 'FirstApply', filename: 'linear.tabs'},
      {
        type: 'Restore',
        backupID: 1,
        savedAt: 0,
        filename: 'linear.tabs',
        parses: true,
        backsUp: true
      },
      {type: 'ClearBackups', count: 2}
    ]
    expect(
      origins.map(origin => {
        const confirmation = {...base, origin}
        return (
          `${origin.type}: ${formatConfirm(confirmation).button} ` +
          `${formatConfirmButtonClass(confirmation)}`
        )
      })
    ).toStrictEqual([
      'Edit: Apply primary',
      'FirstApply: Apply primary',
      'Restore: Apply primary',
      'ClearBackups: Delete primary destructive'
    ])
  }
)

test(
  'format: Clear Backups… asks in the prompt window, with Delete, and says ' +
    'nothing else changes',
  () => {
    const clear = (count: number): Parameters<typeof formatConfirm>[0] => ({
      hash: 'h',
      lines: [],
      closing: undefined,
      opening: undefined,
      closingTabIDs: [],
      firstApply: undefined,
      origin: {type: 'ClearBackups', count}
    })
    expect(formatConfirm(clear(3))).toStrictEqual({
      question: ['Delete all 3 backups?'],
      button: 'Delete'
    })
    expect(formatConfirm(clear(1)).question).toStrictEqual([
      'Delete the 1 backup?'
    ])
    expect(formatConfirmIntro(clear(3))).toStrictEqual([
      "This can't be undone. The file and the browser don't change."
    ])
  }
)

test(
  'format: in manual sync, Read, Write, and turning it off each ask their ' +
    'own question, and Cancel keeps the file',
  () => {
    const ask = (
      origin: Readonly<ConfirmOrigin>
    ): {
      question: string
      intro: string
      none: string
    } => {
      const confirmation: Parameters<typeof formatConfirm>[0] = {
        hash: 'h',
        lines: [],
        closing: undefined,
        opening: undefined,
        closingTabIDs: [],
        firstApply: undefined,
        origin
      }
      return {
        question:
          `${statusText(formatConfirm(confirmation).question)} ` +
          `${formatConfirm(confirmation).button}`,
        intro: statusText(formatConfirmIntro(confirmation)),
        none: formatNoChanges(origin, undefined)
      }
    }
    const filename = 'linear.tabs'
    expect(ask({type: 'Read', filename})).toStrictEqual({
      question: 'Make the browser match linear.tabs? Apply',
      intro:
        'Read makes the browser match linear.tabs, then writes the file ' +
        'back in its usual form. Cancel changes nothing.',
      none: "No changes: the browser wouldn't change."
    })
    expect(ask({type: 'Write', filename, backsUp: true})).toStrictEqual({
      question: 'Write the browser to linear.tabs? Apply',
      intro:
        "Write replaces linear.tabs's text with the browser's, after " +
        "backing it up. The browser doesn't change. Cancel changes nothing.",
      none: "No changes: the file wouldn't change."
    })
    expect(ask({type: 'Write', filename, backsUp: false}).intro).toInclude(
      "Backups are off, so the current text won't be saved first."
    )
    expect(ask({type: 'EndManualSync', filename})).toStrictEqual({
      question:
        'Make the browser match linear.tabs and sync on its own again? Apply',
      intro:
        'Turning off manual sync makes the browser match linear.tabs ' +
        'first, as at a browser start; after that, sync runs on its own. ' +
        'To keep the browser instead, Cancel and press Write File… first. ' +
        'Cancel changes nothing.',
      none: "No changes: the browser wouldn't change."
    })
  }
)

test(
  "format: a first apply that only moves, pins, or groups tabs doesn't say " +
    'nothing would change',
  () => {
    const origin = {type: 'FirstApply', filename: 'a.tabs'} as const
    const firstApply = {filename: 'a.tabs', moves: 1, pins: 0, groups: 0}
    expect(formatNoChanges(origin, firstApply)).toBe('Nothing opens or closes.')
    expect(formatNoChanges(origin, {...firstApply, moves: 0})).toBe(
      "No changes: the browser wouldn't change."
    )
  }
)

test('format: Clear Backups… asks for the count', () => {
  expect(formatClearBackups(3)).toBe('Delete all 3 backups?')
  expect(formatClearBackups(1)).toBe('Delete the 1 backup?')
})
