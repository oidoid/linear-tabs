import {expect, test} from 'bun:test'
import {formatTime} from './time.ts'

function at(day: number, hours: number, minutes: number): number {
  return new Date(2026, 11, day, hours, minutes).getTime()
}

test(
  'time: ISO date, short weekday, and a 12-hour clock without a leading ' +
    'zero or :00',
  () => {
    expect(
      [
        at(17, 0, 0),
        at(17, 12, 0),
        at(17, 9, 0),
        at(17, 15, 30),
        at(17, 0, 5),
        at(7, 18, 19)
      ].map(formatTime)
    ).toStrictEqual([
      '2026-12-17 Thu 12a',
      '2026-12-17 Thu 12p',
      '2026-12-17 Thu 9a',
      '2026-12-17 Thu 3:30p',
      '2026-12-17 Thu 12:05a',
      '2026-12-07 Mon 6:19p'
    ])
  }
)

test('time: no locale changes it, since it never asks one', () => {
  // every locale API throws while it formats, as a German or any default would
  // differ.
  const names = [
    'toLocaleString',
    'toLocaleDateString',
    'toLocaleTimeString'
  ] as const
  const saved = Object.getOwnPropertyDescriptors(Date.prototype)
  const savedFormat = Intl.DateTimeFormat
  const fail = (): never => {
    throw Error('consulted a locale')
  }
  try {
    Intl.DateTimeFormat = fail as unknown as typeof Intl.DateTimeFormat
    for (const name of names) Date.prototype[name] = fail
    expect(formatTime(at(17, 15, 30))).toBe('2026-12-17 Thu 3:30p')
  } finally {
    Intl.DateTimeFormat = savedFormat
    for (const name of names)
      // a property descriptor, not a method.
      // eslint-disable-next-line @typescript-eslint/unbound-method
      Object.defineProperty(Date.prototype, name, saved[name])
  }
})

test(
  'time: the pages and worker format ' + 'times only with formatTime()',
  async () => {
    const srcDir = `${import.meta.dirname}/../`
    const paths = [
      ...new Bun.Glob('{pages,worker,core}/*.ts').scanSync(srcDir)
    ].filter(path => !path.endsWith('.test.ts'))
    expect(paths.length).toBeGreaterThan(10)
    for (const path of paths) {
      if (path === 'core/time.ts') continue
      const code = await Bun.file(srcDir + path).text()
      expect(code).not.toMatch(
        /toLocale\w*String|DateTimeFormat|getHours|getDay\(|function formatTime/
      )
    }
  }
)
