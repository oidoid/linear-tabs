import {expect, test} from 'bun:test'
import type {Confirmation, ConfirmOrigin} from '../../worker/store.ts'
import {activatesButton, readPromptPage} from './prompt-state.ts'

function ask(hash: string, origin: ConfirmOrigin): Confirmation {
  return {
    hash,
    closing: {tabs: 11, wins: 0},
    opening: undefined,
    lines: [],
    firstApply: undefined,
    origin,
    closingTabIDs: []
  }
}

const edit: Confirmation = ask('a', {type: 'Edit', filename: 'a.tabs'})

test('confirm: the page answers only the question it shows', () => {
  expect(readPromptPage(edit, structuredClone(edit))).toBe('Answer')
})

test(
  'confirm: a page showing a replaced question reloads, rather than answer ' +
    'the old one',
  () => {
    expect(readPromptPage(edit, ask('b', edit.origin))).toBe('Reload')
  }
)

test(
  'confirm: a replacement with the same hash reloads too, eg an edit back to ' +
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
    expect(readPromptPage(restore, edit)).toBe('Reload')
    expect(readPromptPage(edit, {...edit, closing: {tabs: 12, wins: 0}})).toBe(
      'Reload'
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
