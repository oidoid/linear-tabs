import {expect, test} from 'bun:test'
import type {Confirmation, ConfirmOrigin} from '../../worker/store.ts'
import {activatesButton, readPromptPage} from './prompt-state.ts'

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

const edit: Confirmation = ask('a', {type: 'Edit', filename: 'a.tabs'})

/** edit, with its window and closing tab retitled, as by an unread count. */
const retitled: Confirmation = {
  ...edit,
  lines: [
    {mark: ' ', kind: 'Window', indent: '', text: 'A (1)'},
    {...edit.lines[1]!, text: 'https://t1.test/ t1.test (1)'},
    edit.lines[2]!
  ]
}

test('confirm: the page answers the question it shows', () => {
  expect(readPromptPage(edit, structuredClone(edit))).toBe('Answer')
})

test(
  "confirm: the page answers a question rebuilt with a tab's new title, " +
    'which covers the same changes',
  () => {
    expect(readPromptPage(edit, retitled)).toBe('Answer')
  }
)

test(
  'confirm: a page showing a replaced question updates, rather than ' +
    'answer the old one',
  () => {
    expect(readPromptPage(edit, ask('b', edit.origin))).toBe('Update')
  }
)

test(
  'confirm: a question rebuilt to close or open other tabs updates, ' +
    'whatever its hash',
  () => {
    expect(readPromptPage(edit, {...edit, closingTabIDs: [11, 12]})).toBe(
      'Update'
    )
    expect(
      readPromptPage(edit, {
        ...edit,
        lines: [...edit.lines, {...edit.lines[2]!, text: 'https://c.test/ C'}]
      })
    ).toBe('Update')
  }
)

test(
  'confirm: a replacement with the same hash updates too, eg an edit back to ' +
    "a Restore…'s backup text, so Cancel never unlinks unseen",
  () => {
    const restore = ask('a', {
      type: 'Restore',
      backupID: 1,
      savedAt: 0,
      filename: 'a.tabs',
      parses: true,
      backsUp: true
    })
    expect(readPromptPage(restore, edit)).toBe('Update')
    expect(readPromptPage(edit, {...edit, closing: {tabs: 12, wins: 0}})).toBe(
      'Update'
    )
  }
)

test('confirm: a page whose question was answered or dropped closes', () => {
  expect(readPromptPage(edit, undefined)).toBe('Close')
})

test('prompt: a closing line answers Enter and Space, as a button does', () => {
  expect(activatesButton('Enter')).toBe(true)
  expect(activatesButton(' ')).toBe(true)
  expect(activatesButton('a')).toBe(false)
  expect(activatesButton('Tab')).toBe(false)
})
