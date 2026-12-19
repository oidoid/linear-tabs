import {expect, test} from 'bun:test'
import {notification} from './notify.ts'
import type {Problem} from './store.ts'

const parse: Readonly<Problem> = {
  type: 'Parse',
  line: 3,
  code: 'E1',
  msg: 'group "work" has no indented tab after it',
  text: 'work'
}

test('notify: new errors show the first line', () => {
  expect(
    notification(
      {fileName: 'linear.tabs', lastSyncAt: undefined, problems: [parse]},
      true
    )
  ).toStrictEqual({
    type: 'Show',
    title: 'linear.tabs',
    msg: '1 error, first at line 3.'
  })
})

test('notify: errors that clear clear the notification', () => {
  expect(
    notification({fileName: 'linear.tabs', lastSyncAt: 1, problems: []}, true)
  ).toStrictEqual({type: 'Clear'})
})

test('notify: an unchanged status leaves the notification alone', () => {
  expect(
    notification(
      {fileName: 'linear.tabs', lastSyncAt: 1, problems: [parse]},
      false
    )
  ).toStrictEqual({type: 'Keep'})
})
