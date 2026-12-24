import {expect, jest, test} from 'bun:test'
import {Throttle} from './throttle.ts'

/** a throttle on a fake clock at 0, and when each flush began. */
class World {
  readonly flushes: number[] = []
  /** what each flush does: writes the file, nothing, as while paused, or fails. */
  flushing: 'Write' | 'Skip' | 'Fail' = 'Write'
  /** runs once between the next write's snapshot and its end. */
  duringWrite: (() => Promise<void>) | undefined
  readonly throttle: Throttle

  constructor() {
    jest.useFakeTimers({now: 0})
    this.throttle = new Throttle(async () => {
      this.flushes.push(Date.now())
      this.throttle.onFlush()
      if (this.flushing === 'Skip') return
      if (this.flushing === 'Fail') return this.throttle.onFail()
      const hook = this.duringWrite
      this.duringWrite = undefined
      await hook?.()
      this.throttle.onWrite()
    })
  }

  /** moves the clock a millisecond at a time, so async work keeps up. */
  async sleep(millis: number): Promise<void> {
    for (let i = 0; i < millis; i++) {
      jest.advanceTimersByTime(1)
      await settle()
    }
  }

  [Symbol.dispose](): void {
    jest.useRealTimers()
  }
}

/** lets the async work a timer started finish: the fake store never waits. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

test('throttle: a burst of changes flushes 500 ms after the last', async () => {
  using world = new World()
  await world.throttle.onChange()
  await world.sleep(100)
  await world.throttle.onChange()
  await world.sleep(2_000)
  expect(world.flushes).toStrictEqual([600])
  expect(world.throttle.isDirty()).toBe(false)
})

test('throttle: changes that never go quiet flush 1 s after the first, then each second', async () => {
  using world = new World()
  for (let i = 0; i < 10; i++) {
    await world.throttle.onChange()
    await world.sleep(400)
  }
  // the first change after each write starts the next wait.
  expect(world.flushes).toStrictEqual([1_000, 2_200, 3_400])
})

test('throttle: a change right after a write waits 1 s from the write', async () => {
  using world = new World()
  await world.throttle.onChange()
  await world.sleep(510)
  await world.throttle.onChange()
  await world.sleep(2_000)
  expect(world.flushes).toStrictEqual([500, 1_500])
})

test('throttle: a change during a write stays pending, and flushes 1 s after the write', async () => {
  using world = new World()
  world.duringWrite = async () => {
    await world.throttle.onChange()
    await Promise.resolve()
  }
  await world.throttle.onChange()
  await world.sleep(510)
  expect(world.throttle.isDirty()).toBe(true)
  await world.sleep(2_000)
  expect(world.flushes).toStrictEqual([500, 1_500])
  expect(world.throttle.isDirty()).toBe(false)
})

test('throttle: changes over a flush that writes nothing try again each second, not each change', async () => {
  using world = new World()
  world.flushing = 'Skip'
  for (let i = 0; i < 25; i++) {
    await world.throttle.onChange()
    await world.sleep(100)
  }
  expect(world.flushes).toStrictEqual([1_000, 2_000])
  expect(world.throttle.isDirty()).toBe(true)
})

test('throttle: losing focus flushes a pending change at once, even right after a write', async () => {
  using world = new World()
  await world.throttle.onChange()
  await world.sleep(510)
  await world.throttle.onChange()
  await world.throttle.onFocusLost()
  expect(world.flushes).toStrictEqual([500, 510])
  await world.sleep(2_000)
  expect(world.flushes).toHaveLength(2)
})

test('throttle: a change whose flush failed waits for losing focus, not a timer', async () => {
  using world = new World()
  world.flushing = 'Fail'
  await world.throttle.onChange()
  await world.sleep(3_000)
  expect(world.flushes).toStrictEqual([500])
  await world.throttle.onFocusLost()
  expect(world.flushes).toStrictEqual([500, 3_000])
})

test('throttle: a window closing holds a pending change 2 s, even on losing focus', async () => {
  using world = new World()
  await world.throttle.onChange()
  await world.sleep(100)
  world.throttle.onWinClosing()
  await world.throttle.onChange()
  await world.throttle.onFocusLost()
  await world.sleep(3_000)
  expect(world.flushes).toStrictEqual([2_100])
})

test('throttle: each window closing starts the hold over', async () => {
  using world = new World()
  for (let i = 0; i < 3; i++) {
    world.throttle.onWinClosing()
    await world.throttle.onChange()
    await world.sleep(1_500)
  }
  await world.sleep(3_000)
  expect(world.flushes).toStrictEqual([5_000])
})

test('throttle: with nothing pending, losing focus and scheduling flush nothing', async () => {
  using world = new World()
  await world.throttle.onFocusLost()
  await world.throttle.schedule()
  await world.sleep(2_000)
  expect(world.flushes).toStrictEqual([])
})
