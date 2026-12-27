import {expect, test} from 'bun:test'
import {confirmScope} from './confirm-scope.ts'
import type {Confirmation, ConfirmOrigin} from './store.ts'

function ask(hash: string, origin: ConfirmOrigin): Confirmation {
  return {
    hash,
    closing: {tabs: 11, wins: 0},
    opening: undefined,
    lines: [
      {mark: ' ', kind: 'Window', indent: '', text: 'A'},
      {
        mark: '-',
        kind: 'Tab',
        indent: '',
        text: 'https://t1.test/ t1.test',
        winID: 1,
        tabID: 11
      },
      {mark: '+', kind: 'Tab', indent: '', text: 'https://b.test/ B'}
    ],
    firstApply: undefined,
    origin,
    closingTabIDs: [11]
  }
}

const edit: Readonly<Confirmation> = ask('a', {
  type: 'Edit',
  filename: 'a.tabs'
})

/** edit, with its window and closing tab retitled, as by an unread count. */
const retitled: Readonly<Confirmation> = {
  ...edit,
  lines: [
    {mark: ' ', kind: 'Window', indent: '', text: 'A (1)'},
    {...edit.lines[1]!, text: 'https://t1.test/ t1.test (1)'},
    edit.lines[2]!
  ]
}

test('confirm: an answer names the question the page shows', () => {
  expect(confirmScope(structuredClone(edit))).toBe(confirmScope(edit))
})

test(
  "confirm: an answer names a question rebuilt with a tab's new title, " +
    'which covers the same changes',
  () => {
    expect(confirmScope(retitled)).toBe(confirmScope(edit))
  }
)

test("confirm: an answer doesn't name a replaced question", () => {
  expect(confirmScope(ask('b', edit.origin))).not.toBe(confirmScope(edit))
})

test(
  "confirm: an answer doesn't name a question rebuilt to close or open " +
    'other tabs, whatever its hash',
  () => {
    expect(confirmScope({...edit, closingTabIDs: [11, 12]})).not.toBe(
      confirmScope(edit)
    )
    expect(
      confirmScope({
        ...edit,
        lines: [...edit.lines, {...edit.lines[2]!, text: 'https://c.test/ C'}]
      })
    ).not.toBe(confirmScope(edit))
  }
)

test(
  "confirm: an answer doesn't name a replacement with the same hash either, " +
    "eg an edit back to a Restore…'s backup text, so Cancel never unlinks " +
    'unseen',
  () => {
    const restore = ask('a', {
      type: 'Restore',
      backupID: 1,
      savedAt: 0,
      filename: 'a.tabs',
      parses: true,
      backsUp: true,
      notUTF8: false
    })
    expect(confirmScope(restore)).not.toBe(confirmScope(edit))
    expect(confirmScope({...edit, closing: {tabs: 12, wins: 0}})).not.toBe(
      confirmScope(edit)
    )
  }
)

test(
  "confirm: an answer names a question rebuilt with a moving tab's new " +
    'title, but not one that moves another tab',
  () => {
    for (const mark of ['→', '↔', '←'] as const) {
      const moving = (tabID: number, title: string): Confirmation => ({
        ...edit,
        lines: [
          {mark: '+', kind: 'Window', indent: '', text: `Window - ${title}`},
          {
            mark,
            kind: 'Tab',
            indent: '  ',
            text: `https://m.test/ ${title}`,
            winID: 1,
            tabID
          }
        ]
      })
      expect(confirmScope(moving(12, 'M (1)'))).toBe(
        confirmScope(moving(12, 'M'))
      )
      expect(confirmScope(moving(13, 'M'))).not.toBe(
        confirmScope(moving(12, 'M'))
      )
    }
  }
)
