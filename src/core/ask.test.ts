import {expect, test} from 'bun:test'
import type {AskSettings, ChangeOrigin, ChangeSize} from './ask.ts'
import {asksFirst, changeOrigins} from './ask.ts'

const none: Readonly<ChangeSize['closing']> = {tabs: 0, wins: 0}
const small: Readonly<ChangeSize> = {
  closing: {tabs: 2, wins: 0},
  opening: none,
  ops: 3,
  isFileBlank: false
}
const big: Readonly<ChangeSize> = {
  closing: {tabs: 11, wins: 0},
  opening: none,
  ops: 11,
  isFileBlank: false
}
const empty: Readonly<ChangeSize> = {
  closing: none,
  opening: none,
  ops: 0,
  isFileBlank: false
}
const on: Readonly<AskSettings> = {dontAskBigApplies: false}
const off: Readonly<AskSettings> = {dontAskBigApplies: true}

/**
 * whether an origin asks, as small/big/empty with asking on (the default),
 * then off.
 */
function policy(origin: ChangeOrigin): string {
  return [on, off]
    .map(settings =>
      [small, big, empty]
        .map(size => (asksFirst(origin, size, settings) ? 'ask' : '-'))
        .join(' ')
    )
    .join(' | ')
}

test(
  'ask: only the user editing the file follows the settings; a button ' +
    'always asks',
  () => {
    expect(
      Object.fromEntries(changeOrigins.map(origin => [origin, policy(origin)]))
    ).toStrictEqual({
      Edit: '- ask - | - - -',
      FirstApply: 'ask ask - | ask ask -',
      Restore: 'ask ask ask | ask ask ask',
      ClearBackups: 'ask ask ask | ask ask ask',
      Read: 'ask ask ask | ask ask ask',
      Write: 'ask ask ask | ask ask ask',
      EndManualSync: 'ask ask - | ask ask -'
    })
  }
)

test(
  'ask: a file edit asks past 10 tabs or for any window, each side by its ' +
    'own setting',
  () => {
    const opens = (tabs: number, wins: number): ChangeSize => ({
      closing: none,
      opening: {tabs, wins},
      ops: tabs,
      isFileBlank: false
    })
    expect(asksFirst('Edit', opens(10, 0), on)).toBe(false)
    expect(asksFirst('Edit', opens(11, 0), on)).toBe(true)
    expect(asksFirst('Edit', opens(1, 1), on)).toBe(true)
    expect(asksFirst('Edit', opens(11, 0), off)).toBe(false)
    expect(asksFirst('Edit', big, off)).toBe(false)
  }
)

test('ask: an edit that leaves the file blank asks before closing any tab, whatever the setting', () => {
  for (const settings of [on, off]) {
    const asks = (size: Readonly<ChangeSize>): boolean =>
      asksFirst('Edit', {...size, isFileBlank: true}, settings)
    expect(asks(small)).toBe(true)
    expect(asks(empty)).toBe(false)
  }
})
