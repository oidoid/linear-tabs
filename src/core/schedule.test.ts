import {expect, test} from 'bun:test'
import type {Focus} from './schedule.ts'
import {nextFlushAt} from './schedule.ts'

test('schedule: nextFlushAt', () => {
  const cases: [
    description: string,
    now: number,
    lastWriteAt: number | undefined,
    firstEventAt: number | undefined,
    lastEventAt: number | undefined,
    focus: Focus,
    want: number | undefined
  ][] = [
    [
      'a burst of events writes 500 ms after the last',
      20_300,
      0,
      20_100,
      20_200,
      'Kept',
      20_700
    ],
    ['never written writes after 500 ms', 5, undefined, 5, 5, 'Kept', 505],
    ['writes are at least 1 s apart', 200, 0, 200, 200, 'Kept', 1_000],
    [
      'changes that keep coming write 1 s after the first',
      20_800,
      0,
      20_000,
      20_800,
      'Kept',
      21_000
    ],
    [
      'changes that keep coming still leave 1 s after the last write',
      20_800,
      20_300,
      20_000,
      20_800,
      'Kept',
      21_300
    ],
    [
      'with no first change known, only the quiet period applies',
      20_300,
      0,
      undefined,
      20_200,
      'Kept',
      20_700
    ],
    [
      'past the gap, the quiet period still applies',
      5_000,
      0,
      5_000,
      5_000,
      'Kept',
      5_500
    ],
    ['losing focus while dirty writes now', 1_000, 0, 900, 900, 'Lost', 1_000],
    [
      'losing focus while not dirty does nothing',
      1_000,
      0,
      undefined,
      undefined,
      'Lost',
      undefined
    ],
    [
      'no events does nothing',
      1_000,
      0,
      undefined,
      undefined,
      'Kept',
      undefined
    ]
  ]
  for (const [
    description,
    now,
    lastWriteAt,
    firstEventAt,
    lastEventAt,
    focus,
    want
  ] of cases)
    expect([
      description,
      nextFlushAt(now, lastWriteAt, firstEventAt, lastEventAt, focus)
    ]).toStrictEqual([description, want])
})
