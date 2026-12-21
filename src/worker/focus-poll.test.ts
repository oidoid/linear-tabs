import {expect, test} from 'bun:test'
import type {LastFocused} from './focus-poll.ts'
import {FocusPoll, focusPollMillis, readFocusedWinID} from './focus-poll.ts'
import type {SyncFile} from './sync.ts'

/**
 * a poll over a recorded world: the focus `getLastFocused()` reports, whether
 * sync runs on its own, and each call the poll makes.
 */
class World {
  /** the focused window, or -1 for another app. */
  focus: number = 1
  autoSyncs: boolean = true
  /** what autoSyncFile() finds while sync runs on its own. */
  readonly file: SyncFile = {name: 'linear.tabs'} as unknown as SyncFile
  /** runs as autoSyncFile() reads, as a message racing the check would. */
  onAutoSyncs: (() => void) | undefined
  autoSyncFileThrows: boolean = false
  autoSyncFileReads: number = 0
  /** the next checkFile() throws. */
  checkThrows: boolean = false
  /** what checkFile() waits on after it starts, eg a slow stat. */
  checkGate: Promise<void> = Promise.resolve()
  /** what happens during each sleep; polling stops after the last. */
  readonly steps: (() => void)[] = []
  readonly calls: string[] = []
  /** each file checkFile() checked. */
  readonly checked: SyncFile[] = []
  readonly sleeps: number[] = []
  readonly errors: unknown[] = []
  readonly poll: FocusPoll = new FocusPoll({
    focusedWinID: async () => await Promise.resolve(this.focus),
    autoSyncFile: async () => {
      this.autoSyncFileReads++
      if (this.autoSyncFileThrows) throw Error('autoSyncFile() failed')
      const ret = this.autoSyncs ? this.file : undefined
      this.onAutoSyncs?.()
      this.onAutoSyncs = undefined
      return await Promise.resolve(ret)
    },
    onFocusChanged: async winID => {
      this.calls.push(`Focus ${winID}`)
      await Promise.resolve()
    },
    checkFile: async file => {
      if (this.checkThrows) {
        this.checkThrows = false
        throw Error('checkFile() failed')
      }
      this.calls.push('Check')
      this.checked.push(file)
      await this.checkGate
    },
    sleep: async millis => {
      this.sleeps.push(millis)
      const step = this.steps.shift()
      if (step) step()
      else this.autoSyncs = false
      await Promise.resolve()
    },
    reportError: err => {
      this.errors.push(err)
    }
  })
}

for (const row of [
  {name: 'a focused window', in: {focused: true, id: 7}, want: 7},
  {
    name: 'none for an unfocused one, as with another app focused',
    in: {focused: false, id: 7},
    want: -1
  },
  {name: 'none for a window without an ID', in: {focused: true}, want: -1}
] satisfies {name: string; in: LastFocused; want: number}[])
  test(`readFocusedWinID(): ${row.name}`, async () => {
    expect(
      await readFocusedWinID(async () => await Promise.resolve(row.in))
    ).toBe(row.want)
  })

test('readFocusedWinID(): none when the query fails, eg with no window open', async () => {
  expect(
    await readFocusedWinID(
      async () => await Promise.reject(Error('No last-focused window'))
    )
  ).toBe(-1)
})

for (const row of [
  {name: 'checks the file with Chromium focused', focus: 1, want: ['Check']},
  {name: 'does nothing with another app focused', focus: -1, want: []}
])
  test(`focus poll: a first poll only notes focus, and ${row.name}`, async () => {
    const world = new World()
    world.focus = row.focus
    await world.poll.tick()
    expect(world.calls).toStrictEqual(row.want)
  })

test(
  'focus poll: each change is reported once, and the file is checked only ' +
    'while Chromium has focus',
  async () => {
    const world = new World()
    await world.poll.tick()
    world.focus = -1
    await world.poll.tick()
    await world.poll.tick()
    world.focus = 2
    await world.poll.tick()
    await world.poll.tick()
    expect(world.calls).toStrictEqual(['Check', 'Focus -1', 'Focus 2', 'Check'])
  }
)

test("focus poll: an event reports at once, and the next poll doesn't repeat it", async () => {
  const world = new World()
  await world.poll.tick()
  world.focus = 2
  await world.poll.onFocusEvent(2)
  await world.poll.tick()
  expect(world.calls).toStrictEqual(['Check', 'Focus 2', 'Check'])
})

test(
  'focus poll: an event trailing the poll that saw the change still reports ' +
    'it, which sync takes as a stat',
  async () => {
    const world = new World()
    await world.poll.tick()
    world.focus = 2
    await world.poll.tick()
    await world.poll.onFocusEvent(2)
    expect(world.calls).toStrictEqual(['Check', 'Focus 2', 'Focus 2'])
  }
)

for (const row of [
  {
    name:
      'is ignored while Chromium keeps focus, as on clicking from the ' +
      'address bar into the page',
    focus: 1,
    want: ['Check']
  },
  {
    name: 'counts once Chromium lost focus',
    focus: -1,
    want: ['Check', 'Focus -1']
  },
  {
    name: 'reports the Chromium window that took focus',
    focus: 2,
    want: ['Check', 'Focus 2']
  }
])
  test(`focus poll: a -1 event ${row.name}`, async () => {
    const world = new World()
    await world.poll.tick()
    world.focus = row.focus
    await world.poll.onFocusEvent(-1)
    expect(world.calls).toStrictEqual(row.want)
  })

test('focus poll: an event during a slow poll waits for it', async () => {
  const world = new World()
  const gate = Promise.withResolvers<void>()
  world.checkGate = gate.promise
  const ticking = world.poll.tick()
  // bounded, so a poll that never checks fails rather than hangs.
  for (let i = 0; i < 100 && !world.calls.length; i++) await Promise.resolve()
  world.focus = 2
  const event = world.poll.onFocusEvent(2)
  for (let i = 0; i < 100; i++) await Promise.resolve()
  expect(world.calls).toStrictEqual(['Check'])
  gate.resolve()
  await Promise.all([ticking, event])
  expect(world.calls).toStrictEqual(['Check', 'Focus 2'])
})

test('focus poll: polls every half second until sync stops running on its own', async () => {
  const world = new World()
  world.steps.push(
    () => (world.focus = -1),
    () => (world.focus = 1)
  )
  await world.poll.run()
  expect(world.calls).toStrictEqual(['Check', 'Focus -1', 'Focus 1'])
  expect(world.sleeps).toStrictEqual([
    focusPollMillis,
    focusPollMillis,
    focusPollMillis
  ])
})

test('focus poll: a run() while polling starts no second poll', async () => {
  const world = new World()
  world.steps.push(
    () => {},
    () => {}
  )
  const first = world.poll.run()
  await world.poll.run()
  await first
  expect(world.calls).toStrictEqual(['Check', 'Check', 'Check'])
})

test(
  'focus poll: a run() just as polling stops keeps it polling, so sync ' +
    'turned back on is polled',
  async () => {
    const world = new World()
    world.steps.push(() => {
      world.autoSyncs = false
      // eg Open File… allowing the file again just as the poll found it lost.
      world.onAutoSyncs = () => {
        world.autoSyncs = true
        void world.poll.run()
      }
    })
    await world.poll.run()
    expect(world.calls).toStrictEqual(['Check', 'Check'])
  }
)

test(
  'focus poll: polling again notes focus afresh, rather than reporting a ' +
    'change made while stopped',
  async () => {
    const world = new World()
    await world.poll.run()
    world.focus = 2
    world.autoSyncs = true
    await world.poll.run()
    expect(world.calls).toStrictEqual(['Check', 'Check'])
  }
)

test('focus poll: a failed poll is reported, and polling goes on', async () => {
  const world = new World()
  world.checkThrows = true
  world.steps.push(() => {})
  await world.poll.run()
  expect(world.errors.map(String)).toStrictEqual(['Error: checkFile() failed'])
  expect(world.calls).toStrictEqual(['Check'])
})

test(
  'focus poll: a failed autoSyncFile() is reported and stops polling, until ' +
    'the next run()',
  async () => {
    const world = new World()
    world.autoSyncFileThrows = true
    await world.poll.run()
    expect(world.errors.map(String)).toStrictEqual([
      'Error: autoSyncFile() failed'
    ])
    expect(world.calls).toStrictEqual([])
    world.autoSyncFileThrows = false
    await world.poll.run()
    expect(world.calls).toStrictEqual(['Check'])
  }
)

test(
  'focus poll: a poll finds the file once, for both polling on and the ' +
    'check, since each read costs Chromium CPU',
  async () => {
    const world = new World()
    expect(await world.poll.tick()).toBe(true)
    expect(world.autoSyncFileReads).toBe(1)
    expect(world.checked).toStrictEqual([world.file])
    world.autoSyncs = false
    expect(await world.poll.tick()).toBe(false)
    expect(world.autoSyncFileReads).toBe(2)
    expect(world.calls).toStrictEqual(['Check'])
  }
)
