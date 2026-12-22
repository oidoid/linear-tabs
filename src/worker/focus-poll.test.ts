import {expect, test} from 'bun:test'
import type {LastFocused} from './focus-poll.ts'
import {FocusPoll, readFocusedWinID, reuseFilePolls} from './focus-poll.ts'
import type {SyncFile} from './sync.ts'

/**
 * a poll over a recorded world: the focus `getLastFocused()` reports, whether
 * sync runs on its own, and each call the poll makes.
 */
class World {
  /** the focused window, or -1 for another app. */
  focus: number = 1
  /** a file is linked, outside manual sync. */
  autoSyncs: boolean = true
  /** Chromium allows the file. */
  access: boolean = true
  /** what autoSyncFile() finds while sync runs on its own. */
  readonly file: SyncFile = {
    name: 'linear.tabs',
    hasAccess: async () => await Promise.resolve(this.access)
  } as unknown as SyncFile
  /** runs once as autoSyncFile() reads, as a message racing a find would. */
  onAutoSyncs: (() => void) | undefined
  autoSyncFileThrows: boolean = false
  autoSyncFileReads: number = 0
  /** the next checkFile() throws. */
  checkThrows: boolean = false
  /** a question checkQuestion() keeps current waits, in manual sync. */
  asks: boolean = false
  /** what checkFile() waits on after it starts, eg a slow stat. */
  checkGate: Promise<void> = Promise.resolve()
  /** what happens during each sleep; after the last, the file is unlinked. */
  readonly steps: (() => void)[] = []
  readonly calls: string[] = []
  /** each file checkFile() checked. */
  readonly checked: SyncFile[] = []
  readonly sleeps: number[] = []
  /** how many times the focused window was queried. */
  focusReads: number = 0
  readonly errors: unknown[] = []
  readonly poll: FocusPoll = new FocusPoll({
    focusedWinID: async () => {
      this.focusReads++
      return await Promise.resolve(this.focus)
    },
    autoSyncFile: async () => {
      this.autoSyncFileReads++
      if (this.autoSyncFileThrows) throw Error('autoSyncFile() failed')
      const ret = this.autoSyncs && this.access ? this.file : undefined
      const hook = this.onAutoSyncs
      this.onAutoSyncs = undefined
      hook?.()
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
    checkQuestion: async () => {
      if (this.asks) this.calls.push('CheckQuestion')
      return await Promise.resolve(this.asks)
    },
    sleep: async millis => {
      this.sleeps.push(millis)
      const step = this.steps.shift()
      if (step) step()
      else this.unlink()
      await Promise.resolve()
    },
    reportError: err => {
      this.errors.push(err)
    }
  })

  /** sync stops, as on Unlink File, whose message calls run(). */
  unlink(): void {
    this.autoSyncs = false
    void this.poll.run()
  }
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

test('focus poll: polls every second until sync stops running on its own', async () => {
  const world = new World()
  world.steps.push(
    () => (world.focus = -1),
    () => (world.focus = 1)
  )
  await world.poll.run()
  expect(world.calls).toStrictEqual(['Check', 'Focus -1', 'Focus 1'])
  expect(world.sleeps).toStrictEqual([1_000, 1_000, 1_000])
})

for (const row of [
  {name: 'Chromium', focus: 1},
  {name: 'another app', focus: -1}
])
  test(`focus poll: in manual sync, polls every second only while a question waits, with ${row.name} focused`, async () => {
    const world = new World()
    world.autoSyncs = false
    world.focus = row.focus
    await world.poll.run()
    expect([world.calls, world.sleeps]).toStrictEqual([[], []])
    world.asks = true
    world.steps.push(
      () => {},
      () => (world.asks = false)
    )
    await world.poll.run()
    expect(world.calls).toStrictEqual(['CheckQuestion', 'CheckQuestion'])
    expect(world.sleeps).toStrictEqual([1_000, 1_000])
    // an extension API call a poll, or Chromium stops the worker.
    expect(world.focusReads).toBe(2)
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
      world.access = false
      // eg Open File… allowing the file again just as the poll found it lost.
      world.onAutoSyncs = () => {
        world.access = true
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
  'focus poll: a poll reuses the file it found for 10 polls and checks it, ' +
    'since each find reads the store, which costs Chromium CPU',
  async () => {
    const world = new World()
    for (let i = 0; i < 21; i++) expect(await world.poll.tick()).toBe(true)
    expect(reuseFilePolls).toBe(10)
    expect(world.autoSyncFileReads).toBe(3)
    expect(world.checked).toStrictEqual(
      Array.from({length: 21}, () => world.file)
    )
  }
)

test(
  'focus poll: manual sync begun on the options page, which sends no ' +
    'message, stops polling within 10 polls',
  async () => {
    const world = new World()
    await world.poll.tick()
    world.autoSyncs = false
    let polls = 1
    while (await world.poll.tick()) polls++
    expect(polls).toBe(10)
  }
)

test(
  'focus poll: run() has the next poll find the file again, since its ' +
    'message, eg Unlink File, may change it',
  async () => {
    const world = new World()
    world.steps.push(() => world.unlink())
    await world.poll.run()
    expect(world.calls).toStrictEqual(['Check'])
  }
)

test(
  'focus poll: a find that raced a run(), eg Unlink File, is used once, ' +
    'not reused',
  async () => {
    const world = new World()
    world.onAutoSyncs = () => world.unlink()
    // a poll with nothing else calling run(), so only the race unlinks.
    world.steps.push(() => {})
    await world.poll.run()
    expect(world.calls).toStrictEqual(['Check'])
  }
)

test(
  'focus poll: lost access has the next poll find the file again, which ' +
    'reports the loss and stops polling',
  async () => {
    const world = new World()
    await world.poll.tick()
    world.access = false
    expect(await world.poll.tick()).toBe(false)
    expect(world.autoSyncFileReads).toBe(2)
  }
)
