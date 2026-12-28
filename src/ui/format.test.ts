import {expect, test} from 'bun:test'
import type {Change, ConfirmOrigin} from '../worker/store.ts'
import {
  buttonTitles,
  formatBackupChange,
  formatChangeLabel,
  formatChangesLabel,
  formatClearBackups,
  formatClearBackupsButton,
  formatConfirm,
  formatConfirmButtonClass,
  formatConfirmIntro,
  formatFileButtons,
  formatFileStatus,
  formatMark,
  formatNoChanges,
  formatOtherItems,
  formatRestoreButton,
  formatSize,
  statusNodes,
  statusText
} from './format.ts'
import type {FileState, FileStatus} from './format.ts'

/** each problem in a status, eg `Error: No file picked.`. */
function problems(stat: Readonly<FileStatus>): string[] {
  return stat.flatMap(part =>
    typeof part !== 'string' && 'problem' in part
      ? [`${part.problem}: ${statusText(part.parts).trim()}`]
      : []
  )
}

test('format: sizes', () => {
  expect(formatSize(900)).toBe('900 B')
  expect(formatSize(2_048)).toBe('2.0 KB')
})

for (const [label, state, want] of [
  [
    'no file',
    {
      filename: undefined,
      problems: [],
      paused: false,
      confirming: false,
      lostAccess: false,
      manualSync: false,
      lastSyncAt: undefined
    },
    'No file picked. Open or create a .tabs file to sync.'
  ],
  [
    'syncing',
    {
      filename: 'linear.tabs',
      problems: [],
      paused: false,
      confirming: false,
      lostAccess: false,
      manualSync: false,
      lastSyncAt: undefined
    },
    'Syncing linear.tabs.'
  ],
  [
    'paused by a parse error',
    {
      filename: 'linear.tabs',
      problems: [
        {
          type: 'Parse',
          line: 2,
          code: 'E3',
          msg: 'uneven indent',
          text: '   x'
        }
      ],
      paused: true,
      confirming: false,
      lostAccess: false,
      manualSync: false,
      lastSyncAt: undefined
    },
    'linear.tabs paused: fix the errors below.'
  ],
  [
    "paused by a file: tab that can't open",
    {
      filename: 'linear.tabs',
      problems: [{type: 'FileURL', msg: 'No file:///x.'}],
      paused: true,
      confirming: false,
      lostAccess: false,
      manualSync: false,
      lastSyncAt: undefined
    },
    'linear.tabs paused: fix the errors below.'
  ],
  [
    "paused by a tab that can't open",
    {
      filename: 'linear.tabs',
      problems: [{type: 'Failure', msg: 'CreateTab x: refused'}],
      paused: true,
      confirming: false,
      lostAccess: false,
      manualSync: false,
      lastSyncAt: undefined
    },
    'linear.tabs paused: fix the errors below.'
  ],
  [
    'waiting on a big-close confirmation',
    {
      filename: 'linear.tabs',
      problems: [],
      paused: false,
      confirming: true,
      lostAccess: false,
      manualSync: false,
      lastSyncAt: undefined
    },
    'linear.tabs waiting: answer the question in the prompt window.'
  ],
  [
    'synced',
    {
      filename: 'linear.tabs',
      problems: [],
      paused: false,
      confirming: false,
      lostAccess: false,
      manualSync: false,
      lastSyncAt: new Date(2026, 11, 17, 15, 30).getTime()
    },
    'linear.tabs last synced 2026-12-17 Thu 3:30p.'
  ],
  [
    'paused by a parse error after a sync',
    {
      filename: 'linear.tabs',
      problems: [
        {
          type: 'Parse',
          line: 2,
          code: 'E3',
          msg: 'uneven indent',
          text: '   x'
        }
      ],
      paused: true,
      confirming: false,
      lostAccess: false,
      manualSync: false,
      lastSyncAt: new Date(2026, 11, 17, 15, 30).getTime()
    },
    'linear.tabs paused: fix the errors below. Last synced 2026-12-17 ' +
      'Thu 3:30p.'
  ],
  [
    'synced with failed ops',
    {
      filename: 'linear.tabs',
      problems: [{type: 'Failure', msg: "couldn't open"}],
      paused: false,
      confirming: false,
      lostAccess: false,
      manualSync: false,
      lastSyncAt: new Date(2026, 11, 17, 9, 0).getTime()
    },
    'linear.tabs last synced 2026-12-17 Thu 9a, with the errors below.'
  ],
  [
    'syncing with failed ops',
    {
      filename: 'linear.tabs',
      problems: [{type: 'Failure', msg: "couldn't open"}],
      paused: false,
      confirming: false,
      lostAccess: false,
      manualSync: false,
      lastSyncAt: undefined
    },
    'Syncing linear.tabs, with the errors below.'
  ],
  [
    'lost access',
    {
      filename: 'linear.tabs',
      problems: [],
      paused: false,
      confirming: false,
      lostAccess: true,
      manualSync: false,
      lastSyncAt: undefined
    },
    'linear.tabs lost access: Open File… to pick it again.'
  ],
  [
    // the lost access is why it can't sync, so it outranks the rest.
    'lost access after a sync, with a parse error, in manual sync',
    {
      filename: 'linear.tabs',
      problems: [
        {
          type: 'Parse',
          line: 2,
          code: 'E3',
          msg: 'uneven indent',
          text: '   x'
        }
      ],
      paused: false,
      confirming: true,
      lostAccess: true,
      manualSync: true,
      lastSyncAt: new Date(2026, 11, 17, 15, 30).getTime()
    },
    'linear.tabs lost access: Open File… to pick it again. Last synced ' +
      '2026-12-17 Thu 3:30p.'
  ]
] satisfies [string, FileState, string][])
  test(`format: file status: ${label}`, () => {
    const stat = formatFileStatus(state)
    expect(statusText(stat)).toBe(want)
    // the name, when there is one, is its own bold part.
    const names = stat
      .flatMap(part =>
        typeof part !== 'string' && 'problem' in part ? part.parts : [part]
      )
      .filter(part => typeof part !== 'string' && 'name' in part)
    expect(names).toStrictEqual(
      state.filename == null ? [] : [{name: state.filename}]
    )
  })

for (const [label, state, want] of [
  [
    'no file',
    {filename: undefined},
    ['Error: No file picked. Open or create a .tabs file to sync.']
  ],
  [
    'lost access',
    {lostAccess: true},
    ['Error: linear.tabs lost access: Open File… to pick it again.']
  ],
  [
    'paused',
    {paused: true, problems: [{type: 'Failure', msg: 'x'}]},
    ['Error: linear.tabs paused: fix the errors below.']
  ],
  [
    'synced with errors',
    {problems: [{type: 'Failure', msg: 'x'}]},
    ['Error: with the errors below']
  ],
  [
    'errors before a sync',
    {problems: [{type: 'Failure', msg: 'x'}], lastSyncAt: undefined},
    ['Error: with the errors below']
  ],
  [
    'manual sync with errors',
    {manualSync: true, problems: [{type: 'Failure', msg: 'x'}]},
    ['Error: with the errors below']
  ],
  ['synced', {}, []],
  ['syncing', {lastSyncAt: undefined}, []],
  ['waiting on a question', {confirming: true}, []],
  ['manual sync', {manualSync: true}, []],
  ['manual, not synced yet', {manualSync: true, lastSyncAt: undefined}, []]
] satisfies [string, Partial<FileState>, string[]][])
  test(`format: file status problems: ${label}`, () => {
    const stat = formatFileStatus({
      filename: 'linear.tabs',
      problems: [],
      paused: false,
      confirming: false,
      lostAccess: false,
      manualSync: false,
      lastSyncAt: new Date(2026, 11, 17, 15, 30).getTime(),
      ...state
    })
    expect(problems(stat)).toStrictEqual(want)
  })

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

test('format: no file picked shows .tabs as plain <code>, not bold', () => {
  const created: string[] = []
  const doc = {
    createTextNode: (text: string) => ({text}),
    createElement: (tag: string) => {
      created.push(tag)
      const el = {
        tag,
        textContent: '',
        children: [] as unknown[],
        append: (...nodes: unknown[]) => void el.children.push(...nodes)
      }
      return el
    }
  } as unknown as Document
  const stat = formatFileStatus({
    filename: undefined,
    problems: [],
    paused: false,
    confirming: false,
    lostAccess: false,
    manualSync: false,
    lastSyncAt: undefined
  })
  expect(statusNodes(stat, doc)).toEqual([
    expect.objectContaining({
      tag: 'span',
      className: 'error',
      children: [
        {text: 'No file picked. Open or create a '},
        expect.objectContaining({tag: 'code', textContent: '.tabs'}),
        {text: ' file to sync.'}
      ]
    })
  ] as unknown as Node[])
  expect(created).toStrictEqual(['span', 'code'])
})

test('format: lost access names the file in bold, not "No file picked"', () => {
  const doc = {
    createTextNode: (text: string) => ({text}),
    createElement: (tag: string) => {
      const el = {
        tag,
        textContent: '',
        children: [] as unknown[],
        append: (...nodes: unknown[]) => void el.children.push(...nodes),
        appendChild: (child: unknown) => (el.children.push(child), child)
      }
      return el
    }
  } as unknown as Document
  const stat = formatFileStatus({
    filename: 'linear.tabs',
    problems: [],
    paused: false,
    confirming: false,
    lostAccess: true,
    manualSync: false,
    lastSyncAt: undefined
  })
  expect(statusNodes(stat, doc)).toEqual([
    expect.objectContaining({
      tag: 'span',
      className: 'error',
      children: [
        expect.objectContaining({
          tag: 'strong',
          children: [
            expect.objectContaining({tag: 'code', textContent: 'linear.tabs'})
          ]
        }),
        {text: ' lost access: Open File… to pick it again.'}
      ]
    })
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
      firstApply: {filename: 'linear.tabs', moves: 0},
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
        firstApply: {filename: 'linear.tabs', moves: 0},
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

test('format: a newly loaded file counts its moves', () => {
  expect(formatOtherItems({filename: 'linear.tabs', moves: 2})).toStrictEqual([
    'Moves 2 tabs or groups.'
  ])
  expect(formatOtherItems({filename: 'linear.tabs', moves: 0})).toStrictEqual(
    []
  )
})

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
      backsUp = true,
      notUTF8 = false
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
        backsUp,
        notUTF8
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
        'to match it.',
      ' Cancel changes nothing.'
    ])
    expect(formatConfirmIntro(restore(false))).toStrictEqual([
      'Restore writes the backup to ',
      {name: 'linear.tabs'},
      ", after backing up the file's current text.",
      {
        problem: 'Error',
        parts: [" It has parse errors, so syncing pauses until they're fixed."]
      },
      ' Cancel changes nothing.'
    ])
    expect(problems(formatConfirmIntro(restore(false, false)))).toStrictEqual([
      "Error: It has parse errors, so syncing pauses until they're fixed.",
      "Warning: Backups are off, so the current text won't be saved first."
    ])
    // with backups off, nothing saves the current text first, so it says so.
    expect(formatConfirmIntro(restore(true, false))).toStrictEqual([
      'Restore writes the backup to ',
      {name: 'linear.tabs'},
      ', and the browser changes to match it.',
      {
        problem: 'Warning',
        parts: [" Backups are off, so the current text won't be saved first."]
      },
      ' Cancel changes nothing.'
    ])
    // nor with a file that isn't UTF-8, backups on or off.
    for (const backsUp of [true, false])
      expect(formatConfirmIntro(restore(true, backsUp, true))).toStrictEqual([
        'Restore writes the backup to ',
        {name: 'linear.tabs'},
        ', and the browser changes to match it.',
        {
          problem: 'Warning',
          parts: [
            " The file isn't UTF-8 and can't be read, so the current text " +
              "won't be saved first."
          ]
        },
        ' Cancel changes nothing.'
      ])
  }
)

test(
  'format: Clear Backups… asks for the ' + 'count, and is disabled with none',
  () => {
    expect(formatClearBackups(3)).toBe('Delete all 3 backups?')
    expect(formatClearBackups(1)).toBe('Delete the 1 backup?')
    expect(formatClearBackupsButton(0)).toStrictEqual({
      disabled: true,
      title: 'No backups to clear.'
    })
    expect(formatClearBackupsButton(2)).toStrictEqual({
      disabled: false,
      title: 'Delete every saved backup.'
    })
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
        backsUp: true,
        notUTF8: false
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
        none: statusText(formatNoChanges(origin, undefined))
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
    expect(ask({type: 'Write', filename, backsUp: false}).intro).toBe(
      "Write replaces linear.tabs's text with the browser's. Backups are " +
        "off, so the current text won't be saved first. The browser doesn't " +
        'change. Cancel changes nothing.'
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
  'format: in manual sync, the file line says only Read File… or Write ' +
    'File… sync it',
  () => {
    const state = {
      filename: 'linear.tabs',
      problems: [],
      paused: false,
      confirming: false,
      lostAccess: false,
      manualSync: true
    }
    expect(
      statusText(formatFileStatus({...state, lastSyncAt: undefined}))
    ).toBe(
      'linear.tabs syncs only when you press Read File… or Write File…. ' +
        'Not synced yet.'
    )
    expect(
      statusText(
        formatFileStatus({
          ...state,
          lastSyncAt: new Date(2026, 11, 17, 18, 19).getTime()
        })
      )
    ).toBe(
      'linear.tabs syncs only when you press Read File… or Write File…. ' +
        'Last synced 2026-12-17 Thu 6:19p.'
    )
  }
)

test(
  'format: each file button has a short visible tip and no title, a ' +
    'disabled one says why, and Read File… and Write File… are always shown',
  () => {
    const rows = (
      filename: string | undefined,
      manualSync: boolean
    ): string[] =>
      Object.entries(
        formatFileButtons(filename, manualSync, filename != null)
      ).map(
        ([id, button]) =>
          `${id}${button.disabled ? ' (disabled)' : ''}: ${button.tip}`
      )
    const allow =
      'Choose "Allow on every visit" when asked, or syncing stops when this page closes.'
    const open =
      `open: Pick a .tabs file to sync; the browser updates if you confirm. ` +
      `${allow}`
    const openManualSync =
      `open: Pick a .tabs file to link; nothing syncs until Read File… or ` +
      `Write File…. ${allow}`
    const create =
      'create: Make a new .tabs file from your current tabs. Choose "Allow on every visit" for it too.'
    // manual sync off: Read File… and Write File… say so, file or not.
    expect(rows(undefined, false)).toStrictEqual([
      open,
      create,
      'view (disabled): Open or create a file first.',
      'read (disabled): Turn on manual sync to use.',
      'write (disabled): Turn on manual sync to use.',
      'unlink (disabled): Open or create a file first.'
    ])
    expect(rows('linear.tabs', false)).toStrictEqual([
      open,
      create,
      "view: Show or hide the file's current text.",
      'read (disabled): Turn on manual sync to use.',
      'write (disabled): Turn on manual sync to use.',
      'unlink: Stop syncing and forget the file. The file and backups stay.'
    ])
    // Create File… fills the new file in manual sync too, so its tip doesn't change.
    expect(rows(undefined, true)).toStrictEqual([
      openManualSync,
      create,
      'view (disabled): Open or create a file first.',
      'read (disabled): Open or create a file first.',
      'write (disabled): Open or create a file first.',
      'unlink (disabled): Open or create a file first.'
    ])
    expect(rows('linear.tabs', true)).toStrictEqual([
      openManualSync,
      create,
      "view: Show or hide the file's current text.",
      'read: Make the browser match the file, after you confirm.',
      'write: Write the browser to the file, after you confirm. Backs up ' +
        "the file's current text first, unless backups are disabled.",
      'unlink: Stop syncing and forget the file. The file and backups stay.'
    ])
    // a stored handle that can't sync, eg to a moved file: only Unlink File
    // still works.
    const lost = formatFileButtons(undefined, true, true)
    expect(lost.unlink.disabled).toBe(false)
    expect(
      lost.view.disabled && lost.read.disabled && lost.write.disabled
    ).toBe(true)
    for (const filename of [undefined, 'linear.tabs'])
      for (const manualSync of [false, true])
        for (const button of Object.values(
          formatFileButtons(filename, manualSync, filename != null)
        )) {
          // a visible tip, so never a hover title too.
          expect(Object.keys(button).sort()).toStrictEqual(['disabled', 'tip'])
          // at most two short lines.
          expect(button.tip.length).toBeLessThanOrEqual(160)
        }
  }
)

test(
  "format: a question that only reorders tabs doesn't say " +
    'nothing would change',
  () => {
    const origin = {type: 'FirstApply', filename: 'a.tabs'} as const
    const firstApply = {filename: 'a.tabs', moves: 1}
    expect(formatNoChanges(origin, firstApply)).toStrictEqual([
      'Nothing opens or closes.'
    ])
    expect(formatNoChanges(origin, {...firstApply, moves: 0})).toStrictEqual([
      "No changes: the browser wouldn't change."
    ])
  }
)

test('format: Restore… needs a file, and its tip says when backups are off', () => {
  expect(formatRestoreButton(undefined, false)).toStrictEqual({
    disabled: true,
    title: buttonTitles.restoreNoFile
  })
  expect(formatRestoreButton('a.tabs', false).title).toBe(buttonTitles.restore)
  expect(formatRestoreButton('a.tabs', true).title).toBe(
    buttonTitles.restoreUnsaved
  )
})

for (const [line, want] of [
  [{mark: '-', kind: 'Tab', winID: 1, tabID: 2}, 'closes'],
  [{mark: '-', kind: 'Window', winID: 1}, 'closes'],
  [{mark: '-', kind: 'Group'}, 'removed'],
  [{mark: '-', kind: 'Text'}, 'removed'],
  [{mark: '+', kind: 'Tab'}, 'opens'],
  [{mark: '+', kind: 'Window'}, 'opens'],
  [{mark: '+', kind: 'Group'}, 'added'],
  [{mark: '+', kind: 'Text'}, 'added'],
  [{mark: '→', kind: 'Tab', winID: 1, tabID: 2}, 'moves here'],
  [{mark: '↔', kind: 'Tab', winID: 1, tabID: 2}, 'comes from another group'],
  [{mark: '←', kind: 'Tab', winID: 1, tabID: 2}, 'leaves its group'],
  [{mark: ' ', kind: 'Tab'}, undefined]
] as const)
  test(`format: a ${line.kind} line's ${line.mark} in words`, () => {
    expect(formatMark({...line, indent: '', text: ''})).toBe(want)
  })

test('format: a backup with parse errors reads as a warning', () => {
  expect(formatBackupChange({type: 'Errors'})).toStrictEqual([
    {text: 'Errors', sign: 'Warning'}
  ])
})
