import {expect, test} from 'bun:test'
import type {Focus} from './schedule.ts'
import {nextFlushAt} from './schedule.ts'

test('schedule: nextFlushAt', () => {
  const cases: [
    description: string,
    now: number,
    lastWriteAt: number | undefined,
    lastEventAt: number | undefined,
    focus: Focus,
    want: number | undefined
  ][] = [
    [
      'a burst of events writes 500 ms after the last',
      20_300,
      0,
      20_200,
      'Kept',
      20_700
    ],
    ['never written writes after 500 ms', 5, undefined, 5, 'Kept', 505],
    ['writes are at least 1 s apart', 200, 0, 200, 'Kept', 1_000],
    [
      'past the gap, the quiet period still applies',
      5_000,
      0,
      5_000,
      'Kept',
      5_500
    ],
    ['losing focus while dirty writes now', 1_000, 0, 900, 'Lost', 1_000],
    [
      'losing focus while not dirty does nothing',
      1_000,
      0,
      undefined,
      'Lost',
      undefined
    ],
    ['no events does nothing', 1_000, 0, undefined, 'Kept', undefined]
  ]
  for (const [description, now, lastWriteAt, lastEventAt, focus, want] of cases)
    expect([
      description,
      nextFlushAt(now, lastWriteAt, lastEventAt, focus)
    ]).toStrictEqual([description, want])
})
