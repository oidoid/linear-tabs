import {expect, setSystemTime, test} from 'bun:test'
import {readBackupChange} from '../core/backup-change.ts'
import type {Closing} from '../core/diff.ts'
import {listText} from '../core/listing.ts'
import {parse} from '../core/parse.ts'
import {tabs} from '../test/examples.ts'
import type {FakeTab} from '../test/fake-browser.ts'
import {FakeBrowser} from '../test/fake-browser.ts'
import type {FocusReport} from '../test/focus-report.ts'
import {focusReports} from '../test/focus-report.ts'
import {rejection} from '../test/rejection.ts'
import {
  Env,
  expectUnlinked,
  newEditor,
  newFailedFillEnv,
  newManualSyncEnv,
  newRestoreEnv,
  newShrunkStartEnv,
  restoreApproved,
  side,
  sides
} from '../test/sync-env.ts'
import {formatConfirm, formatNoChanges} from '../ui/format.ts'
import {confirmScope} from './confirm-scope.ts'
import type {Effect} from './decide.ts'
import {
  fileAskHash,
  isApproved,
  isNewBrowser,
  lostAccessStatus,
  needsRecheck,
  replaces
} from './decide.ts'
import {badgeText} from './notify.ts'
import type {Confirmation, ConfirmOrigin} from './store.ts'
import type {Sync} from './sync.ts'
import {Lock, noWinID} from './sync.ts'
import {maxWaitMillis, winCloseHoldMillis} from './throttle.ts'

// readme: Use. Chromium reports private windows to an extension allowed in
// incognito; Linear Tabs leaves them out of everything.
const privateText: string = tabs`
  https://secret.test/ Secret
  shh
    https://hidden.test/ Hidden
  `

/** as `Env.problems()` shows it. */
const lostAccess: string =
  'Failure Chromium dropped access to linear.tabs. Open File… to allow it again.'

test(
  'sync: reading the file opens ' + 'its tabs, then writes back titles',
  async () => {
    const env = new Env(
      'https://a/ A\n',
      tabs`
        https://a/ A
        https://b/ edited
        `
    )
    await env.sync.readFromFile('Force')
    expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
    // the new tab has no title yet.
    expect(env.file.text).toBe(tabs`
      https://a/ A
      https://b/ edited
      `)
    await env.loadTitles('B')
    expect(env.file.text).toBe(tabs`
      https://a/ A
      https://b/ B
      `)
  }
)

test(
  'sync: a parse error pauses syncing until the file parses, then the file ' +
    'wins',
  async () => {
    const env = new Env('https://a/ A\n', 'work\n')
    await env.sync.readFromFile('Force')
    expect(env.problems()).toStrictEqual(['Parse 1 E1 work'])
    // a browser change while paused writes nothing.
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://x/')
    await env.sync.onBrowserEvent()
    await env.sync.flush()
    expect(env.file.text).toBe('work\n')
    env.file.edit(tabs`
      work
        https://c/ C
      `)
    await env.sync.readFromFile('IfChanged')
    expect(env.problems()).toStrictEqual([])
    expect(env.urls()).toStrictEqual(['https://c/'])
  }
)

for (const row of [
  {
    name: 'a note above its tabs',
    in: tabs`
      Work: Q3
        note
        https://a/ A
      `
  },
  {
    name: 'a host with no scheme',
    in: tabs`
      Work: Q3
        b.test
        https://a/ A
      `
  },
  {
    name: 'its tab not indented',
    in: tabs`
      Work: Q3
      https://a/ A
      `
  },
  {name: 'its tab deleted', in: 'Work: Q3\n'}
] as const)
  test(`sync: Work: Q3 with ${row.name} pauses, and closes and opens nothing`, async () => {
    const env = new Env(
      'https://a/ A\n',
      tabs`
        Work: Q3
          https://a/ A
        `
    )
    await env.sync.readFromFile('Force')
    const before = env.tabs()
    expect(before).toStrictEqual(['[Work: Q3] https://a/'])
    env.file.edit(row.in, Date.now() + 1_000)
    await env.sync.readFromFile('Force')
    expect(env.tabs()).toStrictEqual(before)
    expect(env.problems()).toHaveLength(1)
    expect(env.file.text).toBe(row.in)
  })

for (const row of [
  {
    in: tabs`
      Work:
        note
        https://a/ A
        https://b/ B
      `,
    problems: ['Parse 2 E2   note'],
    want: ['[Work:] https://a/', '[Work:] https://b/']
  },
  // with no URL under it, Work: is a tab.
  {
    in: tabs`
      Work:
      https://a/ A
        https://b/ B
      `,
    problems: [],
    want: ['work:', 'https://a/']
  },
  {
    in: tabs`
      Work:
        a.test
      `,
    problems: [],
    want: ['work:']
  }
] as const)
  test(`sync: a Work: group edited to ${JSON.stringify(row.in)}`, async () => {
    const env = new Env(
      tabs`
        https://a/ A
        https://b/ B
        `,
      tabs`
        Work:
          https://a/ A
          https://b/ B
        `
    )
    await env.sync.readFromFile('Force')
    expect(env.tabs()).toStrictEqual([
      '[Work:] https://a/',
      '[Work:] https://b/'
    ])
    env.file.edit(row.in, Date.now() + 1_000)
    await env.sync.readFromFile('Force')
    expect(env.tabs()).toStrictEqual([...row.want])
    expect(env.problems()).toStrictEqual([...row.problems])
  })

// `Work:` is a URL, so slipping under one opens it rather than being an error.
for (const row of [
  {
    name: 'deleted',
    in: tabs`
      https://b/ B
      Work:
      `,
    want: ['https://b/', 'work:'],
    closes: true
  },
  {
    name: 'commented out',
    in: tabs`
      https://b/ B
      Work:
        # https://a/ A
      `,
    want: ['https://b/', 'work:'],
    closes: true
  },
  {
    name: 'unindented',
    in: tabs`
      https://b/ B
      Work:
      https://a/ A
      `,
    want: ['https://b/', 'work:', 'https://a/'],
    closes: false
  }
] as const)
  test(`sync: a Work: group's only line ${row.name} opens Work: as a tab, and closes ${row.closes ? "only that line's" : 'none'}`, async () => {
    const text = tabs`
      https://b/ B
      Work:
        https://a/ A
      `
    const env = new Env(text, text)
    await env.sync.readFromFile('Force')
    expect(env.tabs()).toStrictEqual(['https://b/', '[Work:] https://a/'])
    const tabID = env.browser.wins[0]!.tabs[1]!.id
    env.file.edit(row.in, Date.now() + 1_000)
    await env.sync.readFromFile('Force')
    expect(env.tabs()).toStrictEqual([...row.want])
    expect(env.browser.closed).toStrictEqual(row.closes ? [tabID] : [])
    expect(env.problems()).toStrictEqual([])
    expect(env.file.text).toBe(row.in)
  })

test('sync: a no-break space alone on a line splits windows, and stays', async () => {
  const text = 'https://a/ A\n\u00a0\nhttps://b/ B\n'
  const env = new Env(
    tabs`
      https://a/ A

      https://b/ B
      `,
    text
  )
  await env.sync.readFromFile('Force')
  expect(env.problems()).toStrictEqual([])
  expect(
    env.browser.wins.map(win => win.tabs.map(tab => tab.url))
  ).toStrictEqual([['https://a/'], ['https://b/']])
  expect(env.file.text).toBe(text)
})

test('sync: a tab that is only a scheme is written, and its line deleted closes it', async () => {
  const env = new Env('https://a/ A\n', 'https://a/ A\n')
  await env.sync.readFromFile('Force')
  await env.browser.createTab(env.browser.wins[0]!.id, 'data:')
  await env.sync.onBrowserEvent()
  await env.sync.flush()
  expect(env.file.text).toBe(tabs`
    https://a/ A
    data:
    `)
  env.file.edit('https://a/ A\n', Date.now() + 1_000)
  await env.sync.readFromFile('Force')
  expect(env.urls()).toStrictEqual(['https://a/'])
})

test("sync: a newer browser change never overwrites a save that doesn't parse", async () => {
  const env = new Env('https://a/ A\n', 'https://a/ A\n')
  await env.sync.readFromFile('Force')
  // a heading saved before its tabs, not read yet, then a newer tab.
  env.file.edit(
    tabs`
      https://a/ A
      work
      `,
    Date.now() - 10_000
  )
  await env.browser.createTab(env.browser.wins[0]!.id, 'https://x/')
  await env.sync.onBrowserEvent()
  await env.sync.flush()
  expect(env.file.text).toBe(tabs`
    https://a/ A
    work
    `)
  // read on returning to the browser, which pauses and reports.
  await env.sync.onFocusChanged(env.browser.wins[0]!.id)
  expect(env.file.text).toBe(tabs`
    https://a/ A
    work
    `)
  expect(env.problems()).toStrictEqual(['Parse 2 E1 work'])
})

test(
  "regrant: Open File…'s regained access writes browser changes since " +
    'startup to an unchanged file, and merges them with a changed one',
  async () => {
    const env = new Env('https://a/ A\n', 'https://a/ A\n')
    await env.sync.readFromFile('Force')
    // a restart without persistent access: browser changes write nothing.
    env.file.access = false
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://b/')
    await env.sync.onBrowserEvent()
    await env.sync.flush()
    env.file.access = true
    await env.sync.regranted()
    expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
    expect(env.file.text).toBe(tabs`
      https://a/ A
      https://b/
      `)
    expect(env.asked).toStrictEqual([])

    env.file.access = false
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://c/')
    await env.sync.onBrowserEvent()
    env.file.edit('https://a/ A\n', Date.now() + 1_000)
    env.file.access = true
    await env.sync.regranted()
    expect(env.asked).toStrictEqual([])
    expect(env.urls()).toStrictEqual(['https://a/', 'https://c/'])
    expect(env.file.text).toBe(tabs`
      https://a/ A
      https://c/
      `)
  }
)

test(
  'confirm: Apply to a file read whole never closes a tab opened while the ' +
    'prompt was open; it asks again, listing it',
  async () => {
    const tabs = Array.from({length: 12}, (_, i) => `https://t${i}/ T\n`).join(
      ''
    )
    // never synced, so there's no base to merge with: the file wins whole.
    const env = new Env(tabs, 'https://t0/ T\n', 'Confirm')
    await env.sync.readFromFile('Force')
    expect(env.asked.length).toBe(1)
    // eg visiting a closing line's tab, then opening another.
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://new/')
    await env.answer(0, true)
    expect(env.asked.length).toBe(2)
    expect(env.urls()).toContain('https://new/')
    expect(side(env.asked[1]!.closing)).toStrictEqual({tabs: 12, wins: 0})
    await env.answer(1, true)
    expect(env.urls()).toStrictEqual(['https://t0/'])
  }
)

test('confirm: a tab opened while the prompt was open is merged in, not closed', async () => {
  const tabs = Array.from({length: 12}, (_, i) => `https://t${i}/ T\n`).join('')
  const env = new Env(tabs, tabs, 'Confirm')
  await env.sync.readFromFile('Force')
  env.file.edit('https://t0/ T\n', Date.now() + 1_000)
  await env.sync.readFromFile('IfChanged')
  await env.browser.createTab(env.browser.wins[0]!.id, 'https://new/')
  await env.answer(0, true)
  expect(env.asked.length).toBe(1)
  expect(env.urls()).toStrictEqual(['https://t0/', 'https://new/'])
})

test(
  'confirm: an answer is used up once applied, so the same text later, eg ' +
    'by undo, asks again',
  async () => {
    const tabs = Array.from({length: 12}, (_, i) => `https://t${i}/ T\n`).join(
      ''
    )
    const env = new Env(tabs, tabs, 'Confirm')
    await env.sync.readFromFile('Force')
    env.file.edit('https://t0/ T\n', Date.now() + 1_000)
    await env.sync.readFromFile('IfChanged')
    await env.answer(0, true)
    expect(env.urls()).toStrictEqual(['https://t0/'])
    env.file.edit(tabs, Date.now() + 2_000)
    await env.sync.readFromFile('IfChanged')
    await env.answer(1, true)
    expect(env.urls().length).toBe(12)
    env.file.edit('https://t0/ T\n', Date.now() + 3_000)
    await env.sync.readFromFile('IfChanged')
    expect(env.asked.length).toBe(3)
    expect(env.urls().length).toBe(12)
  }
)

test(
  'sync: a read caught mid-save, eg a truncated file, closes nothing; the ' +
    'finished save is read instead',
  async () => {
    const env = new Env(
      tabs`
        https://a/ A
        https://b/ B
        `,
      'https://a/ A\n'
    )
    await env.sync.readFromFile('Force')
    env.file.edit(
      tabs`
        https://a/ A
        https://b/ B
        `,
      Date.now() + 1_000
    )
    await env.sync.readFromFile('IfChanged')
    const closed = env.browser.closed.length
    // the editor truncates, then writes the save.
    env.file.edit('', Date.now() + 2_000)
    env.file.editAfterRead(tabs`
      https://a/ A
      https://b/ B
      https://c/
      `)
    await env.sync.readFromFile('IfChanged')
    expect(env.browser.closed.length).toBe(closed)
    expect(env.urls()).toStrictEqual(['https://a/', 'https://b/', 'https://c/'])
  }
)

test('sync: a failed status report never stops later syncs', async () => {
  const env = new Env('https://a/ A\n', 'https://a/ A\n')
  await env.sync.readFromFile('Force')
  // eg an IndexedDB quota error saving the status.
  const update = env.store.update.bind(env.store)
  // the report fails, and so does the failure's own report.
  let fails = 2
  env.store.update = async step =>
    await update(vals => {
      const next = step(vals)
      if (next.state.status !== vals.status && fails > 0) {
        fails--
        throw Error('QuotaExceededError')
      }
      return next
    })
  env.file.edit('nope\n', Date.now() + 1_000)
  await rejection(env.sync.readFromFile('IfChanged'))
  env.file.edit('https://b/ B\n', Date.now() + 2_000)
  await env.sync.readFromFile('IfChanged')
  expect(fails).toBe(0)
  expect(env.urls()).toStrictEqual(['https://b/'])
})

test(
  "confirm: a newer edit that applies without asking drops the older edit's " +
    'question, so closing its prompt keeps the file',
  async () => {
    const tabs = Array.from({length: 12}, (_, i) => `https://t${i}/ T\n`).join(
      ''
    )
    const env = new Env(tabs, tabs, 'Confirm')
    await env.sync.readFromFile('Force')
    env.file.edit('https://t0/ T\n', Date.now() + 1_000)
    await env.sync.readFromFile('IfChanged')
    expect(env.asked.length).toBe(1)
    // trimmed to two closes, which don't ask.
    env.file.edit(tabs.split('\n').slice(2).join('\n'), Date.now() + 2_000)
    await env.sync.readFromFile('IfChanged')
    expect(env.urls().length).toBe(10)
    expect(env.session.has('pendingConfirm')).toBe(false)
    await env.removePrompt()
    expect(env.local.has('handle')).toBe(true)
  }
)

for (const how of ['closing 3 of its tabs', "turning on Don't ask"] as const)
  test(
    `confirm: a waiting edit that no longer asks after ${how} applies and ` +
      'drops its question, so changes write and closing its prompt keeps ' +
      'the file',
    async () => {
      const twelve = Array.from(
        {length: 12},
        (_, i) => `https://t${i}/ T\n`
      ).join('')
      const env = new Env(twelve, twelve, 'Confirm')
      await env.sync.readFromFile('Force')
      env.file.edit('https://t0/ T\n', Date.now() + 1_000)
      await env.sync.readFromFile('IfChanged')
      expect(env.asked.length).toBe(1)
      const win = env.browser.wins[0]!
      // 8 left to close, under the limit of 10.
      if (how === 'closing 3 of its tabs') {
        await env.browser.closeTabs(win.tabs.slice(1, 4).map(tab => tab.id))
        await env.sync.onBrowserEvent()
      } else env.local.set('dontAskBigApplies', true)
      // eg clicking into the prompt window, which reads the version again.
      await env.sync.onFocusChanged(win.id)
      expect(env.urls()).toStrictEqual(['https://t0/'])
      expect(env.session.has('pendingConfirm')).toBe(false)
      await env.browser.createTab(win.id, 'https://new/')
      await env.sync.onBrowserEvent()
      await env.sync.flush()
      expect(env.file.text).toBe(tabs`
        https://t0/ T
        https://new/
        `)
      await env.removePrompt()
      expect(env.local.has('handle')).toBe(true)
    }
  )

test(
  'confirm: Apply sent while a refocus read asks again applies once the ' +
    'read is done, and drops the question, so the page closing keeps the ' +
    'file',
  async () => {
    const tabs = Array.from({length: 12}, (_, i) => `https://t${i}/ T\n`).join(
      ''
    )
    const env = new Env(tabs, tabs, 'Confirm')
    await env.sync.readFromFile('Force')
    env.file.edit('https://t0/ T\n', Date.now() + 1_000)
    await env.sync.readFromFile('IfChanged')
    const asked = env.asked[0]!
    // Apply arrives as the read finds no approval, so the read asks again,
    // and the answer waits for it.
    const update = env.store.update.bind(env.store)
    let answering: Promise<void> | undefined
    env.store.update = async step => {
      const next = await update(step)
      answering ??= env.sync.answer(confirmScope(asked), true)
      return next
    }
    // a refocus, eg clicking into the prompt window.
    await env.sync.onFocusChanged(env.browser.wins[0]!.id)
    await answering
    env.store.update = update
    expect(env.urls()).toStrictEqual(['https://t0/'])
    expect(env.session.has('pendingConfirm')).toBe(false)
    // the page closes once answered, which reads as the X.
    await env.removePrompt()
    expect(env.local.has('handle')).toBe(true)
  }
)

test(
  'confirm: Apply, then Cancel or the X before the window closes, applies ' +
    'once and ' +
    'keeps the file',
  async () => {
    const tabs = Array.from({length: 12}, (_, i) => `https://t${i}/ T\n`).join(
      ''
    )
    const env = new Env(tabs, tabs, 'Confirm')
    await env.sync.readFromFile('Force')
    env.file.edit('https://t0/ T\n', Date.now() + 1_000)
    await env.sync.readFromFile('IfChanged')
    await Promise.all([
      env.answer(0, true),
      // the window's Cancel or its X, landing before the first answer clears.
      env.answer(0, false)
    ])
    expect(env.urls()).toStrictEqual(['https://t0/'])
    expect(env.local.has('handle')).toBe(true)
  }
)

test(
  'sync: a save caught half-written is ' +
    're-read, and never pauses or reports',
  async () => {
    const env = new Env('https://a/ A\n', 'https://a/ A\n')
    await env.sync.readFromFile('Force')
    // eg an editor that truncates, then writes: the first read sees a group
    // with no tab yet.
    env.file.edit(
      tabs`
        https://a/ A
        work
        `,
      Date.now() + 1_000
    )
    env.file.editAfterRead(tabs`
      https://a/ A
      work
        https://b/ B
      `)
    await env.sync.readFromFile('Force')
    expect(env.reported.flatMap(stat => stat.problems)).toStrictEqual([])
    expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
  }
)

test('sync: a parse error that stays reports after one re-read', async () => {
  const env = new Env('https://a/ A\n', 'https://a/ A\n')
  await env.sync.readFromFile('Force')
  env.file.edit(
    tabs`
      https://a/ A
      work
      `,
    Date.now() + 1_000
  )
  await env.sync.readFromFile('Force')
  expect(env.problems()).toStrictEqual(['Parse 2 E1 work'])
})

test(
  'sync: a parse error leaves the last ' +
    'sync time alone, and a fix moves it',
  async () => {
    const env = new Env('https://a/ A\n', 'https://a/ A\n')
    await env.sync.readFromFile('Force')
    const synced = env.status()?.lastSyncAt
    expect(synced).toBeNumber()
    env.file.edit('work\n', Date.now() + 1_000)
    await Bun.sleep(2)
    await env.sync.readFromFile('Force')
    expect(env.status()?.lastSyncAt).toBe(synced)
    env.file.edit('https://b/ B\n', Date.now() + 2_000)
    await env.sync.readFromFile('Force')
    expect(env.status()?.lastSyncAt).toBeGreaterThan(synced!)
  }
)

test(
  'sync: switching to an empty file writes ' +
    'the browser to it without asking',
  async () => {
    const env = new Env(
      tabs`
        https://a/ A
        https://b/ B
        `,
      ''
    )
    await env.sync.switchFile()
    expect(env.asked).toStrictEqual([])
    expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
    expect(env.file.text).toBe(tabs`
      https://a/ A
      https://b/ B
      `)
  }
)

test(
  "sync: a new file picked while the last one's parse error paused syncing " +
    'clears the errors and syncs',
  async () => {
    const env = new Env('https://a/ A\n', 'work\n')
    await env.sync.readFromFile('Force')
    expect(env.problems()).toStrictEqual(['Parse 1 E1 work'])
    // Create File…: a new, blank file.
    env.file.edit('')
    await env.sync.switchFile()
    expect(env.file.text).toBe('https://a/ A\n')
    expect(env.problems()).toStrictEqual([])
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://b/')
    await env.sync.onBrowserEvent()
    await env.sync.flush()
    expect(env.file.text).toBe(tabs`
      https://a/ A
      https://b/
      `)
  }
)

test(
  "sync: Cancel on the last file's question, left open after Create File…, " +
    'keeps the new file',
  async () => {
    const tabs = Array.from({length: 12}, (_, i) => `https://t${i}/ T\n`).join(
      ''
    )
    const env = new Env(tabs, tabs, 'Confirm')
    await env.sync.readFromFile('Force')
    env.file.edit('https://t0/ T\n', Date.now() + 1)
    await env.sync.readFromFile('IfChanged')
    expect(env.asked.length).toBe(1)
    env.file.edit('', Date.now() + 2)
    await env.sync.switchFile()
    await env.answer(0, false)
    expect(env.local.has('handle')).toBe(true)
    expect(env.urls().length).toBe(12)
  }
)

test(
  'sync: a tab that fails to open is an error on the badge, and its line ' +
    'stays in the file',
  async () => {
    const env = new Env(
      'https://a/ A\n',
      tabs`
        https://a/ A
        https://bad/ Bad
        `
    )
    const createTab = env.browser.createTab.bind(env.browser)
    env.browser.createTab = async (winID, url) => {
      if (url === 'https://bad/') throw Error('blocked')
      return await createTab(winID, url)
    }
    await env.sync.readFromFile('Force')
    expect(env.problems()).toStrictEqual([
      'Failure CreateTab https://bad/: blocked'
    ])
    expect(badgeText(env.status()!)).toBe('1')
    expect(env.file.text).toBe(tabs`
      https://a/ A
      https://bad/ Bad
      `)
    expect(env.file.writes).toBe(0)
  }
)

test(
  'sync: a browser that never matches the file is an error on the badge, ' +
    "and the file isn't overwritten",
  async () => {
    const env = new Env(
      tabs`
        https://a/ A
        w
          https://b/ B
        `,
      tabs`
        https://a/ A
        Work
          https://b/ B
        `
    )
    // eg a browser that ignores the rename.
    env.browser.setGroupTitle = async () => {}
    await env.sync.readFromFile('Force')
    expect(env.problems()).toStrictEqual([
      "Failure SetGroupTitle: still doesn't match the file after 3 tries"
    ])
    expect(badgeText(env.status()!)).toBe('1')
    expect(env.file.text).toBe(tabs`
      https://a/ A
      Work
        https://b/ B
      `)
    expect(env.file.writes).toBe(0)
  }
)

test(
  'sync: an edit saved between the read and the write is kept and merged, ' +
    'not overwritten',
  async () => {
    const env = new Env('https://a/ A\n', 'https://a/ A\n')
    await env.sync.readFromFile('Force')
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://b/')
    await env.sync.onBrowserEvent()
    // the editor saves just after the write reads the file.
    env.file.editAfterRead(tabs`
      https://a/ A
      https://c/ C
      `)
    await env.sync.flush()
    expect(env.urls()).toStrictEqual(['https://a/', 'https://c/', 'https://b/'])
    expect(env.file.text).toBe(tabs`
      https://a/ A
      https://c/ C
      https://b/
      `)
  }
)

test(
  'sync: picking a file of only blank lines writes the browser to it ' +
    'without asking',
  async () => {
    const env = new Env('https://a/ A\n', '\n\n  \n')
    await env.sync.switchFile()
    expect(env.asked).toStrictEqual([])
    expect(env.file.text).toBe('https://a/ A\n')
  }
)

/** what can reach the worker between a pick and its message. */
const beforePicked: {
  readonly name: string
  readonly run: (env: Env) => Promise<void>
}[] = [
  {
    name: 'a focus change',
    run: async env => await env.sync.onFocusChanged(env.browser.wins[0]!.id)
  },
  {name: 'a poll', run: async env => void (await env.poll.tick())},
  {
    name: 'a browser change',
    run: async env => {
      await env.sync.onBrowserEvent()
      await env.sync.flush()
    }
  },
  {
    name: 'a worker restart',
    run: async env => {
      const worker = env.restartWorker()
      await worker.resume()
      await worker.onFocusChanged(env.browser.wins[0]!.id)
    }
  },
  {name: 'a browser restart', run: async env => await env.startBrowser()},
  {name: 'an extension reload', run: async env => await env.reload()}
]

for (const {name, run} of beforePicked) {
  const text = tabs`
    https://a/ A
    https://b/ B
      note
    `

  test(`sync: another file picked asks first, even if ${name} beats its message or the page closed`, async () => {
    const env = new Env(text, text)
    await env.sync.readFromFile('Force')
    const prev = await env.pick('https://c/ C\n')
    await run(env)
    // the page may close here, and never send its message.
    expect(env.asked.at(-1)?.origin.type).toBe('FirstApply')
    expect(env.asked.at(-1)?.closing?.tabs).toBe(2)
    expect(env.browser.closed).toStrictEqual([])
    await env.sync.switchFile()
    expect(env.prompts.filter(prompt => prompt === 'Open')).toHaveLength(1)
    expect(env.browser.closed).toStrictEqual([])
    expect(env.file.text).toBe('https://c/ C\n')
    await env.answer(-1, true)
    expect(env.urls()).toStrictEqual(['https://c/'])
    expect(env.file.text).toBe('https://c/ C\n')
    expect(prev.text).toBe(text)
  })

  test(`sync: a blank file picked is filled without asking, even if ${name} beats its message or the page closed`, async () => {
    const env = new Env(text, text)
    await env.sync.readFromFile('Force')
    // the last file's error, which the new one doesn't have.
    env.file.edit('work\n', 1)
    await env.sync.readFromFile('IfChanged')
    const prev = await env.pick('')
    await run(env)
    const want = tabs`
      https://a/ A
      https://b/ B
      `
    expect(env.file.text).toBe(want)
    await env.sync.switchFile()
    expect(env.asked).toStrictEqual([])
    expect(env.browser.closed).toStrictEqual([])
    expect(env.file.text).toBe(want)
    expect(env.problems()).toStrictEqual([])
    expect(prev.text).toBe('work\n')
  })

  test(`manual sync: a blank file picked is filled by ${name}, even if the page closed before its message`, async () => {
    const env = await newManualSyncEnv(text)
    const prev = await env.pick('')
    await run(env)
    expect(env.file.text).toBe(tabs`
      https://a/ A
      https://b/ B
      `)
    expect(env.browser.closed).toStrictEqual([])
    expect(env.asked).toStrictEqual([])
    expect(prev.text).toBe(text)
  })
}

for (const how of ['a reload', 'a browser start'] as const)
  test(`update: a file 0.1.6 linked, its settings, and its backups last through ${how}`, async () => {
    const text = tabs`
      https://a/ A
        note
      https://b/ B
      `
    const env = new Env(text, text)
    const {stamp} = await env.file.readText()
    const settings = {
      disableBackups: true,
      dontAskBigApplies: false,
      manualSyncOnly: false
    }
    // all that 0.1.5 and 0.1.6 leave stored of a file in sync.
    const stored = {
      ...settings,
      handle: 'picked',
      firstApplyPending: false,
      rawBase: text,
      stamp,
      status: {filename: 'linear.tabs', lastSyncAt: 5, problems: []},
      syncedHash: stamp.hash
    }
    env.local.clear()
    for (const [key, val] of Object.entries(stored)) env.local.set(key, val)
    env.backups.push('https://old/ Old\n')
    await restartWorkerWith(env, how)
    env.file.edit(`${text}https://c/ C\n`, Date.now() + 1_000)
    await env.sync.readFromFile('IfChanged')
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://d/')
    await env.sync.onBrowserEvent()
    await env.sync.flush()
    // an edit, not a file just picked.
    expect(env.asked).toStrictEqual([])
    expect(env.urls()).toStrictEqual([
      'https://a/',
      'https://b/',
      'https://c/',
      'https://d/'
    ])
    expect(env.file.text).toBe(`${text}https://c/ C\nhttps://d/\n`)
    expect(Object.fromEntries(env.local)).toMatchObject(settings)
    expect(env.backups).toStrictEqual(['https://old/ Old\n'])
  })

test('sync: a copy of the last file, picked before a browser change is written, asks rather than taking the change', async () => {
  const text = 'https://a/ A\n'
  const env = new Env(text, text)
  await env.sync.readFromFile('Force')
  await env.browser.createTab(env.browser.wins[0]!.id, 'https://b/')
  await env.sync.onBrowserEvent()
  await env.pick(text)
  await env.sync.flush()
  expect(env.asked.at(-1)?.origin.type).toBe('FirstApply')
  expect(env.file.text).toBe(text)
  expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
})

test("sync: another file picked while the last one's edit applies still asks first", async () => {
  const env = new Env('https://a/ A\n', 'https://a/ A\n')
  await env.sync.readFromFile('Force')
  env.file.edit(
    tabs`
      https://a/ A
      https://b/ B
      `,
    1
  )
  const createTab = env.browser.createTab.bind(env.browser)
  env.browser.createTab = async (winID, url) => {
    env.browser.createTab = createTab
    await env.pick('https://c/ C\n')
    return await createTab(winID, url)
  }
  await env.sync.readFromFile('IfChanged')
  await env.sync.onFocusChanged(env.browser.wins[0]!.id)
  expect(env.asked.at(-1)?.origin.type).toBe('FirstApply')
  expect(env.browser.closed).toStrictEqual([])
  expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
  expect(env.file.text).toBe('https://c/ C\n')
})

test("sync: another file picked, but gone, as the last one's write fails says so", async () => {
  const env = new Env('https://a/ A\n', 'https://a/ A\n')
  await env.sync.readFromFile('Force')
  await env.browser.createTab(env.browser.wins[0]!.id, 'https://b/')
  env.file.writeText = async () => {
    await env.pick('https://c/ C\n')
    env.file.gone = true
    throw Error('disk full')
  }
  await env.sync.flush()
  expect(env.problems()).toStrictEqual([
    'Failure A requested file could not be found.'
  ])
})

test('sync: a blank file picked whose first read fails is filled on the next focus', async () => {
  const text = 'https://a/ A\n'
  const env = new Env(text, text)
  await env.sync.readFromFile('Force')
  await env.pick('')
  const readText = env.file.readText.bind(env.file)
  env.file.readText = async () => {
    env.file.readText = readText
    return await Promise.reject(Error('busy'))
  }
  await env.sync.switchFile()
  expect(env.problems()).toStrictEqual(['Failure busy'])
  await env.sync.onFocusChanged(env.browser.wins[0]!.id)
  expect(env.browser.closed).toStrictEqual([])
  expect(env.file.text).toBe(text)
  expect(env.problems()).toStrictEqual([])
})

test('sync: a worker stopped before it marks a picked blank file synced fills it on resume', async () => {
  const text = 'https://a/ A\n'
  const env = new Env(text, text)
  await env.sync.readFromFile('Force')
  await env.pick('')
  const stopped = Promise.withResolvers<void>()
  const writeText = env.file.writeText.bind(env.file)
  env.file.writeText = async (text, over) => {
    env.file.writeText = writeText
    await writeText(text, over)
    stopped.resolve()
    return await new Promise<never>(() => {})
  }
  void env.sync.switchFile()
  await stopped.promise
  await env.restartWorker().resume()
  expect(env.browser.closed).toStrictEqual([])
  expect(env.file.text).toBe(text)
})

for (const text of ['', ' \n'])
  test(`sync: a failed first write to ${JSON.stringify(text)} closes nothing, and the next browser change retries it`, async () => {
    const env = await newFailedFillEnv(text)
    const winID = env.browser.wins[0]!.id
    await env.poll.tick()
    await env.focus(noWinID, 'Reported')
    await env.focus(winID, 'Reported')
    expect(env.browser.closed).toStrictEqual([])
    expect(env.asked).toStrictEqual([])
    expect(env.problems()).toStrictEqual(['Failure disk full'])
    await env.browser.createTab(winID, 'https://d/')
    await env.sync.onBrowserEvent()
    await env.sync.flush()
    expect(env.problems()).toStrictEqual([])
    expect(env.file.text).toBe(tabs`
      https://a/ A
      https://b/ B
      https://c/ C
      https://d/
      `)
  })

for (const row of [
  {
    name: 'a worker restart',
    next: async (env: Env) => await env.restartWorker().resume()
  },
  {
    name: 'a browser restart',
    next: async (env: Env) => await env.startBrowser()
  },
  {
    name: 'an editor saving the blank file unchanged',
    next: async (env: Env) => {
      env.file.edit('', Date.now() + 1_000)
      await env.poll.tick()
    }
  }
])
  test(`sync: ${row.name} after a failed first write fills the blank file`, async () => {
    const env = await newFailedFillEnv('')
    await row.next(env)
    expect(env.browser.closed).toStrictEqual([])
    expect(env.problems()).toStrictEqual([])
    expect(env.file.text).toBe(tabs`
      https://a/ A
      https://b/ B
      https://c/ C
      `)
  })

test('sync: a worker stopped before the first write fills the blank file on resume', async () => {
  const text = tabs`
    https://a/ A
    https://b/ B
    `
  const env = new Env(text, '')
  const stopped = Promise.withResolvers<void>()
  const writeText = env.file.writeText.bind(env.file)
  env.file.writeText = async () => {
    env.file.writeText = writeText
    stopped.resolve()
    return await new Promise<never>(() => {})
  }
  void env.sync.switchFile()
  await stopped.promise
  await env.restartWorker().resume()
  expect(env.browser.closed).toStrictEqual([])
  expect(env.file.text).toBe(text)
})

for (const row of [
  {
    name: 'a refocus',
    next: async (env: Env) =>
      await env.sync.onFocusChanged(env.browser.wins[0]!.id)
  },
  {
    name: 'a browser restart',
    next: async (env: Env) => await env.startBrowser()
  }
])
  test(`sync: an edit to the blank file after a failed first write wins on ${row.name}`, async () => {
    const env = await newFailedFillEnv('')
    env.file.edit('https://x/ X\n', Date.now() + 1_000)
    await row.next(env)
    expect(env.urls()).toStrictEqual(['https://x/'])
    expect(env.file.text).toBe('https://x/ X\n')
    expect(env.backups.at(-1)).toBe(tabs`
      https://a/ A
      https://b/ B
      https://c/ C
      `)
  })

test('manual sync: a blank file picked is still filled if an editor saves it, blank, just before the first write', async () => {
  const text = 'https://a/ A\n'
  const env = await newManualSyncEnv(text)
  await env.pick('')
  saveDuringBackup(env, '')
  await env.sync.switchFile()
  expect(env.file.text).toBe(text)
  expect(env.asked).toStrictEqual([])
})

test('manual sync: a failed first write, then turning it off without file access, closes nothing', async () => {
  const env = await newFailedFillEnv('', true)
  env.file.access = false
  await env.sync.endManualSync()
  env.file.access = true
  await env.sync.regranted()
  expect(env.browser.closed).toStrictEqual([])
  expect(env.file.text).toBe(tabs`
    https://a/ A
    https://b/ B
    https://c/ C
    `)
})

test('sync: a browser change newer than the file is written', async () => {
  const env = new Env('https://a/ A\n', 'https://a/ A\n')
  await env.sync.readFromFile('Force')
  await env.browser.createTab(env.browser.wins[0]!.id, 'https://b/')
  await env.sync.onBrowserEvent()
  await env.sync.flush()
  expect(env.file.text).toBe(tabs`
    https://a/ A
    https://b/
    `)
  expect(env.backups).toStrictEqual(['https://a/ A\n'])
})

test('sync: a browser change with no file linked leaves nothing pending', async () => {
  const env = new Env('https://a/ A\n', 'https://a/ A\n')
  await env.sync.readFromFile('Force')
  await env.sync.unlinkFile()
  const session = new Map(env.session)
  await env.browser.createTab(env.browser.wins[0]!.id, 'https://b/')
  await env.sync.onBrowserEvent()
  await env.sync.flush()
  expect(env.session).toStrictEqual(session)
  expect(env.file.text).toBe('https://a/ A\n')
})

test(
  'sync: a file picked after an unlink takes the browser changes since, ' +
    'then later ones',
  async () => {
    const env = new Env('https://a/ A\n', 'https://a/ A\n')
    await env.sync.readFromFile('Force')
    await env.sync.unlinkFile()
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://b/')
    await env.sync.onBrowserEvent()
    // Create File…: a new, blank file.
    env.local.set('handle', 'picked')
    env.file.edit('')
    await env.sync.switchFile()
    expect(env.file.text).toBe(tabs`
      https://a/ A
      https://b/
      `)
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://c/')
    await env.sync.onBrowserEvent()
    await env.sync.flush()
    expect(env.file.text).toBe(tabs`
      https://a/ A
      https://b/
      https://c/
      `)
    const {writes} = env.file
    await env.sync.flush()
    expect(env.file.writes).toBe(writes)
  }
)

test("sync: a tab that's still loading keeps its line in the file", async () => {
  const text = tabs`
    https://a.test/ A
    https://b.test/ My Notes
      note
    `
  // a private window, so syncs read tabs as Chromium reports them.
  const env = new Env(text, text, 'NoConfirm', privateText)
  await env.sync.readFromFile('Force')
  const win = env.browser.wins[0]!
  win.tabs[1]!.loading = true
  await env.browser.createTab(win.id, 'https://c.test/')
  await env.sync.onBrowserEvent()
  await env.sync.flush()
  expect(env.file.text).toBe(tabs`
    https://a.test/ A
    https://b.test/ My Notes
      note
    https://c.test/
    `)
})

for (const row of [
  {
    name: 'a tab',
    lands: 'https://b/',
    want: tabs`
      https://a/ A
      https://b/ B
        note
      work
        https://c/ C
      `
  },
  {
    name: 'a redirected tab',
    lands: 'https://to/',
    want: tabs`
      https://a/ A
      https://to/
        note
      work
        https://c/ C
      `
  }
])
  test(`sync: a write failing after ${row.name} opened doesn't open it twice on the retry`, async () => {
    const env = new Env('https://a/ A\n', 'https://a/ A\n')
    await env.sync.readFromFile('Force')
    env.browser.redirects.set('https://b/', row.lands)
    // a mixed indent, so the read writes the file back.
    env.file.edit(
      tabs`
        https://a/ A
        https://b/ B
          note
        work
        ⇥https://c/ C
        `,
      Date.now() + 1_000
    )
    const writeText = env.file.writeText.bind(env.file)
    env.file.writeText = async () => {
      env.file.writeText = writeText
      return await Promise.reject(Error('disk full'))
    }
    await env.sync.onFocusChanged(env.browser.wins[0]!.id)
    expect(env.problems()).toStrictEqual(['Failure disk full'])
    const urls = ['https://a/', row.lands, 'https://c/']
    expect(env.urls()).toStrictEqual(urls)
    await env.poll.tick()
    expect(env.problems()).toStrictEqual([])
    expect(env.urls()).toStrictEqual(urls)
    expect(env.browser.closed).toStrictEqual([])
    expect(env.file.text).toBe(row.want)
  })

test('sync: an edit applied but not written back is, by the first poll with space for it', async () => {
  const text = 'https://a/ A\n'
  const env = new Env(text, text)
  await env.sync.readFromFile('Force')
  const freeSpace = fillDisk(env)
  // retitled, so there's something to write back.
  env.browser.wins[0]!.tabs[0]!.title = 'A2'
  env.file.edit(`${text}https://b/ B\n`, Date.now() + 1_000)
  await env.sync.onFocusChanged(env.browser.wins[0]!.id)
  for (let i = 0; i < 2; i++) {
    await env.poll.tick()
    expect(env.problems()).toStrictEqual(['Failure disk full'])
  }
  freeSpace()
  await env.poll.tick()
  expect(env.problems()).toStrictEqual([])
  expect(env.file.text).toBe('https://a/ A2\nhttps://b/ B\n')
})

test('sync: a blank file picked, then saved still blank, is filled by the first poll with space for it', async () => {
  const text = 'https://a/ A\n'
  const env = new Env(text, text)
  await env.pick('')
  const freeSpace = fillDisk(env)
  await env.sync.switchFile()
  env.file.edit('', Date.now() + 1_000)
  for (let i = 0; i < 2; i++) {
    await env.poll.tick()
    expect(env.problems()).toStrictEqual(['Failure disk full'])
  }
  freeSpace()
  await env.poll.tick()
  expect(env.problems()).toStrictEqual([])
  expect(env.file.text).toBe(text)
})

test('sync: a half-typed save after an edit applied but failed to write back waits for your return', async () => {
  const text = tabs`
    https://a/ A
    https://b/ B
    `
  const env = new Env(text, text)
  await env.sync.readFromFile('Force')
  const freeSpace = fillDisk(env)
  // retitled, so there's something to write back.
  env.browser.wins[0]!.tabs[0]!.title = 'A2'
  const edited = `${text}https://c/ C\n`
  env.file.edit(edited, Date.now() + 1_000)
  await env.sync.onFocusChanged(env.browser.wins[0]!.id)
  expect(env.problems()).toStrictEqual(['Failure disk full'])
  await env.sync.onFocusChanged(noWinID)
  const half = edited.replace('https://b/ B', 'https://exa')
  env.file.edit(half, Date.now() + 2_000)
  await env.sync.onBrowserEvent()
  await env.sync.flush()
  expect(env.urls()).toStrictEqual(['https://a/', 'https://b/', 'https://c/'])
  expect(env.file.text).toBe(half)
  freeSpace()
  await env.sync.onFocusChanged(env.browser.wins[0]!.id)
  expect(env.urls()).toStrictEqual(['https://a/', 'https://exa/', 'https://c/'])
})

test('sync: a browser change whose write fails is written on leaving Chromium', async () => {
  const env = new Env('https://a/ A\n', 'https://a/ A\n')
  await env.sync.readFromFile('Force')
  await env.browser.createTab(env.browser.wins[0]!.id, 'https://b/')
  await env.sync.onBrowserEvent()
  failNextWrite(env)
  await env.sync.flush()
  expect(env.problems()).toStrictEqual(['Failure disk full'])
  await env.focus(noWinID, 'Reported')
  expect(env.problems()).toStrictEqual([])
  expect(env.file.text).toBe(tabs`
    https://a/ A
    https://b/
    `)
})

test('sync: a browser change during a write is written next', async () => {
  const env = new Env('https://a/ A\n', 'https://a/ A\n')
  await env.sync.readFromFile('Force')
  await env.browser.createTab(env.browser.wins[0]!.id, 'https://b/')
  await env.sync.onBrowserEvent()
  // a tab opened after the write's snapshot, reported before it finishes.
  const writeText = env.file.writeText.bind(env.file)
  env.file.writeText = async (text, over) => {
    env.file.writeText = writeText
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://c/')
    await env.sync.onBrowserEvent()
    return await writeText(text, over)
  }
  await env.sync.flush()
  expect(env.file.text).toBe(tabs`
    https://a/ A
    https://b/
    `)
  await env.sync.flush()
  expect(env.file.text).toBe(tabs`
    https://a/ A
    https://b/
    https://c/
    `)
})

test('sync: a tab opened while a page keeps retitling itself is written', async () => {
  const env = new Env('https://a/ A\n', 'https://a/ A\n')
  await env.sync.readFromFile('Force')
  const win = env.browser.wins[0]!
  for (let i = 0; i < 5; i++) {
    win.tabs[0]!.title = `A${i}`
    await env.sync.onBrowserEvent()
    if (i === 1) {
      await env.browser.createTab(win.id, 'https://b/')
      await env.sync.onBrowserEvent()
    }
    await Bun.sleep(400) // under the 500 ms of quiet a write waits for.
  }
  expect(env.file.text).toInclude('https://b/')
  // 2 s of changes.
  expect(env.file.writes).toBeLessThanOrEqual(2)
})

test('sync: a browser change during a write waits 1 s after it', async () => {
  const env = new Env('https://a/ A\n', 'https://a/ A\n')
  await env.sync.readFromFile('Force')
  const writtenAt: number[] = []
  const writeText = env.file.writeText.bind(env.file)
  env.file.writeText = async (text, over) => {
    writtenAt.push(performance.now())
    if (writtenAt.length === 1) {
      await env.browser.createTab(env.browser.wins[0]!.id, 'https://c/')
      await env.sync.onBrowserEvent()
    }
    return await writeText(text, over)
  }
  await env.browser.createTab(env.browser.wins[0]!.id, 'https://b/')
  await env.sync.onBrowserEvent()
  await env.sync.flush()
  await Bun.sleep(1_300)
  expect(env.file.text).toBe(tabs`
    https://a/ A
    https://b/
    https://c/
    `)
  expect(writtenAt).toHaveLength(2)
  // a timer may fire a few ms early.
  expect(writtenAt[1]! - writtenAt[0]!).toBeGreaterThan(950)
})

test("sync: a page retitling itself over an unread save doesn't read the file each time", async () => {
  const env = new Env('https://a/ A\n', 'https://a/ A\n')
  await env.sync.readFromFile('Force')
  const text = tabs`
    https://a/ A
    https://b/ B
    `
  env.file.edit(text, Date.now() + 1_000)
  const reads = env.file.reads
  for (let i = 0; i < 24; i++) {
    env.browser.wins[0]!.tabs[0]!.title = `A${i}`
    await env.sync.onBrowserEvent()
    await Bun.sleep(100)
  }
  // 2.4 s of changes: tried again each second, never written.
  expect(env.file.reads - reads).toBeWithin(1, 4)
  expect(env.file.text).toBe(text)
})

test(
  'sync: disabling backups keeps the saved ones and writes none; enabling ' +
    'resumes',
  async () => {
    const env = new Env('https://a/ A\n', 'https://a/ A\n')
    env.backups.push('https://old/ Old\n')
    env.local.set('disableBackups', true)
    await env.sync.readFromFile('Force')
    const winID = env.browser.wins[0]!.id
    await env.browser.createTab(winID, 'https://b/')
    await env.sync.onBrowserEvent()
    await env.sync.flush()
    expect(env.file.text).toBe(tabs`
      https://a/ A
      https://b/
      `)
    expect(env.backups).toStrictEqual(['https://old/ Old\n'])
    env.local.set('disableBackups', false)
    await env.browser.createTab(winID, 'https://c/')
    await env.sync.onBrowserEvent()
    await env.sync.flush()
    expect(env.backups).toStrictEqual([
      'https://old/ Old\n',
      tabs`
        https://a/ A
        https://b/
        `
    ])
  }
)

test('sync: with backups disabled, a write keeps no backup', async () => {
  const env = new Env('https://a/ A\n', 'https://a/ A\n')
  env.local.set('disableBackups', true)
  await env.sync.readFromFile('Force')
  await env.browser.createTab(env.browser.wins[0]!.id, 'https://b/')
  await env.sync.onBrowserEvent()
  await env.sync.flush()
  expect(env.file.text).toBe(tabs`
    https://a/ A
    https://b/
    `)
  expect(env.backups).toStrictEqual([])
})

test(
  'sync: Clear Backups… always asks, and deletes every backup only on ' +
    'Delete',
  async () => {
    const env = new Env('https://a/ A\n', 'https://a/ A\n')
    env.backups.push('https://a/ A\n', 'https://b/ B\n')
    await env.sync.clearBackups()
    expect(env.asked.at(-1)?.origin).toStrictEqual({
      type: 'ClearBackups',
      count: 2
    })
    expect(env.backups).toHaveLength(2) // asking deletes nothing.
    await env.answer(-1, true)
    expect(env.backups).toStrictEqual([])
    expect(env.local.has('handle')).toBe(true)
  }
)

test(
  'sync: Delete for Clear Backups… asks again when a backup was saved ' +
    "since, rather than deleting one it didn't list",
  async () => {
    const env = new Env('https://a/ A\n', 'https://a/ A\n')
    env.backups.push('https://a/ A\n', 'https://b/ B\n')
    await env.sync.clearBackups()
    const first = env.asked.at(-1)!
    env.backups.push('https://c/ C\n')
    await env.sync.answer(confirmScope(first), true)
    expect(env.backups).toHaveLength(3)
    expect(env.asked.at(-1)?.origin).toStrictEqual({
      type: 'ClearBackups',
      count: 3
    })
    await env.answer(-1, true)
    expect(env.backups).toStrictEqual([])
  }
)

test(
  "sync: Clear Backups…' Cancel or X deletes nothing and keeps the file " +
    'linked',
  async () => {
    const env = new Env('https://a/ A\n', 'https://a/ A\n')
    env.backups.push('https://a/ A\n')
    await env.sync.clearBackups()
    await env.answer(-1, false)
    expect(env.backups).toHaveLength(1)
    expect(env.local.has('handle')).toBe(true)
    expect(env.session.has('pendingConfirm')).toBe(false)
    // the X, as the window's listener reports it.
    await env.sync.clearBackups()
    await env.removePrompt()
    expect(env.backups).toHaveLength(1)
    expect(env.local.has('handle')).toBe(true)
    // the X racing a second click: asked again with no window open, a cancel.
    await env.sync.clearBackups()
    env.closePrompt()
    await env.sync.clearBackups()
    expect(env.backups).toHaveLength(1)
    expect(env.local.has('handle')).toBe(true)
    expect(env.session.has('pendingConfirm')).toBe(false)
  }
)

test(
  'sync: lost file access shows no file, badges the problem, and touches ' +
    'nothing, and a regrant syncs again and clears the badge',
  async () => {
    const env = new Env('https://a/ A\n', 'https://b/ B\n')
    env.file.access = false
    await env.sync.readFromFile('Force')
    // the handle stays, so Open File… can ask to allow it again.
    expect(env.local.has('handle')).toBe(true)
    expect(env.status()?.filename).toBeUndefined()
    expect(badgeText(env.status()!)).toBe('1')
    expect(env.urls()).toStrictEqual(['https://a/'])
    expect(env.file.text).toBe('https://b/ B\n')
    expect(env.file.writes).toBe(0)
    env.file.access = true
    await env.sync.readFromFile('Force')
    expect(env.urls()).toStrictEqual(['https://b/'])
    expect(env.status()?.filename).toBe('linear.tabs')
    expect(badgeText(env.status()!)).toBe('')
  }
)

test('sync: Clear Backups… with none saved asks nothing', async () => {
  const env = new Env('https://a/ A\n', 'https://a/ A\n')
  await env.sync.clearBackups()
  expect(env.asked).toStrictEqual([])
})

test(
  'sync: a window opened then closed reads as a window change in each ' +
    "backup's Diff",
  async () => {
    const env = new Env(
      tabs`
        https://a/ A
        https://b/ B

        https://c/ C
        `,
      tabs`
        https://a/ A
        https://b/ B

        https://c/ C
        `
    )
    await env.sync.readFromFile('Force')
    // a new window, as Ctrl+N opens it: one new tab.
    const {winID} = await env.browser.createWin({url: undefined})
    await env.sync.onBrowserEvent()
    await env.sync.flush()
    await env.browser.closeTabs(
      env.browser.wins.find(win => win.id === winID)!.tabs.map(tab => tab.id)
    )
    await env.sync.onBrowserEvent()
    await env.sync.flush()
    // the file before each write, then the file now.
    const texts = [...env.backups, env.file.text]
    expect(texts).toHaveLength(3)
    expect(readBackupChange(texts[0], texts[1]!)).toStrictEqual({
      type: 'Counts',
      opened: {wins: 1, tabs: 1},
      closed: {wins: 0, tabs: 0}
    })
    expect(readBackupChange(texts[1], texts[2]!)).toStrictEqual({
      type: 'Counts',
      opened: {wins: 0, tabs: 0},
      closed: {wins: 1, tabs: 1}
    })
  }
)

test(
  'sync: a Restore always asks, even a small one with asking off, and ' +
    'writes nothing until approved',
  async () => {
    const env = new Env('https://a/ A\n', 'https://a/ A\n')
    await env.sync.readFromFile('Force')
    env.backups.push(tabs`
      https://a/ A
      https://b/ B
      `)
    await env.sync.restore(0)
    expect(env.asked.map(sides)).toStrictEqual([
      {closing: undefined, opening: [1, 0]}
    ])
    expect(listText(env.asked[0]!.lines)).toBe(
      tabs`
          Window - A
            https://a/ A
        +   https://b/ B␄
        `
    )
    expect(env.file.text).toBe('https://a/ A\n')
    expect(env.urls()).toStrictEqual(['https://a/'])
    expect(env.backups).toStrictEqual([
      tabs`
        https://a/ A
        https://b/ B
        `
    ])
    await env.answer(0, true)
    expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
    expect(env.file.text).toBe(tabs`
      https://a/ A
      https://b/ B
      `)
    // approved once: applying it doesn't ask again.
    expect(env.asked.length).toBe(1)
  }
)

test(
  'sync: a Restore asks even when ' + 'the browser would not change',
  async () => {
    const env = new Env('https://a/ A\n', 'https://a/ A\n')
    env.backups.push('https://a/ A\n')
    await env.sync.restore(0)
    expect(env.asked.length).toBe(1)
    expect(env.asked[0]!.lines).toStrictEqual([])
  }
)

test("sync: a Restore of a backup that doesn't parse closes nothing", async () => {
  const text = tabs`
    https://a/ A
    https://b/ B
    `
  const env = new Env(text, text)
  await env.sync.readFromFile('Force')
  env.backups.push('work\n')
  await env.sync.restore(0)
  expect(env.asked[0]!.origin).toMatchObject({type: 'Restore', parses: false})
  expect(env.asked.map(sides)).toStrictEqual([
    {closing: undefined, opening: undefined}
  ])
  await env.answer(0, true)
  expect(env.asked.length).toBe(1)
  expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
  expect(env.browser.closed).toStrictEqual([])
  // the file is the backup now, and what it held is backed up.
  expect(env.file.text).toBe('work\n')
  expect(env.problems()).toStrictEqual(['Parse 1 E1 work'])
  expect(env.backups).toStrictEqual(['work\n', text])
})

test('sync: a Restore opening and closing over 10 tabs asks once, not again as a big edit', async () => {
  const text = toText(12)
  const env = new Env(text, text, 'Confirm')
  await env.sync.readFromFile('Force')
  const urls = Array.from({length: 12}, (_, i) => `https://old${i}/`)
  const backup = urls.map(url => `${url} Old\n`).join('')
  env.backups.push(backup)
  await env.sync.restore(0)
  expect(env.asked.map(sides)).toStrictEqual([
    {closing: [12, 0], opening: [12, 0]}
  ])
  await env.answer(0, true)
  // a later check, as on returning to the browser, doesn't ask either.
  await env.sync.onFocusChanged(env.browser.wins[0]!.id)
  expect(env.asked.map(asked => asked.origin.type)).toStrictEqual(['Restore'])
  expect(env.urls()).toStrictEqual(urls)
  expect(env.file.text).toBe(backup)
})

test('sync: a Restore lists a group it undoes, and Apply leaves its tabs open', async () => {
  const env = new Env(
    tabs`
      work
        https://a/ A
        https://b/ B
      `,
    tabs`
      work
        https://a/ A
        https://b/ B
      `
  )
  env.backups.push(tabs`
    https://a/ A
    https://b/ B
    `)
  await env.sync.restore(0)
  expect(listText(env.asked[0]!.lines)).toBe(
    tabs`
        Window - A
      -   work
      ←   https://a/ A
      ←   https://b/ B␄
      `
  )
  await env.answer(0, true)
  expect(env.asked.length).toBe(1)
  expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
  expect(env.browser.closed).toStrictEqual([])
  expect(env.browser.groups.size).toBe(0)
})

test('sync: a Restore that only reorders tabs counts them', async () => {
  const text = tabs`
    https://a/ A
    https://b/ B
    `
  const env = new Env(text, text)
  env.backups.push(tabs`
    https://b/ B
    https://a/ A
    `)
  await env.sync.restore(0)
  const [asked] = env.asked
  expect(asked!.lines).toStrictEqual([])
  expect(asked!.firstApply).toStrictEqual({
    filename: 'linear.tabs',
    moves: 1
  })
  expect(formatNoChanges(asked!.origin, asked!.firstApply)).toBe(
    'Nothing opens or closes.'
  )
})

test('sync: opening a file that pins a tab lists the pin, and counts nothing else', async () => {
  const env = new Env(
    tabs`
      https://a/ A
      https://b/ B
      `,
    tabs`
      pin
        https://a/ A
      https://b/ B
      `
  )
  await env.sync.switchFile()
  const [asked] = env.asked
  expect(listText(asked!.lines)).toBe(
    tabs`
        Window - A
      +   pin
      →     https://a/ A
          https://b/ B␄
      `
  )
  expect(asked!.firstApply).toStrictEqual({filename: 'linear.tabs', moves: 0})
})

for (const how of ['Cancel', 'X'] as const)
  test(
    `sync: a Restore's ${how} keeps the ` + `file linked and changes nothing`,
    async () => {
      const env = new Env('https://a/ A\n', 'https://a/ A\n')
      await env.sync.readFromFile('Force')
      env.backups.push('https://b/ B\n')
      await env.sync.restore(0)
      if (how === 'Cancel') await env.answer(0, false)
      else await env.removePrompt()
      expect(env.local.has('handle')).toBe(true)
      expect(env.file.writes).toBe(0)
      expect(env.file.text).toBe('https://a/ A\n')
      expect(env.urls()).toStrictEqual(['https://a/'])
      expect(env.backups).toStrictEqual(['https://b/ B\n'])
      // nothing is pending, so later syncs carry on.
      await env.sync.readFromFile('Force')
      expect(env.asked.length).toBe(1)
    }
  )

test(
  'sync: a pending Restore survives a worker restart, and its answer still ' +
    'applies it',
  async () => {
    const env = new Env('https://a/ A\n', 'https://a/ A\n')
    await env.sync.readFromFile('Force')
    env.backups.push('https://b/ B\n')
    await env.sync.restore(0)
    // a new worker over the same stores, as after Chromium stops an idle one.
    const restarted = env.restartWorker()
    await restarted.answer(confirmScope(env.asked[0]!), true)
    expect(env.urls()).toStrictEqual(['https://b/'])
    expect(env.local.has('handle')).toBe(true)
  }
)

test(
  'sync: a stale prompt page answering ' +
    'an earlier question changes nothing',
  async () => {
    const env = new Env('https://a/ A\n', 'https://a/ A\n')
    await env.sync.readFromFile('Force')
    env.backups.push('https://b/ B\n')
    await env.sync.restore(0)
    await env.sync.answer('an-older-key', false)
    expect(env.local.has('handle')).toBe(true)
    await env.answer(0, true)
    expect(env.urls()).toStrictEqual(['https://b/'])
  }
)

test(
  'sync: an answer to a question since changed, eg rebuilt to close another ' +
    'tab, changes nothing',
  async () => {
    const env = new Env('https://a/ A\n', 'https://a/ A\n')
    await env.sync.readFromFile('Force')
    env.backups.push('https://b/ B\n')
    await env.sync.restore(0)
    const asked = env.asked[0]!
    const shown = {...asked, closingTabIDs: [...asked.closingTabIDs, 99]}
    await env.sync.answer(confirmScope(shown), true)
    expect(env.urls()).toStrictEqual(['https://a/'])
    await env.sync.answer(confirmScope(asked), true)
    expect(env.urls()).toStrictEqual(['https://b/'])
  }
)

for (const row of [
  {name: 'tab', where: 'Win'},
  {name: 'tab in a new group', where: 'Group'},
  {name: 'window', where: 'NewWin'}
] as const)
  test(
    `sync: a Restore asks again on Apply about a ${row.name} opened since, ` +
      'and changes nothing until that is answered',
    async () => {
      const env = await newRestoreEnv()
      const {browser} = env
      const winID = browser.wins[0]!.id
      const tabID =
        row.where === 'NewWin'
          ? (await browser.createWin({url: 'https://new/'})).tabID
          : await browser.createTab(winID, 'https://new/')
      if (row.where === 'Group') await browser.group([tabID], undefined, winID)
      const {file, backups} = env
      const before = {
        text: file.text,
        writes: file.writes,
        count: backups.length
      }
      await env.answer(-1, true)
      expect(env.asked.length).toBe(2)
      expect(env.asked[1]!.origin).toMatchObject({type: 'Restore', backupID: 0})
      expect(env.asked[1]!.closingTabIDs).toContain(tabID)
      expect(listText(env.asked[1]!.lines)).toContain('https://new/')
      expect(env.urls()).toContain('https://new/')
      expect({
        text: file.text,
        writes: file.writes,
        count: backups.length
      }).toStrictEqual(before)
      await env.answer(-1, true)
      expect(env.asked.length).toBe(2)
      expect(env.urls()).toStrictEqual(['https://a/', 'https://c/'])
    }
  )

test('sync: a tab retitling itself constantly never makes a Restore ask again', async () => {
  const env = await newRestoreEnv()
  const {tabs} = env.browser.wins[0]!
  const querySnap = env.browser.querySnap.bind(env.browser)
  let count = 0
  // each read of the browser sees new titles, on tabs that stay and close.
  env.browser.querySnap = async () => {
    count++
    for (const tab of tabs) tab.title = `(${count}) ${tab.url}`
    return await querySnap()
  }
  await env.answer(-1, true)
  expect(count).toBeGreaterThan(0)
  expect(env.asked.length).toBe(1)
  expect(env.urls()).toStrictEqual(['https://a/', 'https://c/'])
})

for (const row of [
  {
    name: 'a listed tab going to another page',
    change: async (browser: FakeBrowser): Promise<void> => {
      browser.wins[0]!.tabs[1]!.url = 'https://b/2'
      await Promise.resolve()
    }
  },
  {
    name: 'a listed tab closing',
    change: async (browser: FakeBrowser): Promise<void> =>
      await browser.closeTabs([browser.wins[0]!.tabs[1]!.id])
  },
  {
    name: 'grouping open tabs',
    change: async (browser: FakeBrowser): Promise<void> => {
      const win = browser.wins[0]!
      const tabIDs = win.tabs.map(tab => tab.id)
      await browser.group(tabIDs, undefined, win.id)
    }
  },
  {
    name: 'moving an open tab to its own window',
    change: async (browser: FakeBrowser): Promise<void> => {
      await browser.createWin({tabID: browser.wins[0]!.tabs[0]!.id})
    }
  }
])
  test(`sync: ${row.name} doesn't make a Restore ask again`, async () => {
    const env = await newRestoreEnv()
    const keptID = env.browser.wins[0]!.tabs[0]!.id
    await row.change(env.browser)
    await env.answer(-1, true)
    expect(env.asked.length).toBe(1)
    expect(env.tabs()).toStrictEqual(['https://a/', 'https://c/'])
    expect(env.browser.closed).not.toContain(keptID)
  })

test(
  'sync: tabs a Restore keeps that take turns leaving their pages make it ' +
    'ask again only once each',
  async () => {
    const env = new Env(
      tabs`
        https://a/ A
        https://b/ B
        `,
      ''
    )
    env.backups.push(tabs`
      https://a/ A
      https://b/ B
      `)
    await env.sync.restore(0)
    const [a, b] = env.browser.wins[0]!.tabs
    for (const [aURL, bURL, asks] of [
      ['https://a/2', 'https://b/', 2],
      ['https://a/', 'https://b/2', 3]
    ] as const) {
      a!.url = aURL
      b!.url = bURL
      await env.answer(-1, true)
      expect(env.asked.length).toBe(asks)
    }
    a!.url = 'https://a/2'
    b!.url = 'https://b/'
    await env.answer(-1, true)
    expect(env.asked.length).toBe(3)
    expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
  }
)

for (const row of [
  {name: 'as the backup is written', call: 'writeText'},
  {name: 'as the file is checked again', call: 'readChanged'}
] as const)
  test(
    `sync: a tab opened after Apply on a Restore, ${row.name}, never closes ` +
      'unasked',
    async () => {
      const env = await newRestoreEnv()
      const {file} = env
      let tabID: number | undefined
      const open = async (): Promise<void> => {
        // once.
        file.writeText = writeText
        file.readChanged = readChanged
        tabID = await env.browser.createTab(
          env.browser.wins[0]!.id,
          'https://new/'
        )
      }
      const writeText = file.writeText.bind(file)
      const readChanged = file.readChanged.bind(file)
      if (row.call === 'writeText')
        file.writeText = async (text, over) => {
          await open()
          return await writeText(text, over)
        }
      else
        file.readChanged = async stamp => {
          await open()
          return await readChanged(stamp)
        }
      await env.answer(-1, true)
      // text already answered for isn't checked again, so no tab can open then.
      expect(tabID != null).toBe(row.call === 'writeText')
      expect(env.browser.closed).not.toContain(tabID)
      if (row.call === 'writeText') {
        expect(env.urls()).toContain('https://new/')
        expect(env.asked.length).toBe(2)
        expect(listText(env.asked[1]!.lines)).toContain('-   https://new/')
        await env.answer(-1, true)
        expect(env.urls()).toStrictEqual(['https://a/', 'https://c/'])
      }
    }
  )

for (const row of [
  {name: 'a tab opened since', asks: 2},
  {name: 'only titles changed', asks: 1}
])
  test(
    "startup: Apply on a start's question that shrank under the limit asks " +
      `${row.asks === 1 ? 'once' : 'again'} with ${row.name}`,
    async () => {
      const {env, win} = await newShrunkStartEnv()
      for (const tab of win.tabs) tab.title += ' (1)'
      if (row.asks === 2) await env.browser.createTab(win.id, 'https://new/')
      await env.answer(-1, true)
      expect(env.asked.length).toBe(row.asks)
      if (row.asks === 2) {
        // still waits, though a small edit alone wouldn't ask.
        await env.sync.readFromFile('Force')
        expect(env.urls()).toContain('https://new/')
        await env.answer(-1, true)
      }
      expect(env.urls()).toStrictEqual(['https://t0/'])
    }
  )

for (const row of [
  {name: 'stays up, and lists a tab opened since', opens: true},
  {name: 'applies on its own with no tab opened since', opens: false}
])
  test(
    "startup: a start's question that shrank under the limit, reread on " +
      `returning to Chromium, ${row.name}`,
    async () => {
      const {env, win} = await newShrunkStartEnv()
      const tabID = row.opens
        ? await env.browser.createTab(win.id, 'https://new/')
        : undefined
      // twice, since the second read finds the tab already listed.
      for (let i = 0; i < 2; i++) {
        await env.focus(noWinID, 'Reported')
        await env.focus(win.id, 'Reported')
      }
      if (tabID == null) {
        expect(env.asked.length).toBe(1)
        expect(env.urls()).toStrictEqual(['https://t0/'])
        return
      }
      expect(env.browser.closed).not.toContain(tabID)
      expect(env.asked.at(-1)!.closingTabIDs).toContain(tabID)
      expect(listText(env.asked.at(-1)!.lines)).toContain('-   https://new/')
      await env.answer(-1, true)
      expect(env.urls()).toStrictEqual(['https://t0/'])
      expect(env.session.has('pendingConfirm')).toBe(false)
    }
  )

test(
  "startup: closing the tab opened since lets a start's question that shrank " +
    'under the limit apply on its own again',
  async () => {
    const {env, win} = await newShrunkStartEnv()
    const tabID = await env.browser.createTab(win.id, 'https://new/')
    await env.sync.onFocusChanged(win.id)
    expect(env.session.has('pendingConfirm')).toBe(true)
    await env.browser.closeTabs([tabID])
    await env.sync.onFocusChanged(win.id)
    expect(env.session.has('pendingConfirm')).toBe(false)
    expect(env.urls()).toStrictEqual(['https://t0/'])
  }
)

test("startup: a title change alone never brings a start's waiting question forward", async () => {
  const {env, win} = await newShrunkStartEnv()
  await env.browser.createTab(win.id, 'https://new/')
  await env.focus(noWinID, 'Reported')
  await env.focus(win.id, 'Reported')
  const prompts = env.prompts.length
  const scope = confirmScope(env.asked.at(-1)!)
  for (let i = 0; i < 5; i++) {
    for (const tab of win.tabs) tab.title = `(${i})`
    await env.sync.onBrowserEvent()
    await env.sync.flush()
    await env.poll.tick()
  }
  expect(env.prompts.length).toBe(prompts)
  // moving between Chromium's windows rereads it, but leaves it where it is.
  await env.sync.onFocusChanged(win.id)
  expect(env.prompts.slice(prompts)).toStrictEqual(['Check'])
  // so an answer to it still counts.
  expect(confirmScope(env.asked.at(-1)!)).toBe(scope)
})

test("startup: an answer left from the last session doesn't make a small edit ask", async () => {
  const env = new Env(
    tabs`
      https://a/ A
      https://b/ B
      `,
    'https://a/ A\n',
    'Confirm'
  )
  const {hash} = (await env.file.readText()).stamp
  env.local.set('approval', {hash, closingTabIDs: []})
  await env.startBrowser()
  expect(env.asked).toStrictEqual([])
  expect(env.urls()).toStrictEqual(['https://a/'])
})

test(
  "sync: a second Cancel, as by a double click, doesn't unlink the file " +
    "after a Restore's",
  async () => {
    const env = new Env('https://a/ A\n', 'https://a/ A\n')
    await env.sync.readFromFile('Force')
    env.backups.push('https://b/ B\n')
    await env.sync.restore(0)
    await env.answer(0, false)
    await env.answer(0, false)
    expect(env.local.has('handle')).toBe(true)
    expect(env.urls()).toStrictEqual(['https://a/'])
  }
)

test(
  'sync: with backups disabled, a ' + 'restore keeps no backup but restores',
  async () => {
    const env = new Env('https://a/ A\n', 'https://a/ A\n')
    env.backups.push('https://b/ B\n')
    env.local.set('disableBackups', true)
    await restoreApproved(env, 0)
    // the confirm says the current text won't be saved first.
    expect(env.asked.at(-1)?.origin).toMatchObject({backsUp: false})
    expect(env.file.text).toBe('https://b/ B\n')
    expect(env.backups).toStrictEqual(['https://b/ B\n'])
    expect(env.urls()).toStrictEqual(['https://b/'])
  }
)

test(
  'sync: a write over text the newest backup holds keeps no new backup, ' +
    'and changed text does',
  async () => {
    const env = new Env('https://a/ A\n', 'https://a/ A\n')
    await env.sync.readFromFile('Force')
    env.backups.push('https://a/ A\n')
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://b/')
    await env.sync.onBrowserEvent()
    await env.sync.flush()
    expect(env.backups).toStrictEqual(['https://a/ A\n'])
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://c/')
    await env.sync.onBrowserEvent()
    await env.sync.flush()
    expect(env.backups).toStrictEqual([
      'https://a/ A\n',
      tabs`
        https://a/ A
        https://b/
        `
    ])
  }
)

test(
  'sync: a restore over text the newest ' + 'backup holds keeps no new backup',
  async () => {
    const env = new Env('https://a/ A\n', 'https://a/ A\n')
    env.backups.push('https://b/ B\n', 'https://a/ A\n')
    await restoreApproved(env, 0)
    expect(env.file.text).toBe('https://b/ B\n')
    expect(env.backups).toStrictEqual(['https://b/ B\n', 'https://a/ A\n'])
  }
)

test('sync: a restore over changed text backs it up', async () => {
  const env = new Env('https://a/ A\n', 'https://c/ C\n')
  env.backups.push('https://b/ B\n')
  await restoreApproved(env, 0)
  expect(env.backups).toStrictEqual(['https://b/ B\n', 'https://c/ C\n'])
})

test(
  'sync: a file edit and a browser change merge once you return to the ' +
    'browser',
  async () => {
    const env = new Env('https://a/ A\n', 'https://a/ A\n')
    await env.sync.readFromFile('Force')
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://b/')
    await env.sync.onBrowserEvent()
    env.file.edit('https://c/ C\n', Date.now() + 1_000)
    // eg a title change while still editing: neither written nor read.
    await env.sync.flush()
    expect(env.file.text).toBe('https://c/ C\n')
    expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
    await env.sync.onFocusChanged(env.browser.wins[0]!.id)
    expect(env.urls()).toStrictEqual(['https://c/', 'https://b/'])
    expect(env.file.text).toBe(tabs`
      https://c/ C
      https://b/
      `)
  }
)

test(
  'sync: a big close asks first, and Cancel unsyncs the file: nothing ' +
    'applies, nothing is written',
  async () => {
    const tabs = Array.from({length: 12}, (_, i) => `https://t${i}/ T\n`).join(
      ''
    )
    const env = new Env(tabs, 'https://t0/ T\n', 'Confirm')
    await env.sync.readFromFile('Force')
    expect(env.asked.map(sides)).toStrictEqual([
      {closing: [11, 0], opening: undefined}
    ])
    await env.answer(0, false)
    await expectUnlinked(env, 'https://t0/ T\n', 12)
  }
)
test(
  'sync: a browser change while a big close waits, or after Cancel, ' +
    'never overwrites the edit',
  async () => {
    const tabs = Array.from({length: 12}, (_, i) => `https://t${i}/ T\n`).join(
      ''
    )
    const env = new Env(tabs, tabs, 'Confirm')
    await env.sync.readFromFile('Force')
    env.file.edit('https://t0/ T\n', Date.now() - 1_000)
    await env.sync.readFromFile('Force')
    expect(env.asked.length).toBe(1)
    await env.sync.onBrowserEvent() // eg the prompt window opening.
    await env.sync.flush()
    expect(env.file.text).toBe('https://t0/ T\n')
    await env.answer(0, false)
    await env.sync.onBrowserEvent()
    await env.sync.flush()
    await expectUnlinked(env, 'https://t0/ T\n', 12)
  }
)
test(
  'sync: a blank window closing with a big edit counts as a window in ' +
    'the heading and lines',
  async () => {
    const tabs = Array.from({length: 12}, (_, i) => `https://t${i}/ T\n`).join(
      ''
    )
    const env = new Env(
      `${tabs}\nchrome://newtab/ New Tab\n`,
      'https://t0/ T\n',
      'Confirm'
    )
    await env.sync.readFromFile('Force')
    const asked = env.asked[0]!
    expect(formatConfirm(asked).question).toStrictEqual([
      'Close 1 window and 12 tabs?'
    ])
    expect(listText(asked.lines)).toInclude('- Window - New Tab')
  }
)

test('sync: a blank window closing alone still asks nothing', async () => {
  const env = new Env(
    tabs`
      https://a/ A

      chrome://newtab/ New Tab
      `,
    'https://a/ A\n',
    'Confirm'
  )
  await env.sync.readFromFile('Force')
  expect(env.asked).toStrictEqual([])
  expect(env.urls()).toStrictEqual(['https://a/'])
})

test('sync: a big open asks first, and Cancel unsyncs the file', async () => {
  const tabs = Array.from({length: 12}, (_, i) => `https://t${i}/ T\n`).join('')
  const env = new Env('https://t0/ T\n', tabs, 'Confirm')
  await env.sync.readFromFile('Force')
  expect(env.asked.map(sides)).toStrictEqual([
    {closing: undefined, opening: [11, 0]}
  ])
  await env.answer(0, false)
  await expectUnlinked(env, tabs, 1)
})
test('sync: an edit opening a window asks, even with few tabs', async () => {
  const env = new Env(
    'https://a/ A\n',
    tabs`
      https://a/ A

      https://b/ B
      `,
    'Confirm'
  )
  await env.sync.readFromFile('Force')
  expect(env.asked.map(sides)).toStrictEqual([
    {closing: undefined, opening: [1, 1]}
  ])
  expect(env.urls()).toStrictEqual(['https://a/'])
})

// replacing every tab reuses their window, so no window closes.
test(
  'sync: an edit that closes and ' + 'opens many asks once, listing both',
  async () => {
    const before = Array.from(
      {length: 12},
      (_, i) => `https://a${i}/ A\n`
    ).join('')
    const after = Array.from({length: 12}, (_, i) => `https://b${i}/ B\n`).join(
      ''
    )
    const env = new Env(before, after, 'Confirm')
    await env.sync.readFromFile('Force')
    expect(env.asked.map(sides)).toStrictEqual([
      {closing: [12, 0], opening: [12, 0]}
    ])
  }
)

for (const [label, before, after] of [
  ['opens', 1, 12],
  ['closes', 12, 1]
] as const)
  test(
    `sync: big ${label} ask when the don't-ask setting is absent or ` +
      `false, and only true skips asking`,
    async () => {
      const text = (count: number): string =>
        Array.from({length: count}, (_, i) => `https://t${i}/ T\n`).join('')
      const asks = async (val: boolean | undefined): Promise<boolean> => {
        const env = new Env(text(before), text(after), 'Confirm')
        if (val === undefined) env.local.delete('dontAskBigApplies')
        else env.local.set('dontAskBigApplies', val)
        await env.sync.readFromFile('Force')
        if (env.asked.length === 0) expect(env.urls().length).toBe(after)
        return env.asked.length > 0
      }
      expect([
        await asks(undefined),
        await asks(false),
        await asks(true)
      ]).toStrictEqual([true, true, false])
    }
  )

test(
  'sync: a closing one-tab window ' + 'asks for its window, and lists it',
  async () => {
    const env = new Env(
      tabs`
        https://a/ A

        https://b/ B
        `,
      'https://a/ A\n',
      'Confirm'
    )
    await env.sync.readFromFile('Force')
    expect(
      env.asked.map(confirmation => [
        side(confirmation.closing),
        listText(confirmation.lines)
      ])
    ).toStrictEqual([
      [
        {tabs: 1, wins: 1},
        tabs`
          - Window - B
          -   https://b/ B␄
          `
      ]
    ])
  }
)

test(
  'sync: a window whose only tab is replaced is reused: one tab closes, ' +
    'one opens, and the window stays',
  async () => {
    const env = new Env('https://p/ Photograph\n', 'https://a/ Against\n')
    const [win] = env.browser.wins
    await env.sync.switchFile()
    expect(
      env.asked.map(confirmation => [
        side(confirmation.closing),
        side(confirmation.opening),
        listText(confirmation.lines)
      ])
    ).toStrictEqual([
      [
        {tabs: 1, wins: 0},
        {tabs: 1, wins: 0},
        tabs`
            Window - Photograph
          -   https://p/ Photograph
          +   https://a/ Against␄
          `
      ]
    ])
    await env.answer(0, true)
    // the real ops match the diff: the same window, with the new tab.
    expect(env.browser.wins.map(other => other.id)).toStrictEqual([win!.id])
    expect(env.urls()).toStrictEqual(['https://a/'])
  }
)

test(
  "sync: a window that keeps a tab doesn't close, so closing its other tab " +
    'applies',
  async () => {
    const env = new Env(
      tabs`
        https://a/ A

        https://b/ B
        https://c/ C
        `,
      tabs`
        https://a/ A

        https://b/ B
        `,
      'Confirm'
    )
    await env.sync.readFromFile('Force')
    expect(env.asked).toStrictEqual([])
    expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
  }
)

test('sync: an opening window is listed by its file position', async () => {
  const env = new Env(
    'https://a/ A\n',
    tabs`
      https://a/ A

      https://b/ B
      https://c/ C
      `,
    'Confirm'
  )
  await env.sync.readFromFile('Force')
  expect(
    env.asked.map(confirmation => [
      side(confirmation.opening),
      listText(confirmation.lines)
    ])
  ).toStrictEqual([
    [
      {tabs: 2, wins: 1},
      tabs`
        + Window - B
        +   https://b/ B
        +   https://c/ C␄
        `
    ]
  ])
})

test('sync: 10 opened tabs apply without asking', async () => {
  const tabs = Array.from({length: 11}, (_, i) => `https://t${i}/ T\n`).join('')
  const env = new Env('https://t0/ T\n', tabs, 'Confirm')
  await env.sync.readFromFile('Force')
  expect(env.asked).toStrictEqual([])
  expect(env.urls().length).toBe(11)
})

test(
  'sync: loading a file asks before its first change, even a small one ' +
    'with asking off',
  async () => {
    const env = new Env(
      tabs`
        https://a/ A
        https://b/ B
        `,
      tabs`
        https://b/ B
        https://a/ A
        https://c/ C
        `
    )
    await env.sync.switchFile()
    expect(
      env.asked.map(confirmation => ({
        question: confirmation.firstApply?.filename,
        lines: listText(confirmation.lines),
        closing: confirmation.closing,
        moves: confirmation.firstApply?.moves
      }))
    ).toStrictEqual([
      // swapping a and b moves one past the other.
      {
        question: 'linear.tabs',
        lines: tabs`
            Window - A
              https://b/ B
              https://a/ A
          +   https://c/ C␄
          `,
        closing: undefined,
        moves: 1
      }
    ])
    // held: neither side changes until it's answered.
    expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
    expect(env.file.text).toBe(tabs`
      https://b/ B
      https://a/ A
      https://c/ C
      `)
    await env.answer(0, true)
    expect(env.urls()).toStrictEqual(['https://b/', 'https://a/', 'https://c/'])
    // after the first apply, a small edit applies without asking.
    env.file.edit('https://b/ B\n', Date.now() + 1_000)
    await env.sync.readFromFile('Force')
    expect(env.asked.length).toBe(1)
    expect(env.urls()).toStrictEqual(['https://b/'])
  }
)

test(
  'sync: Cancel on a first apply unsyncs the file, and picking it again ' +
    'asks again',
  async () => {
    const env = new Env('https://a/ A\n', 'https://b/ B\n')
    await env.sync.switchFile()
    await env.answer(0, false)
    await expectUnlinked(env, 'https://b/ B\n', 1)
    env.local.set('handle', 'picked')
    await env.sync.switchFile()
    expect(
      env.asked.map(confirmation => confirmation.firstApply?.filename)
    ).toStrictEqual(['linear.tabs', 'linear.tabs'])
  }
)
test('sync: loading a file that matches the browser asks nothing', async () => {
  const env = new Env('https://a/ A\n', 'https://a/ A\n')
  await env.sync.switchFile()
  expect(env.asked).toStrictEqual([])
  env.file.edit(
    tabs`
      https://a/ A
      https://b/ B
      `,
    Date.now() + 1_000
  )
  await env.sync.readFromFile('Force')
  expect(env.asked).toStrictEqual([])
  expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
})

test(
  'sync: closing the prompt window unanswered, as by its X, unsyncs the ' +
    'file, so nothing re-asks',
  async () => {
    const tabs = Array.from({length: 12}, (_, i) => `https://t${i}/ T\n`).join(
      ''
    )
    const env = new Env(tabs, 'https://t0/ T\n', 'Confirm')
    await env.sync.readFromFile('Force')
    expect(env.asked.length).toBe(1)
    await env.removePrompt()
    await env.sync.onFocusChanged(-1)
    await env.sync.onFocusChanged(1)
    env.file.edit('https://t1/ T\n', Date.now() + 1_000)
    await env.sync.readFromFile('IfChanged')
    await expectUnlinked(env, 'https://t1/ T\n', 12)
    // a second close, with nothing pending, changes nothing.
    await env.removePrompt()
    expect(env.asked.length).toBe(1)
  }
)

test.each(['Focus', 'Poll'] as const)(
  'sync: an edit read on %s while the prompt window closes by its X asks ' +
    'nothing, so the prompt never reopens before the unlink',
  async read => {
    const tabs = Array.from({length: 12}, (_, i) => `https://t${i}/ T\n`).join(
      ''
    )
    const env = new Env(tabs, 'https://t0/ T\n', 'Confirm')
    await env.sync.readFromFile('Force')
    expect(env.asked.length).toBe(1)
    env.closePrompt()
    env.file.edit('https://t1/ T\n', Date.now() + 1_000)
    // the X lands mid-read, so its cancel waits for the read to finish.
    let closing: Promise<unknown> | undefined
    const readText = env.file.readText.bind(env.file)
    env.file.readText = async () => {
      closing ??= env.removePrompt()
      return await readText()
    }
    if (read === 'Focus') await env.sync.onFocusChanged(1)
    else await env.sync.checkFile(env.file)
    await closing
    expect(env.asked.length).toBe(1)
    await expectUnlinked(env, 'https://t1/ T\n', 12)
  }
)

test(
  'sync: an edit read while another window closes asks at once, and keeps ' +
    'the file',
  async () => {
    const tabs = Array.from({length: 12}, (_, i) => `https://t${i}/ T\n`).join(
      ''
    )
    const env = new Env(tabs, tabs, 'Confirm')
    await env.sync.readFromFile('Force')
    env.file.edit('https://t0/ T\n', Date.now() + 1_000)
    // eg a DevTools window, closing while the read would ask.
    let closing: Promise<boolean> | undefined
    const readText = env.file.readText.bind(env.file)
    env.file.readText = async () => {
      closing ??= env.sync.onWinRemoved(7)
      return await readText()
    }
    await env.sync.checkFile(env.file)
    expect(await closing).toBe(false)
    expect(env.asked.length).toBe(1)
    expect(env.local.has('handle')).toBe(true)
  }
)

test(
  'sync: a read racing the prompt window closing by its X is the cancel, ' +
    'not a second ask',
  async () => {
    const tabs = Array.from({length: 12}, (_, i) => `https://t${i}/ T\n`).join(
      ''
    )
    const env = new Env(tabs, 'https://t0/ T\n', 'Confirm')
    await env.sync.readFromFile('Force')
    // still open: a second read focuses the same question.
    await env.sync.readFromFile('IfChanged')
    expect(env.local.has('handle')).toBe(true)
    // closed by its X, before onRemoved: a refocus read reaches it first.
    env.closePrompt()
    await env.sync.onFocusChanged(-1)
    await env.sync.onFocusChanged(1)
    expect(env.local.has('handle')).toBe(false)
    expect(env.urls().length).toBe(12)
    expect(env.file.text).toBe('https://t0/ T\n')
    // the window's listener, arriving late, finds nothing pending.
    await env.removePrompt()
    expect(env.local.has('handle')).toBe(false)
  }
)

test(
  "confirm: an edit read racing a Restore prompt's X is the Restore's " +
    'cancel, which keeps the file, and the edit asks in a new window',
  async () => {
    const tabs = Array.from({length: 12}, (_, i) => `https://t${i}/ T\n`).join(
      ''
    )
    const env = new Env(tabs, tabs, 'Confirm')
    await env.sync.readFromFile('Force')
    env.backups.push('https://b/ B\n')
    await env.sync.restore(0)
    env.closePrompt()
    env.file.edit('https://t0/ T\n', Date.now() + 1_000)
    await env.sync.onFocusChanged(env.browser.wins[0]!.id)
    expect(env.prompts).toStrictEqual(['Open', 'Open'])
    expect(env.asked.at(-1)?.origin.type).toBe('Edit')
    expect(env.local.has('handle')).toBe(true)
  }
)

test(
  "confirm: the prompt window's X cancels for a worker that never saw it " +
    'open, by its stored ID',
  async () => {
    const tabs = Array.from({length: 12}, (_, i) => `https://t${i}/ T\n`).join(
      ''
    )
    const env = new Env(tabs, 'https://t0/ T\n', 'Confirm')
    await env.sync.readFromFile('Force')
    // a new worker over the same stores, as after Chromium stops an idle one.
    expect(await env.removePrompt(env.restartWorker())).toBe(true)
    await expectUnlinked(env, 'https://t0/ T\n', 12)
  }
)

test(
  'confirm: a question whose window failed to open opens one on the next ' +
    'read, rather than taking it for the X',
  async () => {
    const tabs = Array.from({length: 12}, (_, i) => `https://t${i}/ T\n`).join(
      ''
    )
    const env = new Env(tabs, tabs, 'Confirm')
    await env.sync.readFromFile('Force')
    // eg windows.create() failing, or the worker stopping before it.
    env.failedOpens = 1
    env.file.edit('https://t0/ T\n', Date.now() + 1_000)
    await env.sync.readFromFile('IfChanged')
    expect(env.prompts).toStrictEqual([])
    // the next refocus reads the same version again.
    await env.sync.onFocusChanged(noWinID)
    await env.sync.onFocusChanged(env.browser.wins[0]!.id)
    expect(env.prompts).toStrictEqual(['Open'])
    expect(
      env.asked.map(confirmation => side(confirmation.closing))
    ).toStrictEqual([{tabs: 11, wins: 0}])
    expect(env.local.has('handle')).toBe(true)
  }
)

test(
  'confirm: a read while the prompt window opens shows the question there, ' +
    'not in a second window',
  async () => {
    const tabs = Array.from({length: 12}, (_, i) => `https://t${i}/ T\n`).join(
      ''
    )
    const env = new Env(tabs, tabs, 'Confirm')
    await env.sync.readFromFile('Force')
    env.file.edit('https://t0/ T\n', Date.now() + 1_000)
    await Promise.all([
      env.sync.readFromFile('IfChanged'),
      // eg a refocus as the window opens.
      env.sync.onFocusChanged(env.browser.wins[0]!.id)
    ])
    expect(env.prompts).toStrictEqual(['Open', 'Focus'])
  }
)

test(
  'sync: a reload after a cancelled first apply asks nothing, since the ' +
    'file is unlinked',
  async () => {
    const env = new Env('https://a/ A\n', 'https://b/ B\n')
    await env.sync.switchFile()
    await env.answer(0, false)
    await env.reload()
    await expectUnlinked(env, 'https://b/ B\n', 1)
  }
)
test(
  'sync: a reload after a cancelled big close asks nothing, since the ' +
    'file is unlinked',
  async () => {
    const tabs = Array.from({length: 12}, (_, i) => `https://t${i}/ T\n`).join(
      ''
    )
    const env = new Env(tabs, 'https://t0/ T\n', 'Confirm')
    await env.sync.readFromFile('Force')
    await env.removePrompt()
    await env.reload()
    await expectUnlinked(env, 'https://t0/ T\n', 12)
  }
)
test('sync: a reload with no file change asks nothing', async () => {
  const env = new Env('https://a/ A\n', 'https://a/ A\n')
  await env.sync.readFromFile('Force')
  await env.reload()
  expect(env.asked).toStrictEqual([])
})

test(
  'sync: a reload or startup never asks ' +
    'to apply a file nobody just picked',
  async () => {
    const env = new Env('https://a/ A\n', 'https://a/ A\n')
    await env.sync.readFromFile('Force')
    env.file.edit('https://b/ B\n', Date.now() + 1_000)
    await env.reload()
    expect(env.asked).toStrictEqual([])
    expect(env.urls()).toStrictEqual(['https://b/'])
  }
)

test('sync: comments survive a browser write', async () => {
  const env = new Env(
    'https://a/ A\n',
    tabs`
      https://a/ A
        note
      `
  )
  await env.sync.readFromFile('Force')
  await env.browser.createTab(env.browser.wins[0]!.id, 'https://b/')
  await env.sync.onBrowserEvent()
  await env.sync.flush()
  expect(env.file.text).toBe(tabs`
    https://a/ A
      note
    https://b/
    `)
})

test(
  'manual sync: focus, browser changes, and the write timer neither read nor ' +
    'write',
  async () => {
    const env = await newManualSyncEnv('https://a/ A\n')
    const writes = env.file.writes
    env.file.edit(
      tabs`
        https://a/ A
        https://b/ B
        `,
      Date.now() + 1_000
    )
    await env.sync.onFocusChanged(noWinID)
    await env.sync.onFocusChanged(env.browser.wins[0]!.id)
    expect(env.urls()).toStrictEqual(['https://a/'])
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://c/')
    await env.sync.onBrowserEvent()
    await env.sync.flush()
    await env.sync.onFocusChanged(noWinID)
    expect(env.file.text).toBe(tabs`
      https://a/ A
      https://b/ B
      `)
    expect(env.file.writes).toBe(writes)
    expect(env.asked).toStrictEqual([])
  }
)

test(
  'manual sync: a browser start, a reload, a regrant, and a restarted worker ' +
    'sync nothing',
  async () => {
    const env = await newManualSyncEnv('https://a/ A\n')
    const writes = env.file.writes
    env.file.edit('https://b/ B\n', Date.now() + 1_000)
    await env.startBrowser()
    await env.reload()
    await env.sync.regranted()
    await env.restartWorker().resume()
    expect(env.urls()).toStrictEqual(['https://a/'])
    expect(env.file.text).toBe('https://b/ B\n')
    expect(env.file.writes).toBe(writes)
    expect(env.asked).toStrictEqual([])
  }
)

test(
  'manual sync: Open File… allowing access again after a restart clears the ' +
    'lost access error and syncs nothing',
  async () => {
    const env = await newManualSyncEnv('https://a/ A\n')
    const lastSyncAt = env.status()?.lastSyncAt
    env.file.edit('https://b/ B\n', Date.now() + 1_000)
    const {writes} = env.file
    env.file.access = false
    await env.startBrowser()
    expect(badgeText(env.status()!)).toBe('1')
    // refused again: the error still applies.
    await env.sync.regranted()
    expect(env.problems()).toStrictEqual([lostAccess])
    env.file.access = true
    await env.sync.regranted()
    expect(env.status()).toStrictEqual({
      filename: 'linear.tabs',
      lastSyncAt,
      problems: []
    })
    expect(env.urls()).toStrictEqual(['https://a/'])
    expect(env.file.text).toBe('https://b/ B\n')
    expect(env.file.writes).toBe(writes)
    expect(env.asked).toStrictEqual([])
  }
)

test("manual sync: a new worker clears the lost access error if the last stopped before Open File…'s message", async () => {
  const env = await newManualSyncEnv('https://a/ A\n')
  env.file.access = false
  await env.startBrowser()
  expect(env.problems()).toStrictEqual([lostAccess])
  env.file.access = true
  await env.restartWorker().resume()
  expect(env.problems()).toStrictEqual([])
})

test('manual sync: turned on while a save is read leaves the browser as it is', async () => {
  const env = new Env('https://a/ A\n', 'https://a/ A\n')
  await env.sync.readFromFile('Force')
  const saved = tabs`
    https://a/ A
    https://b/ B
    `
  env.file.edit(saved, Date.now() + 1_000)
  const readText = env.file.readText.bind(env.file)
  env.file.readText = async () => {
    env.file.readText = readText
    env.local.set('manualSyncOnly', true)
    return await readText()
  }
  await env.sync.readFromFile('IfChanged')
  expect(env.urls()).toStrictEqual(['https://a/'])
  expect(env.file.text).toBe(saved)
})

test(
  "manual sync: Open File… allowing access again keeps a pause's errors, and " +
    'clears only the lost access error',
  async () => {
    const env = await newManualSyncEnv('https://a/ A\n')
    env.file.edit('work\n', Date.now() + 1_000)
    await env.sync.read()
    env.file.access = false
    // twice, which lists the error once.
    await env.sync.read()
    await env.sync.read()
    expect(env.problems()).toStrictEqual([lostAccess, 'Parse 1 E1 work'])
    env.file.access = true
    await env.sync.regranted()
    expect(env.problems()).toStrictEqual(['Parse 1 E1 work'])
    expect(env.local.get('paused')).toBe(true)
  }
)

test(
  'manual sync: Open File… allowing access again to a file since moved reports ' +
    'that instead',
  async () => {
    const env = await newManualSyncEnv('https://a/ A\n')
    env.file.access = false
    await env.startBrowser()
    env.file.access = true
    env.file.gone = true
    await env.sync.regranted()
    expect(env.problems()).toStrictEqual([
      'Failure A requested file could not be found.'
    ])
  }
)

test(
  'manual sync: turning on the setting for file: tabs, which can drop the ' +
    "file's access too, ends the pause but keeps the lost access error",
  async () => {
    const env = await refuseFileURLs()
    env.local.set('manualSyncOnly', true)
    env.file.edit('file:///x\n', Date.now() + 1_000)
    await env.sync.read()
    env.file.access = false
    await env.sync.read()
    env.browser.allowsFileURLs = true
    await env.restartWorker().resume()
    expect(env.problems()).toStrictEqual([lostAccess])
    expect(env.local.get('paused')).toBeUndefined()
    env.file.access = true
    await env.sync.regranted()
    expect(env.problems()).toStrictEqual([])
    expect(env.urls()).toStrictEqual(['https://a/'])
  }
)

for (const row of [
  {name: 'lost access, as after a one-time grant', file: {access: false}},
  {name: 'a file gone, eg on a drive unplugged', file: {gone: true}}
])
  test(`manual sync: a new worker says nothing of ${row.name}, since it needs no file yet`, async () => {
    const env = await newManualSyncEnv('https://a/ A\n')
    Object.assign(env.file, row.file)
    await env.restartWorker().resume()
    expect(env.problems()).toStrictEqual([])
  })

test('manual sync: a save as Read applies is asked about next', async () => {
  const env = await newManualSyncEnv('https://a/ A\n')
  // retitled, so there's something to write back.
  env.browser.wins[0]!.tabs[0]!.title = 'A2'
  const edited = tabs`
    https://a/ A
    https://b/ B
    `
  env.file.edit(edited, Date.now() + 1_000)
  await env.sync.read()
  saveDuringBackup(env, `${edited}https://c/ C\n`)
  await env.answer(-1, true)
  expect(env.asked.map(({origin}) => origin.type)).toStrictEqual([
    'Read',
    'Read'
  ])
  expect(listText(env.asked[1]!.lines)).toContain('+   https://c/ C')
  await env.answer(-1, true)
  expect(env.urls()).toStrictEqual(['https://a/', 'https://b/', 'https://c/'])
  expect(env.file.text).toBe(tabs`
    https://a/ A2
    https://b/ B
    https://c/ C
    `)
})

test('manual sync: Read applied just after a window closed still writes new titles, and says when it synced', async () => {
  const env = await newManualSyncEnv('https://a/ A\n')
  env.browser.wins[0]!.tabs[0]!.title = 'A2'
  env.file.edit(
    tabs`
      https://a/ A
      https://b/ B
      `,
    Date.now() + 1_000
  )
  await env.sync.read()
  const {lastSyncAt} = env.status()!
  await Bun.sleep(2) // or both syncs may share a millisecond.
  env.sync.onWinClosing()
  await env.answer(-1, true)
  expect(env.file.text).toBe(tabs`
    https://a/ A2
    https://b/ B
    `)
  expect(env.status()!.lastSyncAt).toBeGreaterThan(lastSyncAt!)
})

test(
  'manual sync: Read always asks, even with no changes; Cancel changes ' +
    'nothing; Apply makes the browser match',
  async () => {
    const env = await newManualSyncEnv('https://a/ A\n')
    await env.sync.read()
    expect(
      env.asked.map(confirmation => confirmation.origin.type)
    ).toStrictEqual(['Read'])
    expect(env.asked[0]!.lines).toStrictEqual([])
    await env.answer(0, true)
    env.file.edit(
      tabs`
        https://a/ A
        https://b/ B
        `,
      Date.now() + 1_000
    )
    await env.sync.read()
    expect(listText(env.asked[1]!.lines)).toBe(
      tabs`
          Window - A
            https://a/ A
        +   https://b/ B␄
        `
    )
    await env.answer(1, false)
    expect(env.urls()).toStrictEqual(['https://a/'])
    expect(env.local.get('handle')).toBe('picked')
    await env.sync.read()
    await env.answer(2, true)
    expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
    // an answer counts once: reading the same file again asks again.
    await env.sync.read()
    expect(env.asked.length).toBe(4)
  }
)

test(
  'manual sync: a Read answered after another ' +
    'save asks again about the save',
  async () => {
    const env = await newManualSyncEnv('https://a/ A\n')
    env.file.edit(
      tabs`
        https://a/ A
        https://b/ B
        `,
      Date.now() + 1_000
    )
    await env.sync.read()
    env.file.edit(
      tabs`
        https://a/ A
        https://c/ C
        `,
      Date.now() + 2_000
    )
    await env.answer(0, true)
    expect(env.asked.length).toBe(2)
    expect(listText(env.asked[1]!.lines)).toInclude('+   https://c/ C')
    expect(env.urls()).toStrictEqual(['https://a/'])
  }
)

for (const report of Object.keys(focusReports) as FocusReport[])
  test(
    "manual sync: a save while Read's question waits updates its list on the " +
      `return, with no focus, second window, or answer, ${focusReports[report]}`,
    async () => {
      const env = await newReadEnv()
      const editor = newEditor(env, report)
      await editor.focus()
      const {reads, writes} = env.file
      editor.save(tabs`
        https://a/ A
        https://c/ C
        `)
      await env.poll.tick()
      expect(env.file.reads).toBe(reads)
      await editor.returnToChromium()
      expect(env.prompts).toStrictEqual(['Open', 'Update'])
      expect(listText(env.asked[1]!.lines)).toBe(
        tabs`
            Window - A
              https://a/ A
          +   https://c/ C␄
          `
      )
      expect(env.urls()).toStrictEqual(['https://a/'])
      expect(env.file.writes).toBe(writes)
      // Apply pressed on the old list, before the page showed the new one.
      await env.answer(0, true)
      expect(env.urls()).toStrictEqual(['https://a/'])
      expect(env.asked.length).toBe(2)
      await env.answer(1, true)
      expect(env.urls()).toStrictEqual(['https://a/', 'https://c/'])
      expect(env.asked.length).toBe(2)
    }
  )

test("manual sync: a save just after the return, eg an editor saving as it loses focus, updates Read's question, read once", async () => {
  const env = await newReadEnv()
  const editor = newEditor(env, 'Reported')
  await editor.focus()
  await editor.returnToChromium()
  const {reads} = env.file
  editor.save('https://c/ C\n')
  for (let i = 0; i < 3; i++) await env.poll.tick()
  expect(env.file.reads).toBe(reads + 1)
  expect(env.prompts).toStrictEqual(['Open', 'Update'])
})

test(
  "manual sync: a save that doesn't parse leaves Read's question and list as " +
    'they were, read once, until one parses',
  async () => {
    const env = await newReadEnv()
    const editor = newEditor(env, 'Reported')
    const pending = env.session.get('pendingConfirm')
    const {reads} = env.file
    editor.save('work\n')
    for (let i = 0; i < 3; i++) await env.poll.tick()
    // once, not each poll, or Apply would wait behind each read.
    expect(env.file.reads).toBe(reads + 1)
    expect(env.session.get('pendingConfirm')).toStrictEqual(pending)
    expect(env.prompts).toStrictEqual(['Open'])
    expect(env.problems()).toStrictEqual([])
    editor.save(tabs`
      work
        https://c/ C
      `)
    await env.poll.tick()
    expect(listText(env.asked[1]!.lines)).toInclude('+     https://c/ C')
  }
)

test("manual sync: Apply on a save that doesn't parse reports the error and changes nothing", async () => {
  const env = await newReadEnv()
  newEditor(env, 'Reported').save('work\n')
  await env.poll.tick()
  await env.answer(0, true)
  expect(env.problems()).toStrictEqual(['Parse 1 E1 work'])
  expect(env.urls()).toStrictEqual(['https://a/'])
  expect(env.session.has('pendingConfirm')).toBe(false)
})

for (const row of [
  {
    name: 'no question',
    setup: async (env: Env) => await env.answer(0, false)
  },
  {
    name: "Write's question",
    setup: async (env: Env) => {
      await env.answer(0, false)
      await env.sync.write()
    }
  },
  {
    name: "Read's question whose window closed",
    setup: async (env: Env) => void (await env.removePrompt())
  }
])
  test(`manual sync: with ${row.name} waiting, a return reads no save, and polling stops`, async () => {
    const env = await newReadEnv()
    await row.setup(env)
    const {reads} = env.file
    const asks = env.asked.length
    newEditor(env, 'Reported').save('https://c/ C\n')
    await env.sync.onFocusChanged(env.browser.wins[0]!.id)
    expect(await env.sync.autoSyncFile()).toBeUndefined()
    expect(env.file.reads).toBe(reads)
    expect(env.asked.length).toBe(asks)
    expect(env.urls()).toStrictEqual(['https://a/'])
  })

test(
  "manual sync: a save updates the list of turning it off's question, and " +
    'one that leaves nothing to change still waits for Apply',
  async () => {
    const env = await newManualSyncEnv('https://a/ A\n')
    const editor = newEditor(env, 'Reported')
    editor.save(tabs`
      https://a/ A
      https://b/ B
      `)
    await env.sync.endManualSync()
    editor.save(tabs`
      https://a/ A
      https://c/ C
      `)
    await env.poll.tick()
    expect(listText(env.asked[1]!.lines)).toInclude('+   https://c/ C')
    editor.save('https://a/ A\n')
    await env.poll.tick()
    expect(env.prompts).toStrictEqual(['Open', 'Update', 'Update'])
    expect(env.asked[2]!.origin.type).toBe('EndManualSync')
    expect(env.asked[2]!.lines).toStrictEqual([])
    expect(env.local.get('manualSyncOnly')).toBe(true)
    await env.answer(2, true)
    expect(env.local.get('manualSyncOnly')).toBe(false)
    expect(env.urls()).toStrictEqual(['https://a/'])
    expect(env.asked.length).toBe(3)
  }
)

test("manual sync: a save found as the X closes Read's question opens no other window", async () => {
  const env = await newReadEnv()
  env.closePrompt()
  newEditor(env, 'Reported').save('https://c/ C\n')
  await env.poll.tick()
  expect(env.prompts).toStrictEqual(['Open'])
  expect(env.session.has('pendingConfirm')).toBe(false)
  expect(env.local.has('handle')).toBe(true)
})

test(
  'manual sync: Write asks with the file lines it drops and adds, then backs ' +
    'up the file and writes',
  async () => {
    const env = await newManualSyncEnv('https://a/ A\n')
    env.file.edit(
      tabs`
        https://a/ A
        https://b/ B
        `,
      Date.now() + 1_000
    )
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://c/')
    await env.sync.write()
    expect(env.asked.map(confirmation => confirmation.origin)).toStrictEqual([
      {type: 'Write', filename: 'linear.tabs', backsUp: true}
    ])
    expect(listText(env.asked[0]!.lines)).toBe(
      tabs`
          https://a/ A
        - https://b/ B
        + https://c/␄
        `
    )
    expect(env.file.text).toBe(tabs`
      https://a/ A
      https://b/ B
      `)
    await env.answer(0, true)
    expect(env.file.text).toBe(tabs`
      https://a/ A
      https://c/
      `)
    expect(env.backups.at(-1)).toBe(tabs`
      https://a/ A
      https://b/ B
      `)
    expect(env.urls()).toStrictEqual(['https://a/', 'https://c/'])
  }
)

test(
  'manual sync: Write asks even with no changes, Cancel writes nothing, and an ' +
    'answer to an older browser asks again',
  async () => {
    const env = await newManualSyncEnv('https://a/ A\n')
    const writes = env.file.writes
    await env.sync.write()
    expect(env.asked[0]!.lines).toStrictEqual([])
    await env.answer(0, false)
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://c/')
    await env.sync.write()
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://d/')
    await env.answer(1, true)
    expect(env.asked.length).toBe(3)
    expect(listText(env.asked[2]!.lines)).toInclude('+ https://d/')
    expect(env.file.text).toBe('https://a/ A\n')
    expect(env.file.writes).toBe(writes)
  }
)

test(
  'manual sync: a Write approved after a title changed writes the new title, ' +
    'without asking again',
  async () => {
    const env = await newManualSyncEnv(tabs`
      https://a/ A
        note
      `)
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://b/')
    await env.sync.write()
    env.browser.wins[0]!.tabs[0]!.title = 'A (1)'
    env.browser.wins[0]!.tabs[1]!.title = 'B'
    await env.answer(-1, true)
    expect(env.asked.length).toBe(1)
    expect(env.file.text).toBe(tabs`
      https://a/ A (1)
        note
      https://b/ B
      `)
  }
)

test(
  'manual sync: a page with a new title before every Apply never blocks a ' +
    'Write, even one that a new tab made ask again',
  async () => {
    const env = await newManualSyncEnv('https://a/ A\n')
    const win = env.browser.wins[0]!
    const querySnap = env.browser.querySnap.bind(env.browser)
    let count = 0
    env.browser.querySnap = async () => {
      win.tabs[0]!.title = `A (${++count})`
      return await querySnap()
    }
    await env.sync.write()
    await env.browser.createTab(win.id, 'https://b/')
    await env.answer(-1, true)
    expect(env.asked.length).toBe(2)
    await env.answer(-1, true)
    expect(env.asked.length).toBe(2)
    expect(env.file.text).toMatch(/^https:\/\/a\/ A \(\d+\)\nhttps:\/\/b\/\n$/)
  }
)

for (const row of [
  {
    name: 'URL',
    change: async ({browser}: Env): Promise<void> => {
      browser.wins[0]!.tabs[0]!.url = 'https://a/2'
      await Promise.resolve()
    }
  },
  {
    name: 'order',
    change: async ({browser}: Env): Promise<void> => {
      const win = browser.wins[0]!
      await browser.moveTab(win.tabs[0]!.id, win.id, 1)
    }
  },
  {
    name: 'group',
    change: async ({browser}: Env): Promise<void> => {
      const win = browser.wins[0]!
      await browser.group([win.tabs[0]!.id], undefined, win.id)
    }
  },
  {
    name: 'pin',
    change: async ({browser}: Env): Promise<void> =>
      await browser.setPinned(browser.wins[0]!.tabs[0]!.id, true)
  },
  {
    name: 'comment',
    change: async ({session}: Env): Promise<void> => {
      const tabs = session.get('commentsByTabID') as Map<number, unknown[]>
      const [tabID] = tabs.keys()
      session.set('commentsByTabID', new Map(tabs).set(tabID!, []))
      await Promise.resolve()
    }
  }
])
  test(`manual sync: a ${row.name} changed since makes a Write ask again`, async () => {
    const env = await newManualSyncEnv(tabs`
      https://a/ A
        note
      https://b/ B
      `)
    const {text, writes} = env.file
    await env.sync.write()
    await row.change(env)
    await env.answer(-1, true)
    expect(env.asked.length).toBe(2)
    expect(env.file.text).toBe(text)
    expect(env.file.writes).toBe(writes)
  })

test(
  'manual sync: after a browser start, Write keeps the comment of a tab whose ' +
    'URL changed',
  async () => {
    const env = await newManualSyncEnv(
      'https://a/ A\n',
      tabs`
        https://a/ A
          note
        `
    )
    await env.startBrowser()
    const win = env.browser.wins[0]!
    win.tabs = win.tabs.map(tab => ({...tab, url: 'https://z/'}))
    await env.sync.write()
    await env.answer(0, true)
    expect(env.file.text).toBe(tabs`
      https://z/ A
        note
      `)
  }
)

test(
  'manual sync: Open File… only links a file with text; nothing syncs until ' +
    'Read or Write',
  async () => {
    const env = new Env('https://a/ A\n', 'https://b/ B\n')
    env.local.set('manualSyncOnly', true)
    await env.sync.switchFile()
    expect(env.asked).toStrictEqual([])
    expect(env.urls()).toStrictEqual(['https://a/'])
    expect(env.file.text).toBe('https://b/ B\n')
    expect(env.file.writes).toBe(0)
    expect(env.status()).toStrictEqual({
      filename: 'linear.tabs',
      lastSyncAt: undefined,
      problems: []
    })
  }
)

test(
  'manual sync: Create File… fills the new, blank file with the browser right ' +
    'away, without asking',
  async () => {
    const env = new Env(
      tabs`
        https://a/ A

        https://b/ B
        `,
      ''
    )
    env.local.set('manualSyncOnly', true)
    await env.sync.switchFile()
    expect(env.asked).toStrictEqual([])
    expect(env.file.text).toBe(tabs`
      https://a/ A

      https://b/ B
      `)
    expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
    // still in manual sync afterward: a browser change isn't written on its own.
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://c/')
    await env.sync.onBrowserEvent()
    await env.sync.flush()
    expect(env.file.text).toBe(tabs`
      https://a/ A

      https://b/ B
      `)
  }
)

test(
  'manual sync: turning it off asks when the browser would change; Cancel ' +
    'keeps manual sync on, Apply turns it off',
  async () => {
    const env = await newManualSyncEnv('https://a/ A\n')
    env.file.edit(
      tabs`
        https://a/ A
        https://b/ B
        `,
      Date.now() + 1_000
    )
    await env.sync.endManualSync()
    expect(
      env.asked.map(confirmation => confirmation.origin.type)
    ).toStrictEqual(['EndManualSync'])
    await env.answer(0, false)
    expect(env.local.get('manualSyncOnly')).toBe(true)
    expect(env.urls()).toStrictEqual(['https://a/'])
    await env.sync.endManualSync()
    await env.answer(1, true)
    expect(env.local.get('manualSyncOnly')).toBe(false)
    expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
    // sync runs on its own again.
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://c/')
    await env.sync.onBrowserEvent()
    await env.sync.flush()
    expect(env.file.text).toBe(tabs`
      https://a/ A
      https://b/ B
      https://c/
      `)
  }
)

test(
  'manual sync: turning it off with nothing to change, or with no file, asks ' +
    'nothing',
  async () => {
    const env = await newManualSyncEnv('https://a/ A\n')
    await env.sync.endManualSync()
    expect(env.local.get('manualSyncOnly')).toBe(false)
    const unlinked = new Env('https://a/ A\n', 'https://b/ B\n')
    unlinked.local.set('manualSyncOnly', true)
    unlinked.local.delete('handle')
    await unlinked.sync.endManualSync()
    expect(unlinked.local.get('manualSyncOnly')).toBe(false)
    expect([...env.asked, ...unlinked.asked]).toStrictEqual([])
  }
)

test(
  'manual sync: Read and Write do nothing ' + 'while sync runs on its own',
  async () => {
    const env = new Env('https://a/ A\n', 'https://a/ A\n')
    await env.sync.readFromFile('Force')
    await env.sync.read()
    await env.sync.write()
    expect(env.asked).toStrictEqual([])
  }
)

// the owner's repro (readme: File Access): add a group, add a tab to it, and
// delete it, each saved in an editor and picked up on returning to Chromium.
for (const report of Object.keys(focusReports) as FocusReport[])
  test(`focus: the owner's 8 steps, ${focusReports[report]}`, async () => {
    const env = new Env('https://a/ A\n', 'https://a/ A\n')
    await env.sync.readFromFile('Force')
    const editor = newEditor(env, report)
    // 1. open the file in the editor.
    await editor.focus()
    // 2-3.
    editor.save(tabs`
      https://a/ A
      food
        https://example.com/
      `)
    await editor.returnToChromium()
    expect(env.tabs()).toStrictEqual([
      'https://a/',
      '[food] https://example.com/'
    ])
    await env.loadTitles('Example Domain')
    // 4-6.
    await editor.focus()
    editor.save(
      tabs`
        https://a/ A
        food
          https://example.com/ Example Domain
          https://example.com/
        `
    )
    await editor.returnToChromium()
    expect(env.tabs()).toStrictEqual([
      'https://a/',
      '[food] https://example.com/',
      '[food] https://example.com/'
    ])
    await env.loadTitles('Example Domain')
    // 7-8.
    await editor.focus()
    editor.save('https://a/ A\n')
    await editor.returnToChromium()
    expect(env.tabs()).toStrictEqual(['https://a/'])
    expect(env.file.text).toBe('https://a/ A\n')
  })

test(
  'focus: moving between Chromium windows reads an edit, with no loss of ' +
    'focus between',
  async () => {
    const text = tabs`
      https://a/ A

      https://b/ B
      `
    const env = new Env(text, text)
    await env.sync.readFromFile('Force')
    const [first, second] = env.browser.wins
    await env.sync.onFocusChanged(first!.id)
    env.file.edit(
      tabs`
        https://a/ A

        https://c/ C
        `,
      Date.now() + 1_000
    )
    await env.sync.onFocusChanged(second!.id)
    expect(env.urls()).toStrictEqual(['https://a/', 'https://c/'])
  }
)

test('focus: each refocus of an unchanged file only stats it', async () => {
  const env = new Env('https://a/ A\n', 'https://a/ A\n')
  await env.sync.readFromFile('Force')
  const winID = env.browser.wins[0]!.id
  const {reads} = env.file
  for (let i = 0; i < 3; i++) await env.sync.onFocusChanged(winID)
  expect(env.file.reads).toBe(reads)
  expect(env.file.writes).toBe(0)
})

test(
  'focus: a pending confirm comes back on returning from another app, but ' +
    'moving between Chromium windows leaves it be',
  async () => {
    const twelve = Array.from(
      {length: 12},
      (_, i) => `https://t${i}/ T\n`
    ).join('')
    const text = `${twelve}\nhttps://w/ W\n`
    const env = new Env(text, text, 'Confirm')
    await env.sync.readFromFile('Force')
    env.file.edit(
      tabs`
        https://t0/ T

        https://w/ W
        `,
      Date.now() + 1_000
    )
    await env.sync.readFromFile('Force')
    const [first, second] = env.browser.wins.map(win => win.id)
    await env.sync.onFocusChanged(-1)
    await env.sync.onFocusChanged(first!)
    // eg clicking a closing line, which focuses its tab's window.
    await env.sync.onFocusChanged(second!)
    await env.sync.onFocusChanged(first!)
    expect(env.prompts).toStrictEqual(['Open', 'Focus', 'Check', 'Check'])
    expect(env.local.has('handle')).toBe(true)
    // closed by its X: the next focus, even between Chromium windows, is the
    // cancel.
    env.closePrompt()
    await env.sync.onFocusChanged(second!)
    expect(env.local.has('handle')).toBe(false)
    expect(env.urls().length).toBe(13)
  }
)

test(
  'focus: with neither change reported, the save made while away applies ' +
    'on return, and a move after reaches the file',
  async () => {
    const text = tabs`
      https://a/ A
      https://b/ B
      `
    const env = new Env(text, text)
    await env.sync.readFromFile('Force')
    const editor = newEditor(env, 'Unreported')
    await editor.focus()
    editor.save(tabs`
      https://a/ A
      https://b/ B
      https://c/ C
      `)
    await editor.returnToChromium()
    expect(env.urls()).toStrictEqual(['https://a/', 'https://b/', 'https://c/'])
    // the owner's report: moves after returning never reached the file
    // either, since a write never overwrites an unread save.
    const win = env.browser.wins[0]!
    await env.browser.moveTab(win.tabs[0]!.id, win.id, 2)
    await env.sync.onBrowserEvent()
    await env.sync.flush()
    expect(env.file.text).toBe(tabs`
      https://b/ B
      https://c/ C
      https://a/ A
      `)
  }
)

test(
  'focus: a browser change is written once a poll sees Chromium lose focus, ' +
    'unreported',
  async () => {
    const env = new Env('https://a/ A\n', 'https://a/ A\n')
    await env.sync.readFromFile('Force')
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://b/')
    await env.sync.onBrowserEvent()
    await newEditor(env, 'Unreported').focus()
    expect(env.file.text).toBe(tabs`
      https://a/ A
      https://b/
      `)
  }
)

test(
  'focus: a save landing just after the return, eg an editor saving as it ' +
    'loses focus, applies on the next poll',
  async () => {
    const env = new Env('https://a/ A\n', 'https://a/ A\n')
    await env.sync.readFromFile('Force')
    const editor = newEditor(env, 'Reported')
    await editor.focus()
    await editor.returnToChromium()
    editor.save(tabs`
      https://a/ A
      https://b/ B
      `)
    await env.poll.tick()
    expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
  }
)

test("focus: a save made while Chromium is away isn't read until the return", async () => {
  const env = new Env('https://a/ A\n', 'https://a/ A\n')
  await env.sync.readFromFile('Force')
  const editor = newEditor(env, 'Unreported')
  await editor.focus()
  const {reads} = env.file
  editor.save(tabs`
    https://a/ A
    https://b/ B
    `)
  for (let i = 0; i < 3; i++) await env.poll.tick()
  expect(env.file.reads).toBe(reads)
  expect(env.urls()).toStrictEqual(['https://a/'])
  await editor.returnToChromium()
  expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
})

test(
  'focus: a poll of an unchanged file only stats it, and reads and writes ' +
    'nothing in the store',
  async () => {
    const env = new Env('https://a/ A\n', 'https://a/ A\n')
    await env.sync.readFromFile('Force')
    await env.poll.tick()
    const {reads, writes} = env.file
    const {gets, sets} = env.store
    for (let i = 0; i < 3; i++) await env.poll.tick()
    expect([
      env.file.reads,
      env.file.writes,
      env.store.gets,
      env.store.sets
    ]).toStrictEqual([reads, writes, gets, sets])
  }
)

for (const row of [
  {name: 'a read', file: 'https://a/ A\n', write: false},
  {name: 'a write', file: 'https://a/ A\n', write: true},
  {name: 'a parse error', file: 'work\n', write: false}
])
  test(
    `focus: a check after ${row.name} reads nothing from the store until the ` +
      'file changes, since a read each poll costs Chromium CPU',
    async () => {
      const env = new Env('https://a/ A\n', row.file)
      await env.sync.readFromFile('Force')
      if (row.write) {
        await env.browser.createTab(env.browser.wins[0]!.id, 'https://b/')
        await env.sync.onBrowserEvent()
        await env.sync.flush()
      }
      const {gets} = env.store
      const {reads} = env.file
      for (let i = 0; i < 3; i++) await env.sync.checkFile(env.file)
      expect([env.store.gets - gets, env.file.reads - reads]).toStrictEqual([
        0, 0
      ])
      env.file.edit('https://c/ C\n')
      await env.sync.checkFile(env.file)
      expect(env.urls()).toStrictEqual(['https://c/'])
    }
  )

test(
  "focus: a stamp written during a new worker's first read of it isn't " +
    'replaced by that older read',
  async () => {
    const env = new Env('https://a/ A\n', 'https://a/ A\n')
    await env.sync.readFromFile('Force')
    const worker = env.restartWorker()
    const read = Promise.withResolvers<void>()
    const update = env.store.update.bind(env.store)
    env.store.update = async step => {
      env.store.update = update
      await read.promise
      return await update(step)
    }
    const check = worker.checkFile(env.file)
    // a save applied while the check reads the stamp writes a newer one.
    env.file.edit('https://b/ B\n')
    const forced = worker.readFromFile('Force')
    read.resolve()
    await Promise.all([check, forced])
    const {gets} = env.store
    for (let i = 0; i < 3; i++) await worker.checkFile(env.file)
    expect(env.store.gets).toBe(gets)
  }
)

test(
  "focus: a new worker's first check reads the stamp from the store, and " +
    'later checks reuse it',
  async () => {
    const env = new Env('https://a/ A\n', 'https://a/ A\n')
    await env.sync.readFromFile('Force')
    const worker = env.restartWorker()
    const {gets} = env.store
    const {reads} = env.file
    for (let i = 0; i < 3; i++) await worker.checkFile(env.file)
    expect([env.store.gets - gets, env.file.reads - reads]).toStrictEqual([
      1, 0
    ])
  }
)

test(
  "focus: a version waiting on the prompt window isn't read again each " +
    'poll, but a newer save is',
  async () => {
    const twelve = Array.from(
      {length: 12},
      (_, i) => `https://t${i}/ T\n`
    ).join('')
    const text = `${twelve}\nhttps://w/ W\n`
    const env = new Env(text, text, 'Confirm')
    await env.sync.readFromFile('Force')
    env.file.edit(
      tabs`
        https://t0/ T

        https://w/ W
        `,
      Date.now() + 1_000
    )
    await env.poll.tick()
    const {reads} = env.file
    for (let i = 0; i < 3; i++) await env.poll.tick()
    expect(env.prompts).toStrictEqual(['Open'])
    expect(env.file.reads).toBe(reads)
    // closing 10 tabs, too few to ask, so it applies, and the question goes.
    env.file.edit(
      tabs`
        https://t0/ T
        https://t1/ T

        https://w/ W
        `,
      Date.now() + 2_000
    )
    await env.poll.tick()
    expect(env.urls()).toStrictEqual([
      'https://t0/',
      'https://t1/',
      'https://w/'
    ])
    expect(env.prompts).toStrictEqual(['Open'])
    expect(env.session.has('pendingConfirm')).toBe(false)
  }
)

for (const row of [
  {
    name: 'runs with a file linked and allowed',
    setup: () => {},
    want: 'linear.tabs'
  },
  {
    name: 'stops with no file linked',
    setup: (env: Env) => env.local.delete('handle'),
    want: undefined
  },
  {
    name: 'stops in manual sync',
    setup: (env: Env) => env.local.set('manualSyncOnly', true),
    want: undefined
  },
  {
    name: 'stops once Chromium drops access',
    setup: (env: Env) => (env.file.access = false),
    want: undefined
  }
])
  test(`focus: polling ${row.name}`, async () => {
    const env = new Env('https://a/ A\n', 'https://a/ A\n')
    row.setup(env)
    expect((await env.sync.autoSyncFile())?.name).toBe(row.want)
  })

test(
  'focus: a check reads no save once manual sync began, eg since the poll ' +
    'found the file',
  async () => {
    const env = new Env('https://a/ A\n', 'https://a/ A\n')
    await env.sync.readFromFile('Force')
    const file = await env.sync.autoSyncFile()
    if (!file) throw Error('autoSyncFile() found no file')
    env.local.set('manualSyncOnly', true)
    env.file.edit(
      tabs`
        https://a/ A
        https://b/ B
        `,
      Date.now() + 1_000
    )
    await env.sync.checkFile(file)
    expect(env.urls()).toStrictEqual(['https://a/'])
  }
)

test(
  'focus: polling stopped by lost access reports it, as a read would, since ' +
    'nothing may read again before Open File…',
  async () => {
    const env = new Env('https://a/ A\n', 'https://a/ A\n')
    await env.sync.readFromFile('Force')
    env.file.access = false
    await env.poll.run()
    expect(env.problems()).toStrictEqual([lostAccess])
  }
)

for (const order of ['EventFirst', 'PollFirst'] as const)
  test(
    'focus: a return both reported and polled reads the save once, ' +
      (order === 'EventFirst' ? 'the event first' : 'the poll first'),
    async () => {
      const env = new Env('https://a/ A\n', 'https://a/ A\n')
      await env.sync.readFromFile('Force')
      const editor = newEditor(env, 'Unreported')
      await editor.focus()
      editor.save(tabs`
        https://a/ A
        https://b/ B
        `)
      const {reads} = env.file
      const winID = env.browser.wins[0]!.id
      env.focusedWinID = winID
      if (order === 'EventFirst') {
        await env.poll.onFocusEvent(winID)
        await env.poll.tick()
      } else {
        await env.poll.tick()
        await env.poll.onFocusEvent(winID)
      }
      expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
      expect(env.file.reads).toBe(reads + 1)
    }
  )

test(
  'focus: a -1 while Chromium keeps focus, as on clicking from the address ' +
    'bar into the page, writes nothing early',
  async () => {
    const env = new Env('https://a/ A\n', 'https://a/ A\n')
    await env.sync.readFromFile('Force')
    await env.poll.tick()
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://b/')
    await env.sync.onBrowserEvent()
    const {writes} = env.file
    await env.poll.onFocusEvent(-1)
    expect(env.file.writes).toBe(writes)
    // as its timer would.
    await env.sync.flush()
    expect(env.file.writes).toBe(writes + 1)
  }
)

test('focus: a poll passes over a file gone, eg moved, and reads it once back', async () => {
  const env = new Env('https://a/ A\n', 'https://a/ A\n')
  await env.sync.readFromFile('Force')
  env.file.gone = true
  await env.poll.tick()
  expect(env.problems()).toStrictEqual([])
  env.file.gone = false
  env.file.edit(
    tabs`
      https://a/ A
      https://b/ B
      `,
    Date.now() + 1_000
  )
  await env.poll.tick()
  expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
})

for (const row of [
  {
    name: 'in manual sync',
    setup: (env: Env) => env.local.set('manualSyncOnly', true)
  },
  {name: 'without access', setup: (env: Env) => (env.file.access = false)}
])
  test(`focus: a poll reads no save ${row.name}`, async () => {
    const env = new Env('https://a/ A\n', 'https://a/ A\n')
    await env.sync.readFromFile('Force')
    row.setup(env)
    env.file.edit(
      tabs`
        https://a/ A
        https://b/ B
        `,
      Date.now() + 1_000
    )
    await env.poll.tick()
    expect(env.urls()).toStrictEqual(['https://a/'])
  })

test(
  'incognito: a private window never ' +
    'reaches the file, not a URL or a title',
  async () => {
    const env = new Env(
      'https://a/ A\n',
      'https://a/ A\n',
      'NoConfirm',
      privateText
    )
    await env.sync.readFromFile('Force')
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://b/')
    await env.sync.onBrowserEvent()
    await env.sync.flush()
    expect(env.file.text).toBe(tabs`
      https://a/ A
      https://b/
      `)
    for (const text of [env.file.text, ...env.backups])
      for (const word of ['secret', 'Secret', 'hidden', 'Hidden', 'shh'])
        expect(text).not.toInclude(word)
    // nor does it go by closing the window.
    expect(env.privateURLs()).toStrictEqual([
      'https://secret.test/',
      'https://hidden.test/'
    ])
    expect(env.touched).toStrictEqual([])
  }
)

test(
  'incognito: a file edit never closes, moves, pins, or regroups a private ' +
    'tab',
  async () => {
    const env = new Env(
      tabs`
        https://a/ A
        https://b/ B
        `,
      tabs`
        https://a/ A
        https://b/ B
        `,
      'NoConfirm',
      privateText
    )
    await env.sync.readFromFile('Force')
    const before = JSON.stringify(env.browser.wins.filter(win => win.incognito))
    // a rewrite that closes, reorders, pins, and groups every tab it knows.
    env.file.edit(tabs`
      pinned
        https://b/ B
      shh
        https://c/ C
      `)
    await env.sync.readFromFile('IfChanged')
    expect(
      env.urls().filter(url => !env.privateURLs().includes(url))
    ).toStrictEqual(['https://b/', 'https://c/'])
    expect(JSON.stringify(env.browser.wins.filter(win => win.incognito))).toBe(
      before
    )
    expect(env.touched).toStrictEqual([])
    // its group name, reused by the file, stays its own.
    expect(
      [...env.browser.groups.values()].filter(group => group.title === 'shh')
        .length
    ).toBe(2)
  }
)

test(
  'incognito: tabs and windows the file opens never land in a private ' +
    'window',
  async () => {
    const env = new Env(
      'https://a/ A\n',
      'https://a/ A\n',
      'NoConfirm',
      privateText
    )
    await env.sync.readFromFile('Force')
    env.file.edit(tabs`
      https://a/ A
      https://b/ B

      https://c/ C
      `)
    await env.sync.readFromFile('IfChanged')
    expect(env.privateURLs()).toStrictEqual([
      'https://secret.test/',
      'https://hidden.test/'
    ])
    expect(env.touched).toStrictEqual([])
    expect(
      env.urls().filter(url => !env.privateURLs().includes(url))
    ).toStrictEqual(['https://a/', 'https://b/', 'https://c/'])
  }
)

test('incognito: a private window changing never writes the file', async () => {
  const env = new Env(
    'https://a/ A\n',
    'https://a/ A\n',
    'NoConfirm',
    privateText
  )
  await env.sync.readFromFile('Force')
  const privateWin = env.browser.wins.find(win => win.incognito)!
  // what index.ts sends for events it can't tell apart, eg onMoved.
  await env.browser.createTab(privateWin.id, 'https://more.test/')
  await env.browser.closeTabs([privateWin.tabs[0]!.id])
  await env.sync.onBrowserEvent()
  await env.sync.flush()
  expect(env.file.text).toBe('https://a/ A\n')
  expect(env.file.writes).toBe(0)
  expect(env.backups).toStrictEqual([])
})

test(
  'reload: an unchanged file with a browser change still pending writes ' +
    'the browser',
  async () => {
    const env = new Env(
      'https://a/ A\n',
      tabs`
        https://a/ A
          note
        `
    )
    await env.sync.readFromFile('Force')
    // a tab opened just before Update, within the write gap: dirty, not
    // written.
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://b/')
    await env.sync.onBrowserEvent()
    await env.reload()
    expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
    // the comment, matched to its tab again, stays.
    expect(env.file.text).toBe(tabs`
      https://a/ A
        note
      https://b/
      `)
    expect(env.asked).toStrictEqual([])
  }
)

test('reload: a file edited since the last sync merges with the browser', async () => {
  const env = new Env(
    tabs`
      https://a/ A
      https://b/ B
      `,
    tabs`
      https://a/ A
      https://b/ B
      `
  )
  await env.sync.readFromFile('Force')
  await env.browser.createTab(env.browser.wins[0]!.id, 'https://c/')
  await env.sync.onBrowserEvent()
  env.file.edit('https://a/ A\n', Date.now() + 1)
  await env.reload()
  expect(env.urls()).toStrictEqual(['https://a/', 'https://c/'])
  expect(env.file.text).toBe(tabs`
    https://a/ A
    https://c/
    `)
})

test('reload: a big file edit since the last sync still asks', async () => {
  const tabs = Array.from({length: 12}, (_, i) => `https://t${i}/ T\n`).join('')
  const env = new Env(tabs, tabs, 'Confirm')
  await env.sync.readFromFile('Force')
  env.file.edit('https://t0/ T\n', Date.now() + 1)
  await env.reload()
  expect(env.asked.length).toBe(1)
  expect(env.urls().length).toBe(12)
})

for (const row of [
  {
    name: 'only a new tab page',
    browser: ['chrome://newtab/'],
    in: undefined,
    want: ''
  },
  {
    name: 'some of its tabs',
    browser: ['https://b/', 'https://new/'],
    in: undefined,
    want: tabs`
      https://b/ B
        note b
      https://new/
      `
  },
  {
    name: 'all its tabs',
    browser: ['https://a/', 'https://b/'],
    in: undefined,
    want: tabs`
      https://a/ A
        note a
      https://b/ B
        note b
      `
  },
  {
    name: 'only a new tab page, the file edited while closed,',
    browser: ['chrome://newtab/'],
    in: tabs`
      https://b/ B
        note b
      https://c/ C
      `,
    want: tabs`
      https://b/ B
        note b
      https://c/ C
      `
  }
])
  test(
    `startup: Chromium opening ${row.name} ` +
      `${row.in ? 'takes the file' : 'writes its tabs, with their comments'}`,
    async () => {
      const text = tabs`
        https://a/ A
          note a
        https://b/ B
          note b
        `
      const env = new Env(text, text)
      await env.sync.readFromFile('Force')
      if (row.in) env.file.edit(row.in, Date.now() + 1_000)
      await restartTo(env, row.browser)
      await env.startBrowser()
      expect(env.urls()).toStrictEqual(
        row.in ? ['https://b/', 'https://c/'] : row.browser
      )
      expect(env.file.text).toBe(row.want)
      expect(env.asked).toStrictEqual([])
      // the old text, unless nothing replaced it.
      if (!row.in)
        expect(env.backups).toStrictEqual(row.want === text ? [] : [text])
    }
  )

test("startup: a save landing as the start writes wins whole, so lines Chromium didn't open stay", async () => {
  const text = tabs`
    https://a/ A
      note
    https://b/ B
    `
  const env = new Env(text, text)
  await env.sync.readFromFile('Force')
  await restartToNewTab(env)
  const saved = `${text}https://c/ C\n`
  saveDuringBackup(env, saved)
  await env.startBrowser()
  expect(env.urls()).toStrictEqual(['https://a/', 'https://b/', 'https://c/'])
  expect(env.file.text).toBe(saved)
})

test("startup: an edit after the start failed to write waits for your return, then wins whole, so lines Chromium didn't open stay", async () => {
  const text = tabs`
    https://a/ A
      note
    https://b/ B
    `
  const env = new Env(text, text)
  await env.sync.readFromFile('Force')
  await restartToNewTab(env)
  failNextWrite(env)
  await env.startBrowser()
  expect(env.problems()).toStrictEqual(['Failure disk full'])
  const saved = `${text}https://c/ C\n`
  env.file.edit(saved, Date.now() + 1_000)
  await openTab(env, 'https://mine/')
  expect(env.file.text).toBe(saved)
  expect(env.urls()).toStrictEqual(['chrome://newtab/', 'https://mine/'])
  await env.sync.onFocusChanged(env.browser.wins[0]!.id)
  expect(env.urls()).toStrictEqual(['https://a/', 'https://b/', 'https://c/'])
  expect(env.file.text).toBe(saved)
  expect(env.backups.at(-1)).toContain('https://mine/')
})

test(
  'startup: a restored tab titled its address, or not yet titled, keeps its ' +
    "file's title until it loads",
  async () => {
    const text = tabs`
      https://a.test/x My Notes
      https://b.test/ B
      https://c.test/ C
      `
    // a private window, so syncs read titles as Chromium reports them.
    const env = new Env(text, text, 'NoConfirm', privateText)
    await env.sync.readFromFile('Force')
    const {tabs: snapTabs} = env.browser.wins[0]!
    snapTabs[0]!.title = 'a.test/x'
    snapTabs[1]!.title = ''
    // navigated, so it's another page.
    snapTabs[2]!.url = 'https://c.test/2'
    snapTabs[2]!.title = 'c.test/2'
    env.file.edit(text.replace('/ C', '/2 Two'), Date.now() + 1)
    await env.startBrowser()
    const want = tabs`
      https://a.test/x My Notes
      https://b.test/ B
      https://c.test/2 Two
      `
    expect(env.file.text).toBe(want)
    await env.sync.onBrowserEvent()
    await env.sync.flush()
    expect(env.file.text).toBe(want)
    snapTabs[0]!.title = 'A'
    snapTabs[2]!.url = 'https://c.test/3'
    snapTabs[2]!.title = 'c.test/3'
    await env.sync.onBrowserEvent()
    await env.sync.flush()
    expect(env.file.text).toBe(
      tabs`
        https://a.test/x A
        https://b.test/ B
        https://c.test/3
        `
    )
  }
)

for (const [first, second] of [
  ['Reload', 'Startup'],
  ['Startup', 'Reload']
] as const)
  test(
    `startup: a browser start that also reports an update, ${first} then ` +
      `${second}, writes the browser only once it's restored`,
    async () => {
      const text = tabs`
        https://a/ A
          note
        https://b/ B
        `
      const env = new Env(text, text)
      await env.sync.readFromFile('Force')
      // session restore hasn't brought b back yet.
      await restartTo(env, ['https://a/'])
      env.session.clear()
      const worker = env.restartWorker(50)
      const started = Promise.all([
        worker.start(first, Promise.resolve()),
        worker.start(second, Promise.resolve())
      ])
      await restoreTab(env, worker, 'https://b/')
      expect(env.file.text).toBe(text)
      await started
      expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
      expect(env.file.text).toBe(text)
    }
  )

test(
  "startup: a write timer firing while session restore settles doesn't " +
    'write the half-restored browser',
  async () => {
    const text = tabs`
      https://a/ A
      https://b/ B
      `
    const env = new Env(text, text)
    await env.sync.readFromFile('Force')
    // session restore hasn't brought b back yet, and a's restore was an event.
    await env.browser.closeTabs([env.browser.wins[0]!.tabs[1]!.id])
    env.session.clear()
    // a real wait, so the timer fires while restore settles.
    const worker = env.restartWorker(50)
    const started = worker.start('Startup', Promise.resolve())
    await worker.onBrowserEvent()
    await worker.flush()
    expect(env.file.text).toBe(text)
    await restoreTab(env, worker, 'https://b/')
    await started
    expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
    expect(env.file.text).toBe(text)
  }
)

test(
  "startup: while the start's question waits, a browser change doesn't " +
    'overwrite the edited file with the nearly empty browser',
  async () => {
    const env = new Env(toText(11), toText(11), 'Confirm')
    await env.sync.readFromFile('Force')
    const text = toText(12)
    env.file.edit(text, Date.now() + 1_000)
    // Chromium's "Open the New Tab page" startup: only one tab comes back.
    const [, ...rest] = env.browser.wins[0]!.tabs
    await env.browser.closeTabs(rest.map(tab => tab.id))
    env.session.clear()
    const worker = env.restartWorker()
    await worker.start('Startup', Promise.resolve())
    expect(env.asked.length).toBe(1)
    await worker.onBrowserEvent()
    await worker.flush()
    await worker.onFocusChanged(noWinID)
    expect(env.file.text).toBe(text)
    await worker.answer(confirmScope(env.asked[0]!), true)
    expect(env.urls().length).toBe(12)
  }
)

test(
  "startup: Chromium losing focus while the session store clears doesn't " +
    'write the half-restored browser',
  async () => {
    const text = tabs`
      https://a/ A
      https://b/ B
      `
    const env = new Env(text, text)
    await env.sync.readFromFile('Force')
    // session restore hasn't brought b back yet, and a's restore was an event.
    await env.browser.closeTabs([env.browser.wins[0]!.tabs[1]!.id])
    env.session.clear()
    const worker = env.restartWorker(50)
    let clear = (): void => {}
    const cleared = new Promise<void>(resolve => (clear = resolve))
    const started = worker.start('Startup', cleared)
    await worker.onBrowserEvent()
    await worker.onFocusChanged(noWinID)
    expect(env.file.text).toBe(text)
    clear()
    await restoreTab(env, worker, 'https://b/')
    await started
    expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
    expect(env.file.text).toBe(text)
  }
)

for (const row of [
  {count: 3, edited: 'Edited'},
  {count: 12, edited: 'Edited'},
  {count: 12, edited: 'Unchanged'}
] as const)
  test(
    `startup: Open File… allowing an ${row.edited.toLowerCase()} file of ` +
      `${row.count} tabs again after a restart to one new tab ` +
      `${row.edited === 'Edited' ? 'opens them' : 'writes the browser'}`,
    async () => {
      const {env, text} = await newRestartEnv(row.count, row.edited)
      env.file.access = false
      const worker = env.restartWorker()
      await worker.start('Startup', Promise.resolve())
      expect(env.file.text).toBe(text)
      env.file.access = true
      await worker.regranted()
      if (row.edited === 'Unchanged') {
        expect(env.asked).toStrictEqual([])
        expect(env.urls()).toStrictEqual(['chrome://newtab/'])
        expect(env.file.text).toBe('')
        expect(env.backups).toStrictEqual([text])
        return
      }
      if (row.count > 10) {
        expect(env.asked.length).toBe(1)
        expect(env.file.text).toBe(text)
        await worker.answer(confirmScope(env.asked[0]!), true)
      }
      expect(env.urls()).toStrictEqual(toURLs(row.count))
      expect(readURLs(env.file.text)).toStrictEqual(toURLs(row.count))
    }
  )

for (const next of ['Resume', 'Flush', 'Regranted'] as const)
  for (const edited of ['Unchanged', 'Edited'] as const)
    test(
      `startup: a worker stopped while session restore settles, then ${next}, ` +
        (edited === 'Edited'
          ? 'still reads the edited file'
          : 'still waits for the restore, and writes the browser'),
      async () => {
        const {env, text} = await newRestartEnv(3, edited)
        await stopWhileSettling(env)
        const worker = env.restartWorker(50)
        await worker.onBrowserEvent()
        const synced =
          next === 'Resume'
            ? worker.resume()
            : next === 'Flush'
              ? worker.flush()
              : worker.regranted()
        if (edited === 'Edited') {
          await synced
          // a flush leaves an edit to the next focus.
          await worker.readFromFile('IfChanged')
          expect(env.urls()).toStrictEqual(toURLs(3))
        } else {
          await restoreTab(env, worker, 'https://t1/')
          expect(env.file.text).toBe(text)
          await synced
          expect(env.urls()).toStrictEqual(['chrome://newtab/', 'https://t1/'])
        }
        expect(readURLs(env.file.text)).toStrictEqual(
          edited === 'Edited' ? toURLs(3) : ['chrome://newtab/', 'https://t1/']
        )
      }
    )

for (const turns of [0, 1, 5, 20])
  test(`startup: a focus change ${turns} turns before the last session is cleared writes nothing half restored`, async () => {
    const env = new Env(toText(3), toText(3))
    await env.sync.readFromFile('Force')
    const [, ...rest] = env.browser.wins[0]!.tabs
    await env.browser.closeTabs(rest.map(tab => tab.id))
    env.file.edit(toText(4), Date.now() + 1_000)
    const worker = env.restartWorker()
    const focused = worker.onFocusChanged(env.browser.wins[0]!.id)
    const cleared = (async () => {
      for (let i = 0; i < turns; i++) await Promise.resolve()
      env.session.clear()
    })()
    const started = worker.start('Startup', cleared)
    await focused
    expect(env.file.text).toBe(toText(4))
    expect(env.urls()).toStrictEqual(toURLs(1))
    await started
    expect(env.urls()).toStrictEqual(toURLs(4))
    expect(env.file.text).toBe(toText(4))
  })

test('startup: an approved edit backs up the browser it closes', async () => {
  const env = new Env(toText(12), toText(12), 'Confirm')
  await env.sync.readFromFile('Force')
  env.file.edit(toText(1), Date.now() + 1_000)
  await env.startBrowser()
  await env.answer(-1, true)
  expect(env.urls()).toStrictEqual(toURLs(1))
  expect(env.backups).toStrictEqual([toText(12)])
})

test('startup: with backups disabled, an edit keeps no backup of the browser it closes', async () => {
  const env = new Env(toText(3), toText(3))
  env.local.set('disableBackups', true)
  await env.sync.readFromFile('Force')
  env.file.edit(toText(1), Date.now() + 1_000)
  await env.startBrowser()
  expect(env.urls()).toStrictEqual(toURLs(1))
  expect(env.backups).toStrictEqual([])
})

test("startup: undoing the edit a start's question asks about writes the browser", async () => {
  const {env, text} = await newRestartEnv(12, 'Unchanged')
  env.file.edit(toText(13), Date.now() + 1_000)
  await env.startBrowser()
  expect(env.asked.length).toBe(1)
  env.file.edit(text, Date.now() + 2_000)
  await env.sync.readFromFile('IfChanged')
  expect(env.session.has('pendingConfirm')).toBe(false)
  expect(env.urls()).toStrictEqual(['chrome://newtab/'])
  expect(env.file.text).toBe('')
  expect(env.backups).toStrictEqual([text])
})

test('startup: a slow session restore is waited out before the file is written', async () => {
  const text = toText(6)
  const env = new Env(text, text)
  await env.sync.readFromFile('Force')
  const {writes} = env.file
  await restartToNewTab(env)
  env.session.clear()
  const worker = env.restartWorker(50)
  const started = worker.start('Startup', Promise.resolve())
  // over twice the settle in all, but never that long apart.
  for (const url of toURLs(6)) {
    await restoreTab(env, worker, url)
    await worker.flush()
    expect(env.file.writes).toBe(writes)
  }
  await started
  expect(readURLs(env.file.text)).toStrictEqual([
    'chrome://newtab/',
    ...toURLs(6)
  ])
})

test('startup: an unchanged file that never parsed stays as it is', async () => {
  const {env} = await newRestartEnv(3, 'Unchanged')
  env.file.edit('work\n', Date.now() + 1_000)
  await env.sync.readFromFile('IfChanged')
  await env.startBrowser()
  await env.sync.onBrowserEvent()
  await env.sync.flush()
  expect(env.file.text).toBe('work\n')
  expect(env.problems()).toStrictEqual(['Parse 1 E1 work'])
})

for (const button of ['Read', 'EndManualSync'] as const)
  test(`manual sync: ${button} after a browser start takes the unchanged file`, async () => {
    const env = await newManualSyncEnv(toText(3))
    await restartToNewTab(env)
    await env.startBrowser()
    await (button === 'Read' ? env.sync.read() : env.sync.endManualSync())
    await env.answer(-1, true)
    expect(env.urls()).toStrictEqual(toURLs(3))
    expect(env.file.text).toBe(toText(3))
  })

test("sync: restoring the file's own text closes a tab not yet written", async () => {
  const env = new Env(toText(3), toText(3))
  await env.sync.readFromFile('Force')
  await env.browser.createTab(env.browser.wins[0]!.id, 'https://new/')
  env.backups.push(toText(3))
  await restoreApproved(env, 0)
  expect(env.urls()).toStrictEqual(toURLs(3))
  expect(env.file.text).toBe(toText(3))
})

test("sync: Apply on a Restore of the file's own text that asks again still restores it", async () => {
  const env = new Env(toText(2), toText(2))
  await env.sync.readFromFile('Force')
  await env.browser.closeTabs([env.browser.wins[0]!.tabs[1]!.id])
  env.backups.push(toText(2))
  await env.sync.restore(0)
  const writeText = env.file.writeText.bind(env.file)
  env.file.writeText = async (text, over) => {
    env.file.writeText = writeText
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://new/')
    return await writeText(text, over)
  }
  await env.answer(-1, true)
  // the second question lists the tab opened since.
  expect(env.asked).toHaveLength(2)
  await env.answer(-1, true)
  expect(env.urls()).toStrictEqual(toURLs(2))
  expect(env.file.text).toBe(toText(2))
})

test("startup: a file whose tab couldn't open is tried again", async () => {
  const env = new Env('https://a/ A\n', 'https://a/ A\n')
  await env.sync.readFromFile('Force')
  const text = tabs`
    https://a/ A
    https://b/ B
    `
  env.file.edit(text, Date.now() + 1_000)
  const createTab = env.browser.createTab.bind(env.browser)
  env.browser.createTab = () => {
    throw Error('refused')
  }
  await env.sync.readFromFile('IfChanged')
  expect(env.problems()).toHaveLength(1)
  env.browser.createTab = createTab
  await restartToNewTab(env)
  await env.startBrowser()
  expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
  expect(env.file.text).toBe(text)
})

for (const next of ['a reload', 'another worker', 'a browser start'] as const)
  test(`sync: ${next} finishes a file cut short while opening, with no tab twice`, async () => {
    const {env, text} = await cutOpeningShort(6)
    if (next === 'another worker') await env.restartWorker().resume()
    else await restartWorkerWith(env, next)
    expect(env.urls()).toStrictEqual(toURLs(6))
    expect(env.file.text).toBe(text)
    expect(env.asked).toStrictEqual([])
  })

test('sync: a file cut short while opening closes a tab opened by hand since, with a backup', async () => {
  const {env, text} = await cutOpeningShort(6)
  await env.browser.createTab(env.browser.wins[0]!.id, 'https://new/')
  await restartWorkerWith(env, 'a reload')
  expect(env.urls()).toStrictEqual(toURLs(6))
  expect(env.file.text).toBe(text)
  expect(env.backups.at(-1)).toContain('https://new/')
})

test('sync: ending manual sync, cut short at a close, opens no tab twice and asks once', async () => {
  const env = await newManualSyncEnv(toText(3))
  env.local.set('dontAskBigApplies', false)
  await env.browser.createTab(env.browser.wins[0]!.id, 'https://manual/')
  const text = 'https://t0/ T\nhttps://new/ N\n'
  env.file.edit(text, Date.now() + 1_000)
  await env.sync.endManualSync()
  expect(env.asked.length).toBe(1)
  const closeTabs = env.browser.closeTabs.bind(env.browser)
  const died = Promise.withResolvers<void>()
  env.browser.closeTabs = async () => {
    died.resolve()
    return await new Promise<never>(() => {})
  }
  void env.answer(-1, true)
  await died.promise
  env.browser.closeTabs = closeTabs
  expect(env.urls()).toContain('https://new/')
  await env.restartWorker().resume()
  expect(env.urls()).toStrictEqual(['https://t0/', 'https://new/'])
  expect(readURLs(env.file.text)).toStrictEqual(['https://t0/', 'https://new/'])
  expect(env.asked.length).toBe(1)
})

test('sync: another worker finishes a file cut short with a question open and a tab not yet written', async () => {
  const env = new Env(toText(1), toText(1), 'Confirm')
  await env.sync.readFromFile('Force')
  env.file.edit(toText(30), Date.now() + 1_000)
  await env.sync.readFromFile('IfChanged')
  expect(env.asked.length).toBe(1)
  await env.browser.createTab(env.browser.wins[0]!.id, 'https://new/')
  await env.sync.onBrowserEvent()
  // few enough tabs to apply without asking.
  const text = toText(6)
  env.file.edit(text, Date.now() + 2_000)
  await dieAfterOpeningTwo(
    env,
    async () => await env.sync.readFromFile('IfChanged')
  )
  expect(env.file.text).not.toContain('https://new/')
  expect(env.session.has('pendingConfirm')).toBe(true)
  await env.restartWorker().resume()
  expect(env.urls()).toStrictEqual(toURLs(6))
  expect(env.file.text).toBe(text)
  expect(env.backups.at(-1)).toContain('https://new/')
  expect(env.asked.length).toBe(1)
})

test('sync: a tab redirected before its file was cut short opens again, once', async () => {
  const env = new Env(toText(1), toText(1))
  await env.sync.readFromFile('Force')
  env.browser.redirects.set('https://t1/', 'https://to/')
  env.file.edit(toText(6), Date.now() + 1_000)
  await dieAfterOpeningTwo(
    env,
    async () => await env.sync.readFromFile('IfChanged')
  )
  const redirected = env.browser.wins[0]!.tabs[1]!
  expect(redirected.url).toBe('https://to/')
  await restartWorkerWith(env, 'a reload')
  const want = toURLs(6).with(1, 'https://to/')
  expect(env.urls()).toStrictEqual(want)
  expect(readURLs(env.file.text)).toStrictEqual(want)
  expect(tabIDs(env)).not.toContain(redirected.id)
})

test("sync: a reload finishes restoring the file's own text, rather than writing what opened", async () => {
  const text = toText(6)
  const env = new Env(text, text)
  await env.sync.readFromFile('Force')
  // closed, and not written yet.
  const [, ...rest] = env.browser.wins[0]!.tabs
  await env.browser.closeTabs(rest.map(tab => tab.id))
  env.backups.push(text)
  await dieAfterOpeningTwo(env, async () => await restoreApproved(env, 0))
  await restartWorkerWith(env, 'a reload')
  expect(env.urls()).toStrictEqual(toURLs(6))
  expect(env.file.text).toBe(text)
})

test('sync: a big file cut short while opening asks again only over a tab opened by hand since', async () => {
  for (const byHand of [false, true]) {
    const {env} = await cutOpeningShort(30)
    if (byHand)
      await env.browser.createTab(env.browser.wins[0]!.id, 'https://new/')
    const {length} = env.asked
    await restartWorkerWith(env, 'a reload')
    expect(env.asked.length).toBe(byHand ? length + 1 : length)
    if (byHand)
      expect(env.asked.at(-1)!.closing).toStrictEqual({tabs: 1, wins: 0})
    else expect(env.urls()).toStrictEqual(toURLs(30))
  }
})

test('sync: picking the same file again, unchanged, opens its tabs', async () => {
  const {env, text} = await newRestartEnv(3, 'Unchanged')
  await env.sync.switchFile()
  await env.answer(-1, true)
  expect(env.urls()).toStrictEqual(toURLs(3))
  expect(env.file.text).toBe(text)
})

test(
  'startup: a worker resuming before a slow start is reported, with a change ' +
    'left from the last session, reads the edited file',
  async () => {
    const {env} = await newRestartEnv(3, 'Edited')
    const worker = env.restartWorker()
    await worker.resume()
    await worker.flush()
    expect(env.urls()).toStrictEqual(toURLs(3))
    env.session.clear()
    await worker.start('Startup', Promise.resolve())
    expect(env.urls()).toStrictEqual(toURLs(3))
    expect(readURLs(env.file.text)).toStrictEqual(toURLs(3))
  }
)

for (const first of ['Resume', 'Focus', 'TabURL'] as const)
  test(
    'resume: the extension turned on again after a restart drops the ' +
      `question left from before, and reads the file, ${first} first`,
    async () => {
      const env = new Env('https://a/ A\n', 'https://a/ A\n', 'Confirm')
      await env.sync.readFromFile('Force')
      env.file.edit(toText(12), Date.now() + 1_000)
      await env.sync.readFromFile('Force')
      expect(env.asked.length).toBe(1)
      await restartToNewTab(env)
      env.closePrompt()
      const worker = env.restartWorker()
      const win = env.browser.wins[0]!
      if (first === 'Focus') await worker.onFocusChanged(win.id)
      if (first === 'TabURL')
        await worker.onTabURL(win.tabs[0]!.id, 'chrome://newtab/')
      await worker.resume()
      expect(env.local.has('handle')).toBe(true)
      expect(env.asked.length).toBe(2)
      expect(env.file.text).toBe(toText(12))
    }
  )

test(
  'resume: replacing every tab while no worker ran, in the same session, is ' +
    'written',
  async () => {
    const env = new Env('https://a/ A\n', 'https://a/ A\n')
    await env.sync.readFromFile('Force')
    const old = env.browser.wins[0]!.tabs[0]!.id
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://b/')
    await env.browser.closeTabs([old])
    const worker = env.restartWorker()
    await worker.onTabURL(env.browser.wins[0]!.tabs[0]!.id, 'https://b/')
    await worker.onBrowserEvent()
    await worker.resume()
    await worker.flush()
    expect(env.urls()).toStrictEqual(['https://b/'])
    expect(env.file.text).toBe('https://b/\n')
  }
)

test(
  'startup: Open File… allowing the file again backs up a tab opened since, ' +
    'which an edited file closes',
  async () => {
    const {env} = await newRestartEnv(3, 'Edited')
    env.file.access = false
    const worker = env.restartWorker()
    await worker.start('Startup', Promise.resolve())
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://new/')
    await worker.onBrowserEvent()
    env.file.access = true
    await worker.regranted()
    expect(env.urls()).toStrictEqual(toURLs(3))
    expect(env.backups.some(text => text.includes('https://new/'))).toBe(true)
  }
)

test(
  'startup: a worker stopped while session restore settles, over a file that ' +
    "doesn't parse, reads the file whole once it's fixed",
  async () => {
    const {env} = await newRestartEnv(3, 'Unchanged')
    env.file.edit('work\n', Date.now() + 1_000)
    await stopWhileSettling(env)
    const worker = env.restartWorker()
    await worker.resume()
    expect(env.problems()).toStrictEqual(['Parse 1 E1 work'])
    await worker.onBrowserEvent()
    await worker.flush()
    expect(env.file.text).toBe('work\n')
    env.file.edit(toText(3).replace('T', 'Mine'), Date.now() + 2_000)
    await env.restartWorker().readFromFile('IfChanged')
    expect(env.urls()).toStrictEqual(toURLs(3))
  }
)

test(
  'manual sync: a worker stopped while session restore settles still matches ' +
    "the file's comments, for the next Write File…",
  async () => {
    const env = await newManualSyncEnv(
      'https://a/ A\n',
      tabs`
        https://a/ A
          note
        `
    )
    await stopWhileSettling(env)
    const worker = env.restartWorker()
    await worker.resume()
    env.browser.wins[0]!.tabs[0]!.url = 'https://a2/'
    await worker.write()
    await worker.answer(confirmScope(env.asked.at(-1)!), true)
    expect(env.file.text).toBe(tabs`
      https://a2/ A
        note
      `)
  }
)

for (const row of [
  {name: 'a popup', incognitoText: undefined},
  {name: 'an incognito window', incognitoText: privateText}
])
  test(
    `last window: closing it with ${row.name} open keeps the file, and the ` +
      "next window's tabs are written",
    async () => {
      const text = tabs`
        https://a/ A
          note
        work
          https://b/ B
        `
      const env = new Env(text, text, 'NoConfirm', row.incognitoText)
      await env.sync.readFromFile('Force')
      const writes = env.file.writes
      await closeWins(env)
      expect(env.file.text).toBe(text)
      expect(env.file.writes).toBe(writes)
      expect(env.problems()).toStrictEqual([])
      // idle since, with no window for its tabs.
      const worker = env.restartWorker()
      await worker.resume()
      expect(normalURLs(env)).toStrictEqual([])
      await openWin(env, worker, 'https://link/')
      expect(normalURLs(env)).toStrictEqual(['https://link/'])
      expect(readURLs(env.file.text)).toStrictEqual(['https://link/'])
      expect(env.backups).toStrictEqual([text])
    }
  )

test(
  'last window: Chromium bringing its tabs back in the next one keeps their ' +
    'comments, and nothing is written until all are back',
  async () => {
    const text = tabs`
      https://a/ A
        note a
      https://b/ B
        note b
      `
    const env = new Env(text, text)
    await env.sync.readFromFile('Force')
    await closeWins(env)
    const worker = env.restartWorker(50)
    const opened = openWin(env, worker, 'https://a/')
    await restoreTab(env, worker, 'https://b/')
    expect(env.file.text).toBe(text)
    await opened
    expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
    // restored tabs load their titles later.
    expect(env.file.text).toBe(text)
    expect(env.backups).toStrictEqual([])
  }
)

test("onTabURL(): a tab's new URL has no page read again", async () => {
  const env = new Env('https://a/ A\n', 'https://a/ A\n')
  await env.sync.readFromFile('Force')
  // until a page is told to read again.
  env.pagesWait = true
  await env.sync.onTabURL(tabIDs(env)[0]!, 'https://b/')
  expect(env.pagesWait).toBe(true)
  await env.sync.flush()
  expect(env.pagesWait).toBe(false)
})

test('last window: closing several leaves the last one in the file', async () => {
  const text = tabs`
    https://a/ A

    https://b/ B
    `
  const env = new Env(text, text)
  await env.sync.readFromFile('Force')
  await env.browser.closeTabs([env.browser.wins[0]!.tabs[0]!.id])
  await env.sync.onBrowserEvent()
  await env.sync.flush()
  expect(env.file.text).toBe('https://b/ B\n')
  await closeWins(env)
  expect(env.file.text).toBe('https://b/ B\n')
})

for (const row of [
  {
    name: 'a write coming due',
    sync: async (env: Env) => await env.sync.flush()
  },
  {
    name: 'losing focus',
    sync: async (env: Env) => await env.sync.onFocusChanged(noWinID)
  },
  {
    name: 'a save read on focus',
    sync: async (env: Env) => {
      env.file.edit(`${env.file.text}  note\n`, Date.now() + 1_000)
      await env.sync.onFocusChanged(env.browser.wins[0]!.id)
    }
  },
  {
    name: 'a save read by the poll',
    sync: async (env: Env) => {
      env.file.edit(`${env.file.text}  note\n`, Date.now() + 1_000)
      await env.sync.checkFile(env.file)
    }
  }
])
  test(`quit: ${row.name} between two windows closing keeps both in the file`, async () => {
    const text = tabs`
      https://a/ A

      https://b/ B
      `
    const env = new Env(text, text)
    await env.sync.readFromFile('Force')
    await closeWin(env)
    await row.sync(env)
    expect(env.file.writes).toBe(0)
    await closeWin(env)
    await env.sync.flush()
    expect(env.file.writes).toBe(0)
    expect(env.file.text).toStartWith(text)
  })

test('quit: a window closing just after a write reads the browser stays in the file', async () => {
  const text = tabs`
    https://a/ A

    https://b/ B
    `
  const env = new Env(text, text)
  await env.sync.readFromFile('Force')
  env.browser.wins[0]!.tabs[0]!.title = 'A2'
  await env.sync.onBrowserEvent()
  const querySnap = env.browser.querySnap.bind(env.browser)
  let closed: Promise<void> | undefined
  env.browser.querySnap = async () => {
    const snap = await querySnap()
    closed ??= closeWin(env)
    return snap
  }
  await env.sync.flush()
  await closed
  expect(env.browser.wins).toHaveLength(1)
  expect(readURLs(env.file.text)).toStrictEqual(['https://a/', 'https://b/'])
  // the close is written later, if Chromium goes on.
  await Bun.sleep(winCloseHoldMillis + 100)
  expect(readURLs(env.file.text)).toStrictEqual(['https://b/'])
})

test('quit: quitting right after a start, before it syncs, keeps every window in the file', async () => {
  const text = tabs`
    https://a/ A

    https://b/ B
    `
  const env = new Env(text, text)
  await env.sync.readFromFile('Force')
  env.session.clear()
  const worker = env.restartWorker(300)
  const started = worker.start('Startup', Promise.resolve())
  await Bun.sleep(100)
  await closeWin(env, worker)
  // past the wait for session restore.
  await Bun.sleep(1_000)
  await closeWin(env, worker)
  await started
  expect(env.file.text).toBe(text)
})

for (const confirm of ['NoConfirm', 'Confirm'] as const)
  test(`quit: a window closing as an ${confirm === 'Confirm' ? 'approved ' : ''}edit applies stays in the file, which the next start takes whole`, async () => {
    const text = tabs`
      https://a/ A
      https://d/ D

      https://b/ B
      `
    // without d, and opening enough tabs to ask.
    const edited = `https://a/ A\n\nhttps://b/ B\n${toText(11)}`
    const env = new Env(text, text, confirm)
    await env.sync.readFromFile('Force')
    env.file.edit(edited, Date.now() + 1_000)
    const createTab = env.browser.createTab.bind(env.browser)
    env.browser.createTab = async (winID, url) => {
      env.browser.createTab = createTab
      await closeWin(env)
      return await createTab(winID, url)
    }
    await env.sync.readFromFile('IfChanged')
    if (confirm === 'Confirm') await env.answer(-1, true)
    await closeWin(env)
    expect(env.file.text).toBe(edited)
    // Chromium restores what it had before the edit.
    env.browser.add(text, false)
    await env.startBrowser()
    if (confirm === 'Confirm') await env.answer(-1, true)
    expect(env.urls()).toStrictEqual([
      'https://a/',
      'https://b/',
      ...toURLs(11)
    ])
    expect(env.file.text).toBe(edited)
  })

test("quit: a window closing as a start reads an edit isn't opened again", async () => {
  const text = tabs`
    https://a/ A

    https://b/ B
    `
  const env = new Env(text, text)
  await env.sync.readFromFile('Force')
  const edited = `${text}https://c/ C\n`
  env.file.edit(edited, Date.now() + 1_000)
  env.session.clear()
  const worker = env.restartWorker()
  const readText = env.file.readText.bind(env.file)
  env.file.readText = async () => {
    env.file.readText = readText
    await closeWin(env, worker)
    return await readText()
  }
  await worker.start('Startup', Promise.resolve())
  expect(env.urls()).toStrictEqual(['https://b/'])
  expect(env.file.text).toBe(edited)
})

for (const type of [
  'Edit',
  'Restore',
  'Read',
  'Write',
  'EndManualSync'
] as const)
  test(`quit: Apply on ${type}'s question just after a window closed isn't held`, async () => {
    const text = tabs`
      https://a/ A
      https://b/ B

      https://c/ C
      `
    const next = tabs`
      https://a/ A
      https://d/ D
      `
    const env = new Env(text, text, 'Confirm')
    await env.sync.readFromFile('Force')
    env.local.set('manualSyncOnly', type !== 'Edit' && type !== 'Restore')
    if (type === 'Restore') env.backups.push(next)
    else if (type === 'Write')
      await env.browser.createTab(env.browser.wins[0]!.id, 'https://d/')
    else env.file.edit(next, Date.now() + 1_000)
    await {
      Edit: async () => await env.sync.readFromFile('IfChanged'),
      Restore: async () => await env.sync.restore(0),
      Read: async () => await env.sync.read(),
      Write: async () => await env.sync.write(),
      EndManualSync: async () => await env.sync.endManualSync()
    }[type]()
    expect(env.asked.map(({origin}) => origin.type)).toStrictEqual([type])
    env.sync.onWinClosing()
    await env.answer(-1, true)
    expect(env.urls()).toContain('https://d/')
    expect(env.file.text).toContain('https://d/')
  })

test('quit: a window closed with others left open leaves the file 2 s later', async () => {
  const text = tabs`
    https://a/ A

    https://b/ B
    `
  const env = new Env(text, text)
  await env.sync.readFromFile('Force')
  await closeWin(env)
  // Chromium focuses the next.
  await env.sync.onFocusChanged(env.browser.wins[0]!.id)
  await Bun.sleep(winCloseHoldMillis - 500)
  expect(env.file.text).toBe(text)
  await Bun.sleep(600)
  expect(env.file.text).toBe('https://b/ B\n')
})

test('quit: Open File… allowing access again just after a window closed reads the file once the rest stay open, and only once', async () => {
  const env = new Env('https://a/ A\n', 'https://a/ A\n')
  await env.sync.readFromFile('Force')
  env.file.access = false
  await env.sync.readFromFile('IfChanged')
  expect(env.problems()).toStrictEqual([lostAccess])
  env.file.access = true
  const edited = tabs`
    https://a/ A
    https://b/ B
    `
  env.file.edit(edited, Date.now() + 1_000)
  env.sync.onWinClosing()
  await env.sync.regranted()
  expect(env.urls()).toStrictEqual(['https://a/'])
  await Bun.sleep(winCloseHoldMillis + 100)
  expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
  // the next change leaves a save for your return, as ever.
  env.file.edit(`${edited}https://exa\n`, Date.now() + 2_000)
  await openTab(env, 'https://mine/')
  expect(env.urls()).toStrictEqual([
    'https://a/',
    'https://b/',
    'https://mine/'
  ])
})

test('quit: turning on the setting for file: tabs just after a window closed opens the line, once the rest stay open', async () => {
  const env = await refuseFileURLs()
  env.file.edit('https://a/ A\nfile:///x\n', Date.now() + 1_000)
  await env.sync.readFromFile('IfChanged')
  expect(env.local.get('paused')).toBe(true)
  // which reloads the extension.
  env.browser.allowsFileURLs = true
  const worker = env.restartWorker()
  worker.onWinClosing()
  await worker.resume()
  expect(env.urls()).toStrictEqual(['https://a/'])
  await Bun.sleep(winCloseHoldMillis + 100)
  expect(env.urls()).toStrictEqual(['https://a/', 'file:///x'])
  expect(env.problems()).toStrictEqual([])
})

test('quit: in manual sync, Open File… allowing access again just after a window closed clears the error, once the rest stay open', async () => {
  const env = await newManualSyncEnv('https://a/ A\n')
  env.file.access = false
  await env.startBrowser()
  expect(env.problems()).toStrictEqual([lostAccess])
  env.file.access = true
  env.sync.onWinClosing()
  await env.sync.regranted()
  await Bun.sleep(winCloseHoldMillis + 100)
  expect(env.problems()).toStrictEqual([])
})

for (const state of ['Edited', 'Gone', 'Paused', 'NoAccess', 'Late'] as const)
  test(
    `last window: closing it while the file is ${state} keeps the file, and ` +
      `the next window ${state === 'Edited' || state === 'Gone' ? 'opens its tabs' : 'is written'}`,
    async () => {
      const text = tabs`
        https://a/ A
        https://b/ B
        `
      const env = new Env(text, text)
      await env.sync.readFromFile('Force')
      if (state === 'Edited' || state === 'Gone')
        env.file.edit(`${text}https://c/ C\n`, Date.now() + 1_000)
      if (state === 'Paused') {
        env.file.edit('work\n', Date.now() + 1_000)
        await env.sync.readFromFile('IfChanged')
      }
      env.file.access = state !== 'NoAccess'
      // eg on a drive unplugged after the edit.
      env.file.gone = state === 'Gone'
      await closeWins(env)
      // an event reported after the write, eg the window's after its tabs'.
      if (state === 'Late') await closeWins(env)
      expect(env.urls()).toStrictEqual([])
      expect(env.file.writes).toBe(0)
      env.file.access = true
      env.file.gone = false
      await openWin(env, env.sync, 'https://new/')
      if (state === 'Paused') env.file.edit(text, Date.now() + 2_000)
      await env.sync.readFromFile('Force')
      const want = {
        Edited: ['https://a/', 'https://b/', 'https://c/'],
        Gone: ['https://a/', 'https://b/', 'https://c/'],
        // the error undone, so the file is as last synced.
        Paused: ['https://new/'],
        NoAccess: ['https://new/'],
        Late: ['https://new/']
      }[state]
      expect(env.urls()).toStrictEqual(want)
      expect(readURLs(env.file.text)).toStrictEqual(want)
    }
  )

test('last window: closing it while paused, with the worker stopped, keeps its lines once the file is fixed', async () => {
  const text = tabs`
    https://a/ A
    https://b/ B
    `
  const env = new Env(text, text)
  await env.sync.readFromFile('Force')
  env.file.edit(`${text}work\n`, Date.now() + 1_000)
  await env.sync.readFromFile('IfChanged')
  await env.browser.closeTabs(tabIDs(env))
  const worker = env.restartWorker()
  await worker.resume()
  await openWin(env, worker, 'https://new/')
  const fixed = `${text}https://c/ C\n`
  env.file.edit(fixed, Date.now() + 2_000)
  await worker.onFocusChanged(env.browser.wins[0]!.id)
  expect(env.file.text).toBe(fixed)
  expect(env.urls()).toStrictEqual(['https://a/', 'https://b/', 'https://c/'])
})

test('last window: closing it leaves nothing to write', async () => {
  const env = new Env('https://a/ A\n', 'https://a/ A\n')
  await env.sync.readFromFile('Force')
  await closeWins(env)
  expect(env.file.writes).toBe(0)
  const gets = env.store.gets
  // any timer left would read the store.
  await Bun.sleep(maxWaitMillis + 100)
  expect(env.store.gets).toBe(gets)
})

test('last window: a window opened while its close is handled is still written', async () => {
  const text = tabs`
    https://a/ A
    https://b/ B
    `
  const env = new Env(text, text)
  await env.sync.readFromFile('Force')
  const querySnap = env.browser.querySnap.bind(env.browser)
  env.browser.querySnap = async () => {
    const snap = await querySnap()
    if (!snap.wins.length) {
      env.browser.querySnap = querySnap
      await env.browser.createWin({url: 'https://new/'})
      await env.sync.onBrowserEvent()
    }
    return snap
  }
  await closeWins(env)
  expect(env.file.text).toBe(text)
  // by its own timer.
  await Bun.sleep(maxWaitMillis + 300)
  expect(env.urls()).toStrictEqual(['https://new/'])
  expect(readURLs(env.file.text)).toStrictEqual(['https://new/'])
})

test('last window: a reload with none open opens none, and the next is written', async () => {
  const text = tabs`
    https://a/ A
    https://b/ B
    `
  const env = new Env(text, text)
  await env.sync.readFromFile('Force')
  // the reload's worker is the first to see it closed.
  await env.browser.closeTabs(tabIDs(env))
  await env.reload()
  expect(env.urls()).toStrictEqual([])
  expect(env.file.text).toBe(text)
  await openWin(env, env.sync, 'https://new/')
  expect(env.urls()).toStrictEqual(['https://new/'])
  expect(readURLs(env.file.text)).toStrictEqual(['https://new/'])
})

test('last window: an edit read with none open is applied whole', async () => {
  const env = new Env('https://a/ A\n', 'https://a/ A\n')
  await env.sync.readFromFile('Force')
  env.file.edit(
    tabs`
      https://a/ A
      https://b/ B
      `,
    Date.now() + 1_000
  )
  await env.browser.closeTabs([env.browser.wins[0]!.tabs[0]!.id])
  // a popup gaining focus reads it before the close is handled.
  await env.sync.readFromFile('IfChanged')
  expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
})

for (const row of [
  {name: 'no synced tab or window open', tabs: [1, 2], wins: [7], want: true},
  {name: 'a synced tab open', tabs: [1, 3], wins: [7], want: false},
  {name: 'a synced window open', tabs: [1, 2], wins: [8], want: false},
  {name: 'nothing synced', tabs: [], wins: [], want: false}
])
  test(`isNewBrowser(): ${row.name}`, async () => {
    const browser = FakeBrowser.of('https://a/ A\n')
    browser.wins[0]!.id = 8
    browser.wins[0]!.tabs[0]!.id = 3
    expect(
      isNewBrowser(
        {
          urlsByTabID: new Map(row.tabs.map(id => [id, 'https://a/'])),
          gapsByWinID: new Map(row.wins.map(id => [id, []]))
        },
        await browser.querySnap()
      )
    ).toBe(row.want)
  })

test(
  'resume: a worker stopped mid-write writes the browser change again, ' +
    'rather than reverting it',
  async () => {
    const env = new Env('https://a/ A\n', 'https://a/ A\n')
    await env.sync.readFromFile('Force')
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://b/')
    await env.sync.onBrowserEvent()
    // the worker stopped inside flush(), before the write.
    const worker = env.restartWorker()
    await worker.resume()
    expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
    expect(env.file.text).toBe(tabs`
      https://a/ A
      https://b/
      `)
  }
)

test('resume: a browser change no worker heard of is written', async () => {
  const env = new Env('https://a/ A\n', 'https://a/ A\n')
  await env.sync.readFromFile('Force')
  await env.browser.createTab(env.browser.wins[0]!.id, 'https://b/')
  await env.restartWorker().resume()
  expect(env.file.text).toBe(tabs`
    https://a/ A
    https://b/
    `)
})

for (const row of [
  {name: 'long past due', stoppedMillis: 30_000},
  {name: 'not due yet', stoppedMillis: 200}
])
  test(`resume: a change a stopped worker left, ${row.name}, is written once`, async () => {
    const env = new Env('https://a/ A\n', 'https://a/ A\n')
    await env.sync.readFromFile('Force')
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://b/')
    await env.sync.onBrowserEvent()
    const worker = env.restartWorker()
    setSystemTime(Date.now() + row.stoppedMillis)
    try {
      await worker.resume()
    } finally {
      setSystemTime()
    }
    expect(env.file.text).toBe(tabs`
      https://a/ A
      https://b/
      `)
    expect(env.file.writes).toBe(1)
  })

test(
  'resume: a comment stays with its tab when the tab navigated while no ' +
    'worker ran',
  async () => {
    const env = new Env(
      'https://a/ A\n',
      tabs`
        https://a/ A
          note
        `
    )
    await env.sync.readFromFile('Force')
    const tab = env.browser.wins[0]!.tabs[0]!
    tab.url = 'https://a2/'
    // the navigation's event wakes a new worker.
    const worker = env.restartWorker()
    // normalized, as the snapshot's URLs are.
    await worker.onTabURL(tab.id, 'https://a2')
    await worker.resume()
    await worker.onBrowserEvent()
    await worker.flush()
    expect(env.file.text).toBe(tabs`
      https://a2/ A
        note
      `)
  }
)

test(
  'resume: a tab ID now on another URL with no event for it, as after ' +
    're-enabling the extension past a browser restart, loses its comment',
  async () => {
    const env = new Env(
      'https://a/ A\n',
      tabs`
        https://a/ A
          note
        `
    )
    await env.sync.readFromFile('Force')
    // the restarted browser gave the old tab's ID to an unrelated tab.
    env.browser.wins[0]!.tabs[0]!.url = 'https://z/'
    const worker = env.restartWorker()
    await worker.resume()
    await worker.onBrowserEvent()
    await worker.flush()
    expect(env.file.text).toBe('https://z/ A\n')
  }
)

test(
  'storage: cleared extension data never writes the browser over the file, ' +
    'and picking the file again reads it as a first apply',
  async () => {
    const text = tabs`
      https://a/ A
      https://b/ B
      `
    const env = new Env(text, text)
    await env.sync.readFromFile('Force')
    // the user clears the extension's data: the handle, stamp, and session go.
    env.local.clear()
    env.session.clear()
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://x/')
    await env.sync.onBrowserEvent()
    await env.sync.flush()
    await env.sync.onFocusChanged(noWinID)
    expect(env.file.text).toBe(text)
    // Open File… on the same file.
    env.local.set('handle', 'picked')
    await env.sync.switchFile()
    expect(env.file.text).toBe(text)
    expect(env.asked.at(-1)?.origin.type).toBe('FirstApply')
    await env.answer(-1, true)
    expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
  }
)

test(
  'storage: a file moved or deleted is never written or unlinked; the ' +
    'problem shows, and syncing resumes once the file is back',
  async () => {
    const text = 'https://a/ A\n'
    const env = new Env(text, text)
    await env.sync.readFromFile('Force')
    env.file.gone = true
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://x/')
    await env.sync.onBrowserEvent()
    await rejection(env.sync.flush())
    await env.sync.onFocusChanged(env.browser.wins[0]!.id)
    expect(env.file.writes).toBe(0)
    expect(env.local.has('handle')).toBe(true)
    expect(env.problems().length).toBeGreaterThan(0)
    env.file.gone = false
    await env.sync.flush()
    expect(env.file.text).toBe(tabs`
      https://a/ A
      https://x/
      `)
  }
)

test(
  'resume: a restarted worker already syncing reads the file once, not ' +
    'again for the stopped one',
  async () => {
    const tabs = Array.from({length: 12}, (_, i) => `https://t${i}/ T\n`).join(
      ''
    )
    const env = new Env(tabs, tabs, 'Confirm')
    await env.sync.readFromFile('Force')
    env.file.edit('https://t0/ T\n', Date.now() + 1)
    await env.sync.readFromFile('IfChanged')
    expect(env.asked.length).toBe(1)
    const worker = env.restartWorker()
    const focused = worker.onFocusChanged(env.browser.wins[0]!.id)
    await worker.resume()
    await focused
    expect(env.asked.length).toBe(2)
  }
)

test('Lock: a failed run never skips the run queued after it', async () => {
  const lock = new Lock()
  const ran: string[] = []
  const failed = lock.run(async () => {
    await Promise.resolve()
    throw Error('quota')
  })
  const next = lock.run(async () => {
    await Promise.resolve()
    ran.push('next')
  })
  expect(await rejection(failed)).toStrictEqual(Error('quota'))
  await next
  expect(ran).toStrictEqual(['next'])
})

const origins = {
  edit: {type: 'Edit', filename: 'a.tabs'},
  firstApply: {type: 'FirstApply', filename: 'a.tabs'},
  read: {type: 'Read', filename: 'a.tabs'},
  endManualSync: {type: 'EndManualSync', filename: 'a.tabs'},
  write: {type: 'Write', filename: 'a.tabs', backsUp: true},
  clear: {type: 'ClearBackups', count: 1},
  newerClear: {type: 'ClearBackups', count: 2},
  restore: newRestore(1),
  otherRestore: newRestore(2)
} as const satisfies {readonly [name: string]: ConfirmOrigin}

for (const [next, waiting, want] of [
  // a button's never replaces a file's question, or another button's.
  ['clear', 'edit', false],
  ['restore', 'edit', false],
  ['read', 'edit', false],
  ['endManualSync', 'edit', false],
  ['write', 'edit', false],
  ['clear', 'firstApply', false],
  ['restore', 'firstApply', false],
  ['read', 'firstApply', false],
  ['endManualSync', 'firstApply', false],
  ['write', 'firstApply', false],
  ['clear', 'restore', false],
  ['restore', 'clear', false],
  ['otherRestore', 'restore', false],
  ['write', 'read', false],
  ['read', 'write', false],
  ['endManualSync', 'read', false],
  // a newer version of the same question does.
  ['edit', 'edit', true],
  ['firstApply', 'firstApply', true],
  ['newerClear', 'clear', true],
  ['restore', 'restore', true],
  ['read', 'read', true],
  ['write', 'write', true],
  ['endManualSync', 'endManualSync', true],
  // a file's takes over a button's.
  ['edit', 'clear', true],
  ['edit', 'restore', true],
  ['edit', 'write', true],
  ['edit', 'read', true],
  ['edit', 'endManualSync', true],
  ['firstApply', 'clear', true],
  ['firstApply', 'restore', true]
] as const)
  test(`replaces(): ${next} ${want ? 'replaces' : 'leaves'} a waiting ${waiting}`, () =>
    expect(replaces(origins[next], origins[waiting])).toBe(want))

for (const button of ['Clear Backups…', 'Restore…'] as const)
  test(
    `confirm: ${button} while a browser start's question waits shows that ` +
      'question, and the file is never overwritten',
    async () => {
      const {env, worker, text} = await startNearlyEmpty()
      await worker.start('Startup', Promise.resolve())
      if (button === 'Restore…') await worker.restore(0)
      else await worker.clearBackups()
      expect(env.asked.map(asked => asked.origin.type)).toStrictEqual([
        'Edit',
        'Edit'
      ])
      expect(env.prompts).toStrictEqual(['Open', 'Focus'])
      await worker.onBrowserEvent()
      await worker.flush()
      expect(env.file.text).toBe(text)
      // Cancel on what the prompt shows now, as when the bug overwrote it.
      await worker.answer(confirmScope(env.asked.at(-1)!), false)
      await worker.onBrowserEvent()
      await worker.flush()
      expect(env.file.text).toBe(text)
      expect(env.backups).toStrictEqual(['https://old/ Old\n'])
    }
  )

for (const prompt of ['Open', 'Closed'] as const)
  test(
    "confirm: a browser start's question takes over a waiting Clear " +
      `Backups…, its window ${prompt.toLowerCase()}, and the file is never overwritten`,
    async () => {
      const {env, worker, text} = await startNearlyEmpty()
      await worker.clearBackups()
      // the X, before its event lands.
      if (prompt === 'Closed') env.closePrompt()
      await worker.start('Startup', Promise.resolve())
      expect(env.prompts).toStrictEqual([
        'Open',
        prompt === 'Open' ? 'Focus' : 'Open'
      ])
      expect(env.session.get('pendingConfirm')).toMatchObject({
        origin: {type: 'Edit'}
      })
      await worker.onBrowserEvent()
      await worker.flush()
      expect(env.file.text).toBe(text)
      expect(env.backups).toStrictEqual(['https://old/ Old\n'])
      await worker.answer(confirmScope(env.asked.at(-1)!), true)
      expect(env.urls()).toHaveLength(12)
    }
  )

test('confirm: a newer edit still updates the waiting question', async () => {
  const tabs = Array.from({length: 13}, (_, i) => `https://t${i}/ T\n`)
  const env = new Env(tabs.join(''), tabs.join(''), 'Confirm')
  await env.sync.readFromFile('Force')
  for (const kept of [2, 1]) {
    env.file.edit(tabs.slice(0, kept).join(''), Date.now() + 10_000 / kept)
    await env.sync.readFromFile('IfChanged')
  }
  expect(env.asked.map(asked => asked.closing?.tabs)).toStrictEqual([11, 12])
})

test("showQuestion(): brings the waiting question's window forward", async () => {
  const env = await askToClear()
  await env.sync.showQuestion()
  expect(env.prompts).toStrictEqual(['Open', 'Focus'])
})

test(
  'showQuestion(): opens another window when it is gone, and its X still ' +
    'cancels',
  async () => {
    const env = await askToClear()
    env.closePrompt()
    await env.sync.showQuestion()
    expect(env.prompts).toStrictEqual(['Open', 'Open'])
    expect(env.session.has('pendingConfirm')).toBe(true)
    expect(await env.removePrompt()).toBe(true)
    expect(env.session.has('pendingConfirm')).toBe(false)
  }
)

test('showQuestion(): with none waiting, only has pages catch up', async () => {
  const env = await askToClear()
  env.pagesWait = true
  env.session.clear()
  await env.sync.showQuestion()
  expect(env.prompts).toStrictEqual(['Open'])
  expect(env.pagesWait).toBe(false)
})

test("confirm: the prompt window's X has pages read that none waits", async () => {
  const env = await askToClear()
  env.pagesWait = true
  await env.removePrompt()
  expect(env.pagesWait).toBe(false)
})

for (const row of [
  {name: 'a Restore', newEnv: newRestoreEnv},
  {
    name: 'an edit',
    newEnv: async () => {
      const text = tabs`
        https://a/ A

        https://b/ B
        `
      const env = new Env(text, 'https://a/ A\n', 'Confirm')
      await env.sync.readFromFile('Force')
      return env
    }
  }
])
  test(`confirm: Apply on ${row.name} that asks again, as a tab opened since, keeps the prompt window open`, async () => {
    const env = await row.newEnv()
    await env.browser.createTab(env.browser.wins.at(-1)!.id, 'https://new/')
    await env.answer(-1, true)
    expect(listText(env.asked.at(-1)!.lines)).toContain('https://new/')
    expect(env.prompts).toStrictEqual(['Open', 'Focus'])
    // nor does a page changing its title bring it forward again.
    env.browser.wins[0]!.tabs[0]!.title = 'New'
    await env.sync.onBrowserEvent()
    await env.sync.flush()
    expect(env.prompts).toStrictEqual(['Open', 'Focus'])
  })

test(
  'start: pages restored with the browser read that no question waits, even ' +
    'with no file linked',
  async () => {
    const env = await askToClear()
    env.local.delete('handle')
    env.pagesWait = true
    await env.startBrowser()
    expect(env.pagesWait).toBe(false)
  }
)

test("fileAskHash(): only a file-side question holds the file's version", () => {
  const ask = (type: 'Edit' | 'FirstApply' | 'Write'): Confirmation =>
    ({hash: 'h', origin: {type}}) as Confirmation
  expect(fileAskHash(ask('Edit'))).toBe('h')
  expect(fileAskHash(ask('FirstApply'))).toBe('h')
  expect(fileAskHash(ask('Write'))).toBeUndefined()
  expect(fileAskHash(undefined)).toBeUndefined()
})

test(
  'isApproved(): an answer covers the same text closing only the tabs it ' +
    'listed',
  () => {
    const approval = {hash: 'h', closingTabIDs: [1, 2]}
    const closing = (...ids: number[]): Closing =>
      ({tabs: ids.map(id => ({id})), wins: []}) as unknown as Closing
    expect(isApproved(approval, 'h', closing(1, 2))).toBe(true)
    expect(isApproved(approval, 'h', closing(1))).toBe(true)
    // a tab opened since the question.
    expect(isApproved(approval, 'h', closing(1, 3))).toBe(false)
    expect(isApproved(approval, 'other', closing(1))).toBe(false)
    expect(isApproved(undefined, 'h', closing())).toBe(false)
  }
)

test(
  'needsRecheck(): a read that parses but would close tabs waits for the ' +
    'file to hold still, as one that fails does',
  async () => {
    const snap = await FakeBrowser.of(
      tabs`
        https://a/ A
        https://b/ B
        `
    ).querySnap()
    // half-written: b's line hasn't landed yet.
    expect(needsRecheck(parse('https://a/ A\n'), snap)).toBe(true)
    expect(
      needsRecheck(
        parse(tabs`
          https://a/ A
          work
          `),
        snap
      )
    ).toBe(true)
    expect(
      needsRecheck(
        parse(tabs`
          https://a/ A
          https://b/ B
          `),
        snap
      )
    ).toBe(false)
    expect(
      needsRecheck(
        parse(tabs`
          https://a/ A
          https://b/ B
          https://c/
          `),
        snap
      )
    ).toBe(false)
  }
)

for (const row of [
  {name: 'mid-write is redone as a write', opens: true, edits: false},
  {name: 'while applying an edit finishes it', opens: true, edits: true},
  {name: 'before applying an edit reads it', opens: false, edits: true}
])
  test(`resume: a stop ${row.name}, not reverted`, async () => {
    const env = new Env('https://a/ A\n', 'https://a/ A\n')
    await env.sync.readFromFile('Force')
    if (row.opens) {
      await env.browser.createTab(env.browser.wins[0]!.id, 'https://b/')
      await env.sync.onBrowserEvent()
    }
    if (row.edits) {
      env.file.edit(`${env.file.text}https://c/ C\n`, Date.now() + 1_000)
      if (row.opens)
        await stopWhileApplying(
          env,
          async () => await env.sync.readFromFile('IfChanged')
        )
    }
    const worker = env.restartWorker()
    await worker.resume()
    // the new worker's first poll.
    await worker.checkFile(env.file)
    const want = ['https://a/']
    // a file cut short is taken whole, and the browser backed up.
    if (row.opens && !row.edits) want.push('https://b/')
    if (row.edits) want.push('https://c/')
    expect(env.urls()).toStrictEqual(want)
    expect(readURLs(env.file.text)).toStrictEqual(want)
    if (row.opens && row.edits)
      expect(env.backups.at(-1)).toContain('https://b/')
  })

test(
  'lostAccessStatus(): lost file access is a problem, so the badge shows ' +
    'syncing stopped',
  () => {
    const stat = lostAccessStatus(
      'linear.tabs',
      {
        filename: 'linear.tabs',
        lastSyncAt: 5,
        problems: [{type: 'Failure', msg: 'old'}]
      },
      false
    )
    expect(stat.filename).toBeUndefined()
    expect(stat.lastSyncAt).toBe(5)
    expect(badgeText(stat)).toBe('1')
  }
)

test(
  'unlinkFile(): Unlink File forgets the file with no badge, keeping the ' +
    'file, backups, and settings',
  async () => {
    const env = new Env(
      'https://a/ A\n',
      tabs`
        https://a/ A
        work
        `
    )
    await env.sync.readFromFile('Force')
    expect(badgeText(env.status()!)).toBe('1') // a parse error.
    env.backups.push('https://old/ Old\n')
    env.local.set('manualSyncOnly', false)
    await env.sync.unlinkFile()
    expect(env.local.has('handle')).toBe(false)
    expect(env.status()).toStrictEqual({
      filename: undefined,
      lastSyncAt: undefined,
      problems: []
    })
    expect(badgeText(env.status()!)).toBe('')
    expect(env.backups).toStrictEqual(['https://old/ Old\n'])
    expect(env.local.get('dontAskBigApplies')).toBe(true)
    expect(env.local.has('manualSyncOnly')).toBe(true)
    expect(env.file.text).toBe(tabs`
      https://a/ A
      work
      `)
    expect(env.local.get('paused')).toBeUndefined()
  }
)

test(
  "unlinkFile(): storage after Unlink File is a fresh install's, plus " +
    'backups and settings',
  async () => {
    const tabs = Array.from({length: 12}, (_, i) => `https://t${i}/ T\n`).join(
      ''
    )
    const env = new Env(tabs, tabs, 'Confirm')
    env.local.set('disableBackups', false)
    env.local.set('manualSyncOnly', false)
    await env.sync.readFromFile('Force')
    // touch everything: a write, a pending question, a pending change.
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://x/')
    await env.sync.onBrowserEvent()
    await env.sync.flush()
    env.file.edit('https://t0/ T\n', Date.now() + 1_000)
    await env.sync.readFromFile('IfChanged')
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://y/')
    await env.sync.onBrowserEvent()
    const settings = new Map(
      [...env.local].filter(([key]) =>
        ['dontAskBigApplies', 'disableBackups', 'manualSyncOnly'].includes(key)
      )
    )
    const backups = [...env.backups]
    expect(backups.length).toBeGreaterThan(0)
    expect(env.session.size).toBeGreaterThan(0)
    await env.sync.unlinkFile()
    // a fresh install stores only the settings it's given, and no session.
    expect(env.local).toStrictEqual(settings)
    expect(env.session).toStrictEqual(new Map())
    expect(env.backups).toStrictEqual(backups)
    // the badge clears.
    expect(badgeText(env.status()!)).toBe('')
  }
)

test(
  'merge: a tab closed in the browser but commented in the file reopens, ' +
    "and the browser's side goes to a backup",
  async () => {
    const text = tabs`
      https://a/ A
      https://b/ B
      `
    const env = new Env(text, text)
    await env.sync.readFromFile('Force')
    expect(env.local.get('rawBase')).toBe(text)
    await env.browser.closeTabs([env.browser.wins[0]!.tabs[1]!.id])
    await env.sync.onBrowserEvent()
    env.file.edit(
      tabs`
        https://a/ A
        https://b/ B
          ask Jill.
        `,
      Date.now() + 1
    )
    await env.sync.onFocusChanged(env.browser.wins[0]!.id)
    expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
    expect(env.file.text).toBe(tabs`
      https://a/ A
      https://b/ B
        ask Jill.
      `)
    expect(env.backups).toContain('https://a/ A\n')
    expect(env.local.get('rawBase')).toBe(env.file.text)
  }
)

test('merge: a title the file edited stays while the tab has none', async () => {
  const text = tabs`
    https://a/ A
    https://b/ B
    `
  const env = new Env(text, text)
  await env.sync.readFromFile('Force')
  env.browser.wins[0]!.tabs[1]!.title = ''
  await env.sync.onBrowserEvent()
  env.file.edit(
    tabs`
      https://a/ A
      https://b/ my B
      `,
    Date.now() + 1
  )
  await env.sync.onFocusChanged(env.browser.wins[0]!.id)
  expect(env.file.text).toBe(tabs`
    https://a/ A
    https://b/ my B
    `)
  expect(env.backups).toStrictEqual([])
})

test("merge: a title the file edited wins without a backup of the browser's", async () => {
  const text = tabs`
    https://a/ A
    https://b/ B
    `
  const env = new Env(text, text)
  await env.sync.readFromFile('Force')
  env.browser.wins[0]!.tabs[1]!.title = 'B, Renamed'
  await env.sync.onBrowserEvent()
  env.file.edit(
    tabs`
      https://a/ A
      https://b/ my B
      `,
    Date.now() + 1
  )
  await env.sync.onFocusChanged(env.browser.wins[0]!.id)
  expect(env.backups).not.toContain(tabs`
    https://a/ A
    https://b/ B, Renamed
    `)
})

test('merge: a tab that goes to another page while the file is edited keeps its comments', async () => {
  const text = tabs`
    https://a/ A
      note
    https://b/ B
    `
  const env = new Env(text, text)
  await env.sync.readFromFile('Force')
  const win = env.browser.wins[0]!
  const [tab] = win.tabs
  tab!.url = 'https://a/2'
  tab!.title = 'A2'
  await env.sync.onTabURL(tab!.id, tab!.url)
  await env.sync.onBrowserEvent()
  env.file.edit(
    tabs`
      https://a/ A
        note
      https://b/ B
      https://c/ C
      `,
    Date.now() + 1_000
  )
  await env.sync.onFocusChanged(win.id)
  expect(env.file.text).toBe(tabs`
    https://a/2 A2
      note
    https://b/ B
    https://c/ C
    `)
  expect(win.tabs[0]!.id).toBe(tab!.id)
  expect(env.browser.closed).toStrictEqual([])
})

for (const row of [
  {
    name: 'Windows line endings',
    text: tabs`
      https://a/ A␍
      work␍
        https://b/ B␍
      `,
    edited: tabs`
      https://a/ A␍
      work␍
        https://b/ B␍
          note␍
      `,
    want: tabs`
      https://a/ A␍
      work␍
        https://b/ B␍
          note␍
      https://c/␍
      `
  },
  {
    name: 'tab indents',
    text: tabs`
      https://a/ A
      work
      ⇥https://b/ B
      `,
    edited: tabs`
      https://a/ A
      work
      ⇥https://b/ B
      ⇥⇥note
      `,
    want: tabs`
      https://a/ A
      work
      ⇥https://b/ B
      ⇥⇥note
      https://c/
      `
  }
])
  test(`merge: a file with ${row.name} keeps them`, async () => {
    const env = new Env(row.text, row.text)
    await env.sync.readFromFile('Force')
    const win = env.browser.wins[0]!
    await env.browser.createTab(win.id, 'https://c/')
    await env.sync.onBrowserEvent()
    env.file.edit(row.edited, Date.now() + 1_000)
    await env.sync.onFocusChanged(win.id)
    expect(env.file.text).toBe(row.want)
  })

test("merge: closing an unnamed group from both sides doesn't split its window", async () => {
  const text = tabs`
    https://a/ A

      https://b/ B
      https://c/ C
    https://d/ D
    `
  const env = new Env(text, text)
  await env.sync.readFromFile('Force')
  await env.browser.closeTabs([env.browser.wins[0]!.tabs[2]!.id])
  await env.sync.onBrowserEvent()
  env.file.edit(
    tabs`
      https://a/ A

        https://c/ C
      https://d/ D
      `,
    Date.now() + 1
  )
  await env.sync.onFocusChanged(env.browser.wins[0]!.id)
  expect(env.file.text).toBe(tabs`
    https://a/ A
    https://d/ D
    `)
  expect(env.browser.wins).toHaveLength(1)
})

test('merge: each side closing the other tab of a group closes both', async () => {
  const text = tabs`
    G
      https://a/ A
      https://b/ B
    https://c/ C
    `
  const env = new Env(text, text)
  await env.sync.readFromFile('Force')
  const win = env.browser.wins[0]!
  await env.browser.closeTabs([win.tabs[1]!.id])
  await env.browser.createTab(win.id, 'https://new/')
  await env.sync.onBrowserEvent()
  env.file.edit(
    tabs`
      G
        https://b/ B
      https://c/ C
      `,
    Date.now() + 1
  )
  await env.sync.onFocusChanged(win.id)
  // G has no tabs left, which wouldn't parse.
  expect(env.tabs()).toStrictEqual(['https://c/', 'https://new/'])
  expect(env.problems()).toStrictEqual([])
})

test("merge: switching files forgets the last file's base", async () => {
  const env = new Env('https://a/ A\n', 'https://a/ A\n')
  await env.sync.readFromFile('Force')
  env.file.edit('https://b/ B\n', Date.now() + 1)
  await env.sync.switchFile()
  expect(env.local.get('rawBase')).not.toBe('https://a/ A\n')
})

test(
  'merge: browser changes while a parse error pauses syncing are merged ' +
    'with the fix, not reverted',
  async () => {
    const env = new Env('https://a/ A\n', 'https://a/ A\n')
    await env.sync.readFromFile('Force')
    env.file.edit(
      tabs`
        https://a/ A
        work
        `,
      Date.now() + 1
    )
    await env.sync.onFocusChanged(env.browser.wins[0]!.id)
    expect(env.problems()).toStrictEqual(['Parse 2 E1 work'])
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://x/')
    await env.sync.onBrowserEvent()
    await env.sync.flush()
    env.file.edit(
      tabs`
        https://a/ A
        work
          https://c/ C
        `,
      Date.now() + 2
    )
    await env.sync.onFocusChanged(env.browser.wins[0]!.id)
    expect(env.problems()).toStrictEqual([])
    expect(env.tabs()).toStrictEqual([
      'https://a/',
      '[work] https://c/',
      'https://x/'
    ])
  }
)

test(
  'sync: tabs redirected as they open keep their place, group, and ' +
    'comments; the file takes the URLs they landed on, once, and holds',
  async () => {
    const env = new Env('https://a/ A\n', 'https://a/ A\n')
    await env.sync.readFromFile('Force')
    env.browser.redirects.set('https://r/', 'https://to/')
    const writes = env.file.writes
    env.file.edit(
      tabs`
        https://a/ A
        https://r/
          one
        work
          https://r/
            two



        https://r/
          three

        https://b/
        `,
      Date.now() + 1_000
    )
    await env.sync.readFromFile('IfChanged')
    const want = tabs`
      https://a/ A
      https://to/
        one
      work
        https://to/
          two



      https://to/
        three

      https://b/
      `
    expect(env.problems()).toStrictEqual([])
    expect(env.file.text).toBe(want)
    expect(env.file.writes).toBe(writes + 1)
    const ids = tabIDs(env)
    await env.sync.onBrowserEvent()
    await env.sync.flush()
    await env.sync.readFromFile('Force')
    await env.reload()
    await env.startBrowser()
    expect(tabIDs(env)).toStrictEqual(ids)
    expect(env.file.text).toBe(want)
    expect(env.file.writes).toBe(writes + 1)
  }
)

test(
  'sync: a tab redirected as it opens keeps its comments when another tab ' +
    'fails to open',
  async () => {
    const env = new Env('https://a/ A\n', 'https://a/ A\n')
    await env.sync.readFromFile('Force')
    env.browser.redirects.set('https://r/', 'https://to/')
    const createTab = env.browser.createTab.bind(env.browser)
    env.browser.createTab = async (winID, url) => {
      if (url === 'file:///x') throw Error('refused')
      return await createTab(winID, url)
    }
    env.file.edit(
      tabs`
        https://a/ A
        https://r/
          one
        file:///x
        `,
      Date.now() + 1_000
    )
    await env.sync.readFromFile('IfChanged')
    expect(env.urls()).toStrictEqual(['https://a/', 'https://to/'])
    // a worker restarted meanwhile knows the tab by the URL it landed on.
    await env.restartWorker().resume()
    env.file.edit(
      tabs`
        https://a/ A
        https://r/
          one
        `,
      Date.now() + 2_000
    )
    await env.sync.readFromFile('IfChanged')
    expect(env.urls()).toStrictEqual(['https://a/', 'https://to/'])
    expect(env.file.text).toBe(tabs`
      https://a/ A
      https://to/
        one
      `)
  }
)

test(
  'sync: a save landing while a redirected tab opens is applied without ' +
    'opening the tab again',
  async () => {
    const env = new Env('https://a/ A\n', 'https://a/ A\n')
    await env.sync.readFromFile('Force')
    env.browser.redirects.set('https://r/', 'https://to/')
    env.file.edit(
      tabs`
        https://a/ A
        https://r/
          one
        `,
      Date.now() + 1_000
    )
    env.file.editAfterRead(tabs`
      https://a/ A
      https://r/
        one
      https://b/
      `)
    await env.sync.readFromFile('IfChanged')
    expect(env.urls()).toStrictEqual([
      'https://a/',
      'https://to/',
      'https://b/'
    ])
    expect(env.file.text).toBe(tabs`
      https://a/ A
      https://to/
        one
      https://b/
      `)
  }
)

/**
 * an env that synced https://a/ and https://b/, then read an edit adding
 * https://c/ and https://bad/, which won't open. tries lists each URL opened or
 * refused. a tab opened by hand while the edit applies shows opened, if any.
 */
async function failTab(
  opened?: string
): Promise<{env: Env; tries: (string | undefined)[]}> {
  const text = tabs`
    https://a/ A
    https://b/ B
    `
  const env = new Env(text, text)
  await env.sync.readFromFile('Force')
  const tries: (string | undefined)[] = []
  const createTab = env.browser.createTab.bind(env.browser)
  env.browser.createTab = async (winID, url) => {
    tries.push(url)
    if (url !== 'https://bad/') return await createTab(winID, url)
    if (opened != null && tries.length === 1) await createTab(winID, opened)
    throw Error('refused')
  }
  env.file.edit(failedText, Date.now() + 1_000)
  await env.sync.readFromFile('IfChanged')
  return {env, tries}
}

const failedText: string = tabs`
  https://a/ A
  https://bad/ Bad
    note
  https://b/ B
  https://c/ C
  `

test("sync: a tab that can't open pauses until its line goes, then both sides merge", async () => {
  const {env, tries} = await failTab()
  expect(env.urls()).toStrictEqual(['https://a/', 'https://b/', 'https://c/'])
  const count = tries.length
  await env.browser.createTab(env.browser.wins[0]!.id, 'https://d/')
  await env.browser.closeTabs([env.browser.wins[0]!.tabs[1]!.id])
  await env.sync.onBrowserEvent()
  await env.sync.flush()
  // nor does a return or a new worker try it again.
  const winID = env.focusedWinID
  await env.focus(noWinID, 'Unreported')
  await env.focus(winID, 'Unreported')
  await env.restartWorker().resume()
  expect(tries.slice(count)).toStrictEqual(['https://d/'])
  expect(env.file.text).toBe(failedText)
  expect(env.problems()).toStrictEqual([
    'Failure CreateTab https://bad/: refused'
  ])
  env.file.edit(
    tabs`
      https://a/ A
      https://b/ B
      https://c/ C
      `,
    Date.now() + 2_000
  )
  await env.sync.readFromFile('IfChanged')
  expect(env.problems()).toStrictEqual([])
  expect(env.urls()).toStrictEqual(['https://a/', 'https://c/', 'https://d/'])
  expect(env.file.text).toBe(tabs`
    https://a/ A
    https://c/ C
    https://d/
    `)
})

test("sync: a tab that can't open isn't tried again every second", async () => {
  const {env, tries} = await failTab()
  const count = tries.length
  // a poll a second, with Chromium focused, each checking the file.
  for (let i = 0; i < 10; i++) await env.poll.tick()
  expect(tries).toHaveLength(count)
  expect(env.problems()).toHaveLength(1)
})

test("sync: an edit that keeps a line that can't open keeps it in the file, and tries it again", async () => {
  const {env, tries} = await failTab()
  const count = tries.length
  const text = failedText.replace('note', 'another note')
  env.file.edit(text, Date.now() + 2_000)
  await env.sync.readFromFile('IfChanged')
  expect(tries.slice(count)).toContain('https://bad/')
  expect(env.file.text).toBe(text)
  expect(env.problems()).toHaveLength(1)
})

test("sync: a tab opened while an edit fails is neither closed nor lost once it's resolved", async () => {
  const {env} = await failTab('https://mine/')
  expect(env.urls()).toContain('https://mine/')
  expect(env.file.text).toBe(failedText)
  env.file.edit(
    failedText.replace('https://bad/ Bad\n  note\n', ''),
    Date.now() + 2_000
  )
  await env.sync.readFromFile('IfChanged')
  expect(env.urls().toSorted()).toStrictEqual([
    'https://a/',
    'https://b/',
    'https://c/',
    'https://mine/'
  ])
  expect(env.file.text).toContain('https://mine/\n')
  expect(env.problems()).toStrictEqual([])
})

/**
 * an env whose browser changes, then reads an edit adding https://bad/, which
 * won't open, before that change is written.
 */
async function failTabAfter(
  change: (env: Readonly<Env>) => Promise<void> | void
): Promise<Env> {
  const env = new Env(unwrittenText, unwrittenText)
  await env.sync.readFromFile('Force')
  env.browser.redirects.set('https://r/', 'https://to/')
  const createTab = env.browser.createTab.bind(env.browser)
  env.browser.createTab = async (winID, url) => {
    if (url === 'https://bad/') throw Error('refused')
    return await createTab(winID, url)
  }
  await change(env)
  await env.sync.onBrowserEvent()
  env.file.edit(
    `${unwrittenText}https://bad/\nhttps://r/\n  new note\n`,
    Date.now() + 1_000
  )
  await env.sync.readFromFile('IfChanged')
  expect(env.problems()).toStrictEqual([
    'Failure CreateTab https://bad/: refused'
  ])
  return env
}

const unwrittenText: string = tabs`
  https://a/ A
    note
  https://b/ B
  G
    https://c/ C
    https://d/ D

  https://b/ B
  https://e/ E
  `

function findTab(env: Readonly<Env>, url: string): FakeTab {
  return env.browser.wins.flatMap(win => win.tabs).find(tab => tab.url === url)!
}

for (const {name, change, want} of [
  {
    name: 'opened',
    change: async (env: Readonly<Env>) => {
      await env.browser.createTab(env.browser.wins[0]!.id, 'https://mine/')
    },
    want: unwrittenText.replace('\n\n', '\nhttps://mine/\n\n')
  },
  {
    name: 'opened at an address the file already has',
    change: async (env: Readonly<Env>) => {
      await env.browser.createTab(env.browser.wins[0]!.id, 'https://b/')
    },
    want: unwrittenText.replace('\n\n', '\nhttps://b/\n\n')
  },
  {
    name: 'opened in a group',
    change: async (env: Readonly<Env>) => {
      const [win] = env.browser.wins
      const tabID = await env.browser.createTab(win!.id, 'https://mine/')
      await env.browser.group(
        [tabID],
        findTab(env, 'https://c/').groupID,
        win!.id
      )
    },
    want: unwrittenText.replace('\n\n', '\n  https://mine/\n\n')
  },
  {
    name: 'closed',
    change: async (env: Readonly<Env>) => {
      await env.browser.closeTabs([findTab(env, 'https://a/').id])
    },
    want: unwrittenText.replace('https://a/ A\n  note\n', '')
  },
  {
    name: 'sent to another address',
    change: (env: Readonly<Env>) => {
      Object.assign(findTab(env, 'https://a/'), {url: 'https://n/', title: 'N'})
    },
    want: unwrittenText.replace('https://a/ A', 'https://n/ N')
  },
  {
    name: 'moved to another window',
    change: async (env: Readonly<Env>) => {
      const {id} = findTab(env, 'https://a/')
      await env.browser.moveTab(id, env.browser.wins[1]!.id, 0)
    },
    want: unwrittenText
      .replace('https://a/ A\n  note\n', '')
      .replace('\n\n', '\n\nhttps://a/ A\n  note\n')
  }
])
  for (const restarts of [false, true])
    test(`sync: a tab ${name} just before an edit fails stays so once it's resolved${restarts ? ', by a new worker' : ''}`, async () => {
      const env = await failTabAfter(change)
      // the last worker's timer stops with it.
      if (restarts) await env.sync.flush()
      const sync = restarts ? env.restartWorker() : env.sync
      if (restarts) await sync.resume()
      const urls = env.urls()
      // another save that still can't open changes nothing either.
      env.file.edit(env.file.text, Date.now() + 2_000)
      await sync.readFromFile('IfChanged')
      expect(env.problems()).toHaveLength(1)
      expect(env.urls()).toStrictEqual(urls)
      env.file.edit(
        env.file.text.replace('https://bad/\n', ''),
        Date.now() + 3_000
      )
      await sync.readFromFile('IfChanged')
      expect(env.problems()).toStrictEqual([])
      expect(env.urls()).toStrictEqual(urls)
      expect(env.file.text).toBe(`${want}https://to/\n  new note\n`)
    })

test("sync: a conflict after an edit fails backs up the browser in the file's line endings, indent, and final newline", async () => {
  const text = ['https://a/ A', 'G', '\thttps://b/ B'].join('\r\n')
  const env = new Env(text, text)
  await env.sync.readFromFile('Force')
  // eslint-disable-next-line @typescript-eslint/require-await -- fakes an async API.
  env.browser.createTab = async () => {
    throw Error('refused')
  }
  env.file.edit(`https://bad/\r\n${text}`, Date.now() + 1_000)
  await env.sync.readFromFile('IfChanged')
  expect(env.problems()).toHaveLength(1)
  // both sides send the same tab elsewhere.
  Object.assign(findTab(env, 'https://b/'), {url: 'https://mine/', title: 'M'})
  env.file.edit(
    text.replace('https://b/ B', 'https://a/ A'),
    Date.now() + 2_000
  )
  await env.sync.readFromFile('IfChanged')
  expect(env.backups).toContain(text.replace('https://b/ B', 'https://mine/ M'))
})

test('sync: a tab opened just before a refused move stays open as the move finishes', async () => {
  const text = tabs`
    https://a/ A
    https://b/ B
    `
  const env = new Env(text, text)
  await env.sync.readFromFile('Force')
  const [win] = env.browser.wins
  await env.browser.createTab(win!.id, 'https://mine/')
  await env.sync.onBrowserEvent()
  const moveTab = env.browser.moveTab.bind(env.browser)
  // eslint-disable-next-line @typescript-eslint/require-await -- fakes an async API.
  env.browser.moveTab = async () => {
    throw Error('dragging')
  }
  const moved = tabs`
    https://b/ B
    https://a/ A
    `
  env.file.edit(moved, Date.now() + 1_000)
  // refused on two returns in a row.
  for (let i = 0; i < 2; i++) {
    await env.sync.onFocusChanged(noWinID)
    await env.sync.onFocusChanged(win!.id)
    expect(env.problems()).not.toStrictEqual([])
    expect(env.file.text).toBe(moved)
  }
  env.browser.moveTab = moveTab
  await env.sync.onFocusChanged(noWinID)
  await env.sync.onFocusChanged(win!.id)
  expect(env.problems()).toStrictEqual([])
  expect(env.urls()).toStrictEqual([
    'https://b/',
    'https://a/',
    'https://mine/'
  ])
  expect(env.file.text).toBe(`${moved}https://mine/\n`)
})

test("sync: a refused move pauses, isn't tried each second, and finishes on returning to Chromium", async () => {
  const text = tabs`
    https://a/ A
    https://b/ B
    `
  const env = new Env(text, text)
  await env.sync.readFromFile('Force')
  const moveTab = env.browser.moveTab.bind(env.browser)
  let tries = 0
  // eslint-disable-next-line @typescript-eslint/require-await -- fakes an async API.
  env.browser.moveTab = async () => {
    tries++
    throw Error('dragging')
  }
  const moved = tabs`
    https://b/ B
    https://a/ A
    `
  env.file.edit(moved, Date.now() + 1_000)
  await env.sync.readFromFile('IfChanged')
  const count = tries
  await openTab(env, 'https://c/')
  for (let i = 0; i < 3; i++) await env.poll.tick()
  expect(tries).toBe(count)
  expect(env.file.text).toBe(moved)
  expect(env.problems()).not.toStrictEqual([])
  env.browser.moveTab = moveTab
  const winID = env.focusedWinID
  await env.focus(noWinID, 'Unreported')
  await env.focus(winID, 'Unreported')
  expect(env.problems()).toStrictEqual([])
  expect(env.urls()).toStrictEqual(['https://b/', 'https://a/', 'https://c/'])
  expect(env.file.text).toBe(`${moved}https://c/\n`)
})

test("sync: a tab an edit couldn't close closes on returning to Chromium", async () => {
  const text = tabs`
    https://a/ A
    https://b/ B
    `
  const env = new Env(text, text)
  await env.sync.readFromFile('Force')
  const closeTabs = env.browser.closeTabs.bind(env.browser)
  // eslint-disable-next-line @typescript-eslint/require-await -- fakes an async API.
  env.browser.closeTabs = async () => {
    throw Error('dragging')
  }
  env.file.edit('https://a/ A\n', Date.now() + 1_000)
  await env.sync.readFromFile('IfChanged')
  expect(env.problems()).toHaveLength(1)
  env.browser.closeTabs = closeTabs
  const winID = env.focusedWinID
  await env.focus(noWinID, 'Unreported')
  await env.focus(winID, 'Unreported')
  expect(env.urls()).toStrictEqual(['https://a/'])
  expect(env.file.text).toBe('https://a/ A\n')
  expect(env.problems()).toStrictEqual([])
})

test("start: an edit that couldn't all apply is still an edit after a restart, so the file wins and tries again", async () => {
  const {env, tries} = await failTab()
  const count = tries.length
  await restartToNewTab(env)
  env.session.clear()
  await env.restartWorker().start('Startup', Promise.resolve())
  expect(tries.slice(count)).toContain('https://bad/')
  expect(env.file.text).toBe(failedText)
  expect(env.urls()).toStrictEqual(['https://a/', 'https://b/', 'https://c/'])
  expect(env.problems()).toStrictEqual([
    'Failure CreateTab https://bad/: refused'
  ])
})

test("start: returning to Chromium as it starts doesn't finish a paused edit before its restore settles", async () => {
  const text = tabs`
    https://a/ A
    https://b/ B
    `
  const env = new Env(text, text)
  await env.sync.readFromFile('Force')
  const closeTabs = env.browser.closeTabs.bind(env.browser)
  // eslint-disable-next-line @typescript-eslint/require-await -- fakes an async API.
  env.browser.closeTabs = async () => {
    throw Error('dragging')
  }
  env.file.edit('https://a/ A\n', Date.now() + 1_000)
  await env.sync.readFromFile('IfChanged')
  env.browser.closeTabs = closeTabs
  const worker = env.restartWorker(60_000)
  const cleared = Promise.withResolvers<void>()
  // returns first, then the start begins while its read holds the lock.
  const returned = worker.onFocusChanged(env.focusedWinID)
  void worker.start('Startup', cleared.promise)
  await returned
  expect(env.local.get('paused')).toBe(true)
  // nor does one during the settle, with the pause still left over.
  await worker.onFocusChanged(noWinID)
  await worker.onFocusChanged(env.focusedWinID)
  expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
  expect(env.file.text).toBe('https://a/ A\n')
})

test('sync: an edit that applied just as the last window closed is taken by the next', async () => {
  const env = new Env('https://a/ A\n', 'https://a/ A\n')
  await env.sync.readFromFile('Force')
  const text = tabs`
    https://a/ A
    https://b/ B
    `
  env.file.edit(text, Date.now() + 1_000)
  const createTab = env.browser.createTab.bind(env.browser)
  env.browser.createTab = async (winID, url) => {
    env.browser.createTab = createTab
    const tabID = await createTab(winID, url)
    env.browser.wins.length = 0
    return tabID
  }
  await env.sync.readFromFile('IfChanged')
  env.browser.add('https://t/ T\n', false)
  await env.sync.onBrowserEvent()
  await env.sync.flush()
  expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
  expect(env.file.text).toBe(text)
  expect(env.problems()).toStrictEqual([])
})

test("sync: closing the last window while an edit is paused doesn't leave syncing stuck", async () => {
  const {env, tries} = await failTab()
  const [win] = env.browser.wins.splice(0)
  await env.sync.onBrowserEvent()
  await env.sync.flush()
  expect(env.file.text).toBe(failedText)
  const count = tries.length
  env.browser.wins.push(win!)
  win!.tabs.splice(1)
  await env.sync.onBrowserEvent()
  await env.sync.flush()
  expect(tries.slice(count)).toContain('https://b/')
  expect(env.file.text).toBe(failedText)
  expect(env.problems()).toHaveLength(1)
})

test("sync: Read File… of a tab that can't open pauses nothing in manual sync", async () => {
  const env = await newManualSyncEnv('https://a/ A\n')
  // eslint-disable-next-line @typescript-eslint/require-await -- fakes an async API.
  env.browser.createTab = async () => {
    throw Error('refused')
  }
  env.file.edit(
    tabs`
      https://a/ A
      https://bad/
      `,
    Date.now() + 1_000
  )
  await env.sync.read()
  await env.answer(-1, true)
  expect(env.problems()).toStrictEqual([
    'Failure CreateTab https://bad/: refused'
  ])
  expect(env.local.get('paused')).toBeUndefined()
})

/** an env whose file: tabs can't open, synced with the file's https://a/. */
async function refuseFileURLs(): Promise<Env> {
  const env = new Env('https://a/ A\n', 'https://a/ A\n')
  env.browser.allowsFileURLs = false
  await env.sync.readFromFile('Force')
  return env
}

/** a browser change, and the write it leads to unless syncing is paused. */
async function openTab(env: Readonly<Env>, url: string): Promise<void> {
  await env.browser.createTab(env.browser.wins[0]!.id, url)
  await env.sync.onBrowserEvent()
  await env.sync.flush()
}

const refusedMsg: string =
  'Can\'t open file:///x until "Allow access to file URLs" is on. Turn it on ' +
  'with Open Extension Details, or remove the line.'

for (const [name, text] of [
  [
    'a tab',
    tabs`
      https://b/
      file:///x
      `
  ],
  [
    'a window',
    tabs`
      https://b/

      file:///x
      `
  ]
] as const)
  test(`sync: ${name} for a file: URL that can't open pauses, changing neither side`, async () => {
    const env = await refuseFileURLs()
    // the https: tab beside it waits too, so nothing half applies.
    env.file.edit(text, Date.now() + 1_000)
    await env.sync.readFromFile('IfChanged')
    expect(env.status()?.problems).toStrictEqual([
      {type: 'FileURL', msg: refusedMsg}
    ])
    expect(env.urls()).toStrictEqual(['https://a/'])
    await openTab(env, 'https://c/')
    expect(env.file.text).toBe(text)
    expect(env.status()?.problems).toHaveLength(1)
  })

test('sync: a file: tab already open syncs with the setting off', async () => {
  const env = await refuseFileURLs()
  await openTab(env, 'file:///x')
  expect(env.file.text).toBe(tabs`
    https://a/ A
    file:///x
    `)
  env.file.edit(
    tabs`
      file:///x
      https://a/ A
      `,
    Date.now() + 1_000
  )
  await env.sync.readFromFile('IfChanged')
  expect(env.status()?.problems).toStrictEqual([])
  expect(env.urls()).toStrictEqual(['file:///x', 'https://a/'])
})

test("sync: removing a file: line that can't open resumes, merging both sides", async () => {
  const env = await refuseFileURLs()
  env.file.edit(
    tabs`
      https://a/ A
      file:///x
      `,
    Date.now() + 1_000
  )
  await env.sync.readFromFile('IfChanged')
  await openTab(env, 'https://c/')
  env.file.edit(
    tabs`
      https://b/
      https://a/ A
      `,
    Date.now() + 2_000
  )
  await env.sync.readFromFile('IfChanged')
  expect(env.status()?.problems).toStrictEqual([])
  expect(env.urls()).toStrictEqual(['https://b/', 'https://a/', 'https://c/'])
  expect(env.file.text).toBe(tabs`
    https://b/
    https://a/ A
    https://c/
    `)
})

for (const session of ['kept', 'cleared'] as const)
  test(
    'sync: turning on the setting for file: tabs reloads with no start, then ' +
      `opens them and merges, session ${session}`,
    async () => {
      const env = await refuseFileURLs()
      env.file.edit(
        tabs`
          https://a/ A
          file:///x
          `,
        Date.now() + 1_000
      )
      await env.sync.readFromFile('IfChanged')
      if (session === 'cleared') env.session.clear()
      env.browser.allowsFileURLs = true
      const worker = env.restartWorker()
      // a browser change before resume() mustn't overwrite the file.
      await env.browser.createTab(env.browser.wins[0]!.id, 'https://c/')
      await worker.onBrowserEvent()
      await worker.flush()
      expect(env.file.text).toBe(tabs`
        https://a/ A
        file:///x
        `)
      await worker.resume()
      expect(env.status()?.problems).toStrictEqual([])
      expect(env.urls().toSorted()).toStrictEqual([
        'file:///x',
        'https://a/',
        'https://c/'
      ])
      expect(env.file.text).toContain('file:///x\n')
      expect(env.file.text).toContain('https://c/\n')
    }
  )

test('sync: a worker restart with the setting still off stays paused on a file: line', async () => {
  const env = await refuseFileURLs()
  env.file.edit(
    tabs`
      https://a/ A
      file:///x
      `,
    Date.now() + 1_000
  )
  await env.sync.readFromFile('IfChanged')
  await env.restartWorker().resume()
  await openTab(env, 'https://c/')
  expect(env.file.text).toBe(tabs`
    https://a/ A
    file:///x
    `)
  expect(env.status()?.problems).toStrictEqual([
    {type: 'FileURL', msg: refusedMsg}
  ])
})

test(
  "sync: turning on the setting for file: tabs, which can drop the file's " +
    'access too, opens them once Open File… regains it',
  async () => {
    const env = await refuseFileURLs()
    const text = tabs`
      https://a/ A
      file:///x
      `
    env.file.edit(text, Date.now() + 1_000)
    await env.sync.readFromFile('IfChanged')
    env.session.clear()
    env.browser.allowsFileURLs = true
    env.file.access = false
    const worker = env.restartWorker()
    await worker.resume()
    env.file.access = true
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://c/')
    await worker.onBrowserEvent()
    await worker.flush()
    expect(env.file.text).toBe(text)
    await worker.regranted()
    expect(env.urls()).toContain('file:///x')
    expect(env.urls()).toContain('https://c/')
    expect(env.status()?.problems).toStrictEqual([])
  }
)

test("sync: a browser start pauses on a file: line that can't open, and the setting resumes it", async () => {
  const env = await refuseFileURLs()
  const text = tabs`
    https://a/ A
    file:///x
    `
  env.file.edit(text, Date.now() + 1_000)
  // paused before the restart too, which marks the file read, not synced.
  await env.sync.readFromFile('IfChanged')
  env.browser.wins = []
  env.browser.add('chrome://newtab/\n', false)
  await env.startBrowser()
  expect(env.urls()).toStrictEqual(['chrome://newtab/'])
  expect(env.file.text).toBe(text)
  expect(env.status()?.problems).toStrictEqual([
    {type: 'FileURL', msg: refusedMsg}
  ])
  env.browser.allowsFileURLs = true
  await env.restartWorker().resume()
  expect(env.urls()).toStrictEqual(['https://a/', 'file:///x'])
  expect(env.status()?.problems).toStrictEqual([])
})

test("sync: Restore… of a backup with a file: line that can't open asks and changes nothing", async () => {
  const env = await refuseFileURLs()
  env.backups.push('file:///x\n')
  await env.sync.restore(0)
  expect(env.asked).toStrictEqual([])
  expect(env.file.text).toBe('https://a/ A\n')
  expect(env.urls()).toStrictEqual(['https://a/'])
  expect(env.backups).toStrictEqual(['file:///x\n'])
  expect(env.status()?.problems).toStrictEqual([
    {
      type: 'Failure',
      msg:
        "Can't restore the backup, since file:///x can't open until \"Allow " +
        'access to file URLs" is on. Turn it on with Open Extension Details, ' +
        'then restore again.'
    }
  ])
  // nothing paused, so syncing goes on.
  await openTab(env, 'https://c/')
  expect(env.file.text).toBe(tabs`
    https://a/ A
    https://c/
    `)
})

test("sync: Read File… with a file: line that can't open asks and changes nothing, until the setting is on", async () => {
  const env = await refuseFileURLs()
  env.local.set('manualSyncOnly', true)
  env.file.edit(
    tabs`
      https://b/
      file:///x
      `,
    Date.now() + 1_000
  )
  await env.sync.read()
  expect(env.asked).toStrictEqual([])
  expect(env.urls()).toStrictEqual(['https://a/'])
  expect(env.status()?.problems).toStrictEqual([
    {type: 'FileURL', msg: refusedMsg}
  ])
  env.browser.allowsFileURLs = true
  const worker = env.restartWorker()
  await worker.resume()
  // manual sync still waits for the button.
  expect(env.urls()).toStrictEqual(['https://a/'])
  expect(env.status()?.problems).toStrictEqual([])
  await worker.read()
  expect(env.asked).toHaveLength(1)
})

for (const row of [
  {
    name: 'opened stays open',
    change: async (env: Env) => {
      await env.browser.createTab(env.browser.wins[0]!.id, 'https://new/')
    },
    want: tabs`
      https://a/ A
      https://b/ B
      https://c/
      https://new/
      `
  },
  {
    name: 'closed stays closed',
    change: async (env: Env) =>
      await env.browser.closeTabs([env.browser.wins[0]!.tabs[1]!.id]),
    want: tabs`
      https://a/ A
      https://c/
      `
  },
  {
    name: 'sent to another page stays there',
    // fakes an async API.
    // eslint-disable-next-line @typescript-eslint/require-await
    change: async (env: Env) => {
      env.browser.wins[0]!.tabs[1]!.url = 'https://b/2'
    },
    want: tabs`
      https://a/ A
      https://b/2 B
      https://c/
      `
  }
])
  test(`sync: a tab ${row.name} when an edit is about to apply`, async () => {
    const text = tabs`
      https://a/ A
      https://b/ B
      `
    const env = new Env(text, text)
    await env.sync.readFromFile('Force')
    env.file.edit(`${text}https://c/\n`, Date.now() + 1_000)
    beforeApply(env, async () => await row.change(env))
    await env.sync.readFromFile('IfChanged')
    expect(env.file.text).toBe(row.want)
    expect(env.urls()).toStrictEqual(row.want.match(/^\S+/gm)!)
  })

test(
  'sync: a tab opened when an approved big edit is about to apply stays, and ' +
    "the edit isn't asked about again",
  async () => {
    const text = Array.from({length: 12}, (_, i) => `https://t${i}/ T\n`).join(
      ''
    )
    const env = new Env(text, text, 'Confirm')
    await env.sync.readFromFile('Force')
    env.file.edit('https://t0/ T\n', Date.now() + 1_000)
    await env.sync.readFromFile('IfChanged')
    beforeApply(env, async () => {
      await env.browser.createTab(env.browser.wins[0]!.id, 'https://new/')
    })
    await env.answer(-1, true)
    expect(env.asked.length).toBe(1)
    expect(env.urls()).toStrictEqual(['https://t0/', 'https://new/'])
  }
)

test(
  'sync: a tab opened when an approved Restore is about to apply is asked ' +
    'about, not closed',
  async () => {
    const env = await newRestoreEnv()
    beforeApply(env, async () => {
      await env.browser.createTab(env.browser.wins[0]!.id, 'https://new/')
    })
    await env.answer(-1, true)
    expect(env.asked.length).toBe(2)
    expect(listText(env.asked[1]!.lines)).toContain('-   https://new/')
    expect(env.urls()).toContain('https://new/')
  }
)

test(
  'sync: an edit still applies while a page keeps changing its URL, and the ' +
    'page keeps its newest',
  async () => {
    const text = tabs`
      https://a/ A
      https://b/ B
      `
    const env = new Env(text, text)
    await env.sync.readFromFile('Force')
    env.file.edit(`${text}https://c/\n`, Date.now() + 1_000)
    let reads = 0
    beforeApply(
      env,
      async () => {
        // fails rather than hangs if it never gives up.
        if (reads++ > 10) throw Error('read started over without end')
        env.browser.wins[0]!.tabs[1]!.url = `https://b/${reads}`
        await Promise.resolve()
      },
      'Always'
    )
    await env.sync.readFromFile('IfChanged')
    // the first and 3 more.
    expect(reads).toBe(4)
    expect(env.urls()).toStrictEqual([
      'https://a/',
      'https://b/4',
      'https://c/'
    ])
    expect(env.file.text).toBe(tabs`
      https://a/ A
      https://b/4 B
      https://c/
      `)
  }
)

test('sync: an edit closes a page that keeps changing its URL, or its line would come back', async () => {
  const text = tabs`
    https://a/ A
    https://b/ B
    `
  const env = new Env(text, text)
  await env.sync.readFromFile('Force')
  const tab = env.browser.wins[0]!.tabs[1]!
  env.file.edit('https://a/ A\n', Date.now() + 1_000)
  let count = 0
  beforeApply(
    env,
    async () => {
      tab.url = `https://b/${++count}`
      await Promise.resolve()
    },
    'Always'
  )
  await env.sync.readFromFile('IfChanged')
  expect(env.browser.closed).toStrictEqual([tab.id])
  expect(env.file.text).toBe('https://a/ A\n')
})

test('sync: a save in pieces is read until it holds still, though a tab changes as one piece is about to apply', async () => {
  const env = new Env(toText(6), toText(6))
  await env.sync.readFromFile('Force')
  const [first, , , , , last] = env.browser.wins[0]!.tabs
  // an editor writes a save that drops only the last line, a piece at a time.
  env.file.edit(toText(2), Date.now() + 1_000)
  for (const count of [3, 3, 4, 5]) env.file.editAfterRead(toText(count))
  // the piece that held still for a moment.
  beforeApply(env, async () => {
    first!.url = 'https://t0/2'
    await Promise.resolve()
  })
  await env.sync.readFromFile('IfChanged')
  expect(env.browser.closed).toStrictEqual([last!.id])
  expect(env.urls()).toStrictEqual(['https://t0/2', ...toURLs(5).slice(1)])
})

test("sync: a conflict's backup is made once, with a tab opened since", async () => {
  const text = tabs`
    https://a/ A
    https://b/ B
    `
  const env = new Env(text, text)
  await env.sync.readFromFile('Force')
  env.browser.wins[0]!.tabs[1]!.url = 'https://browser/'
  env.file.edit(
    tabs`
      https://a/ A
      https://file/ B
      `,
    Date.now() + 1_000
  )
  beforeApply(env, async () => {
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://new/')
  })
  await env.sync.readFromFile('IfChanged')
  const conflicts = env.backups.filter(backup => backup.includes('browser'))
  expect(conflicts).toStrictEqual([
    tabs`
      https://a/ A
      https://browser/ B
      https://new/
      `
  ])
})

test("resume: an approved big edit stopped while applying finishes and isn't asked about again", async () => {
  const text = Array.from({length: 12}, (_, i) => `https://t${i}/ T\n`).join('')
  const env = new Env(text, text, 'Confirm')
  await env.sync.readFromFile('Force')
  env.file.edit(
    tabs`
      https://t0/ T
      https://new/ N
      `,
    Date.now() + 1_000
  )
  await env.sync.readFromFile('IfChanged')
  await stopWhileApplying(env, async () => await env.answer(-1, true))
  await env.restartWorker().resume()
  expect(env.asked.length).toBe(1)
  expect(env.urls()).toStrictEqual(['https://t0/', 'https://new/'])
})

test('resume: ending manual sync stopped while applying finishes, and manual sync is off', async () => {
  const env = await newManualSyncEnv('https://a/ A\n')
  env.file.edit(
    tabs`
      https://a/ A
      https://b/ B
      `,
    Date.now() + 1_000
  )
  await env.sync.endManualSync()
  await stopWhileApplying(env, async () => await env.answer(-1, true))
  await env.restartWorker().resume()
  expect(env.local.get('manualSyncOnly')).toBe(false)
  expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
})

test("sync: a save during a write's backup is merged, not overwritten", async () => {
  const env = new Env('https://a/ A\n', 'https://a/ A\n')
  await env.sync.readFromFile('Force')
  await env.browser.createTab(env.browser.wins[0]!.id, 'https://b/')
  await env.sync.onBrowserEvent()
  saveDuringBackup(
    env,
    tabs`
      https://a/ A
      https://c/ C
      `
  )
  await env.sync.flush()
  expect(env.file.text).toBe(tabs`
    https://a/ A
    https://c/ C
    https://b/
    `)
  expect(env.urls()).toStrictEqual(['https://a/', 'https://c/', 'https://b/'])
})

test("sync: a save that doesn't parse, during a write's backup, pauses and says why", async () => {
  const env = new Env('https://a/ A\n', 'https://a/ A\n')
  await env.sync.readFromFile('Force')
  await env.browser.createTab(env.browser.wins[0]!.id, 'https://b/')
  await env.sync.onBrowserEvent()
  saveDuringBackup(env, 'work\n')
  await env.sync.flush()
  expect(env.local.get('paused')).toBe(true)
  expect(env.problems()).toStrictEqual(['Parse 1 E1 work'])
  expect(env.file.text).toBe('work\n')
})

test("restore: a save during its backup is backed up too, before it's replaced", async () => {
  const env = new Env('https://a/ A\n', 'https://a/ A\n', 'Confirm')
  await env.sync.readFromFile('Force')
  env.backups.push('https://old/ Old\n')
  await env.sync.restore(0)
  const saved = tabs`
    https://a/ A
    https://c/ C
    `
  saveDuringBackup(env, saved)
  await env.answer(-1, true)
  expect(env.file.text).toBe('https://old/ Old\n')
  expect(env.backups).toContain(saved)
})

test('restore: one whose write fails changes nothing, and says why until the next sync', async () => {
  const text = tabs`
    https://a/ A
    https://b/ B
    `
  const env = new Env(text, text)
  await env.sync.readFromFile('Force')
  env.backups.push('https://old/ Old\n')
  await env.sync.restore(0)
  failNextWrite(env)
  await env.answer(-1, true)
  await env.browser.createTab(env.browser.wins[0]!.id, 'https://c/')
  await env.poll.tick()
  expect(env.problems()).toStrictEqual(['Failure disk full'])
  expect(env.browser.closed).toStrictEqual([])
  await env.sync.onBrowserEvent()
  await env.sync.flush()
  expect(env.problems()).toStrictEqual([])
  expect(env.file.text).toBe(`${text}https://c/\n`)
})

test('write: a save during its backup asks again, since its question never listed it', async () => {
  const env = await newManualSyncEnv('https://a/ A\n')
  await env.browser.createTab(env.browser.wins[0]!.id, 'https://b/')
  await env.sync.write()
  const saved = tabs`
    https://a/ A
    https://c/ C
    `
  saveDuringBackup(env, saved)
  await env.answer(-1, true)
  expect(env.file.text).toBe(saved)
  expect(env.asked.map(asked => asked.origin.type)).toStrictEqual([
    'Write',
    'Write'
  ])
  await env.answer(-1, true)
  expect(env.file.text).toBe(tabs`
    https://a/ A
    https://b/
    `)
  expect(env.backups).toContain(saved)
})

test("write: only the file's time changing during its backup doesn't ask again", async () => {
  const text = 'https://a/ A\n'
  const env = await newManualSyncEnv(text)
  await env.browser.createTab(env.browser.wins[0]!.id, 'https://b/')
  await env.sync.write()
  saveDuringBackup(env, text)
  await env.answer(-1, true)
  expect(env.asked).toHaveLength(1)
  expect(env.file.text).toBe(`${text}https://b/\n`)
})

test('restore: a save just after it writes the file asks before closing a tab opened since', async () => {
  const env = await newRestoreEnv()
  const writeText = env.file.writeText.bind(env.file)
  env.file.writeText = async (text, over) => {
    env.file.writeText = writeText
    const stamp = await writeText(text, over)
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://mine/')
    env.file.edit(`${text}https://d/ D\n`, Date.now() + 1_000)
    return stamp
  }
  await env.answer(-1, true)
  expect(env.asked.map(({origin}) => origin.type)).toStrictEqual([
    'Restore',
    'Edit'
  ])
  expect(env.urls()).toContain('https://mine/')
})

/** has every write fail, until the function it returns is called. */
function fillDisk({file}: Readonly<Env>): () => void {
  const writeText = file.writeText.bind(file)
  file.writeText = async () => await Promise.reject(Error('disk full'))
  return () => {
    file.writeText = writeText
  }
}

/** has the next write fail, eg on a full disk. */
function failNextWrite(env: Readonly<Env>): void {
  const {file} = env
  const writeText = file.writeText.bind(file)
  file.writeText = async () => {
    file.writeText = writeText
    return await Promise.reject(Error('disk full'))
  }
}

/** has an editor save text once, during the next backup. */
function saveDuringBackup(env: Env, text: string): void {
  const addBackup = env.store.addBackup.bind(env.store)
  env.store.addBackup = async (filename, backedUp) => {
    env.store.addBackup = addBackup
    env.file.edit(text, Date.now() + 1_000)
    await addBackup(filename, backedUp)
  }
}

/** every tab's ID, in order. */
function tabIDs(env: Readonly<Env>): number[] {
  return env.browser.wins.flatMap(win => win.tabs.map(tab => tab.id))
}

test('start: a restart no event reported has pages read that no question waits', async () => {
  const {env} = await newRestartEnv(12, 'Unchanged')
  env.session.set('pendingConfirm', {origin: {type: 'ClearBackups'}})
  env.pagesWait = true
  await env.restartWorker().resume()
  expect(env.pagesWait).toBe(false)
})

test(
  "start: a button's question waiting doesn't pass for the start's read, if " +
    'its worker stopped before it',
  async () => {
    const {env, text} = await newRestartEnv(12, 'Edited')
    env.backups.push('https://old/ Old\n')
    await stopWhileSettling(env)
    await env.restartWorker().clearBackups()
    await env.restartWorker().resume()
    expect(env.asked.map(asked => asked.origin.type)).toStrictEqual([
      'ClearBackups',
      'Edit'
    ])
    expect(env.file.text).toBe(text)
  }
)

/** Read File…'s question waiting in manual sync: a stays, and b opens. */
async function newReadEnv(): Promise<Env> {
  const env = await newManualSyncEnv('https://a/ A\n')
  env.file.edit(
    tabs`
      https://a/ A
      https://b/ B
      `,
    Date.now() + 1_000
  )
  await env.sync.read()
  return env
}

/** a Clear Backups… question waiting in its window. */
async function askToClear(): Promise<Env> {
  const env = new Env('https://a/ A\n', 'https://a/ A\n')
  env.backups.push('https://b/ B\n')
  await env.sync.clearBackups()
  return env
}

function newRestore(backupID: number): ConfirmOrigin {
  return {
    type: 'Restore',
    backupID,
    savedAt: 0,
    filename: 'a.tabs',
    parses: true,
    backsUp: true
  }
}

/**
 * a browser starting with one of the edited file's 12 tabs, a worker yet to start, and
 * a backup to clear or restore.
 */
async function startNearlyEmpty(): Promise<{
  env: Env
  worker: Sync
  text: string
}> {
  const env = new Env(toText(11), toText(11), 'Confirm')
  await env.sync.readFromFile('Force')
  const text = toText(12)
  env.file.edit(text, Date.now() + 1_000)
  env.backups.push('https://old/ Old\n')
  const [, ...rest] = env.browser.wins[0]!.tabs
  await env.browser.closeTabs(rest.map(tab => tab.id))
  env.session.clear()
  return {env, worker: env.restartWorker(), text}
}

function readURLs(text: string): string[] {
  return text.split('\n').flatMap(ln => (ln ? [ln.split(' ')[0]!] : []))
}

/** Chromium restarted to only a new tab page. */
async function restartToNewTab(env: Readonly<Env>): Promise<void> {
  await restartTo(env, ['chrome://newtab/'])
}

/** Chromium restarted to these tabs: every old tab and window ID is gone. */
async function restartTo(
  env: Readonly<Env>,
  urls: readonly string[]
): Promise<void> {
  const win = env.browser.wins[0]!
  const old = win.tabs.map(tab => tab.id)
  for (const url of urls) await env.browser.createTab(win.id, url)
  await env.browser.closeTabs(old)
  win.id += 1_000
}

/** session restore opens another tab, which the write timer comes due for. */
async function restoreTab(
  env: Readonly<Env>,
  worker: Sync,
  url: string
): Promise<void> {
  await Bun.sleep(20)
  await env.browser.createTab(env.browser.wins[0]!.id, url)
  worker.onTabCreated()
  await worker.onBrowserEvent()
}

/**
 * a file edited from one tab to count, approved if it asked, whose worker died
 * after opening two more.
 */
async function cutOpeningShort(
  count: number
): Promise<{env: Env; text: string}> {
  const env = new Env(toText(1), toText(1), 'Confirm')
  await env.sync.readFromFile('Force')
  const text = toText(count)
  env.file.edit(text, Date.now() + 1_000)
  await dieAfterOpeningTwo(env, async () => {
    await env.sync.readFromFile('IfChanged')
    if (env.asked.length) await env.answer(-1, true)
  })
  expect(env.urls()).toStrictEqual(toURLs(3))
  return {env, text}
}

/** runs work until its worker dies, two tabs opened and a third under way. */
async function dieAfterOpeningTwo(
  env: Readonly<Env>,
  work: () => Promise<void>
): Promise<void> {
  const createTab = env.browser.createTab.bind(env.browser)
  const died = Promise.withResolvers<void>()
  let opened = 0
  env.browser.createTab = async (winID, url) => {
    if (opened++ < 2) return await createTab(winID, url)
    died.resolve()
    return await new Promise<never>(() => {})
  }
  void work()
  await died.promise
  env.browser.createTab = createTab
}

/** a new worker, its session cleared, as Chromium reports each. */
async function restartWorkerWith(
  env: Env,
  how: 'a reload' | 'a browser start'
): Promise<void> {
  env.session.clear()
  await env
    .restartWorker()
    .start(how === 'a reload' ? 'Reload' : 'Startup', Promise.resolve())
}

/** a browser start whose worker is stopped before session restore settles. */
async function stopWhileSettling(env: Env): Promise<void> {
  env.session.clear()
  // never settles within the test, as a stopped worker's timer never fires.
  void env.restartWorker(60_000).start('Startup', Promise.resolve())
  await Bun.sleep(0)
}

/**
 * count tabs synced, then a restart to one new tab, with no event yet, the file
 * maybe edited while closed.
 */
async function newRestartEnv(
  count: number,
  edited: 'Unchanged' | 'Edited'
): Promise<{env: Env; text: string}> {
  let text = toText(count)
  const env = new Env(text, text, 'Confirm')
  await env.sync.readFromFile('Force')
  if (edited === 'Edited') {
    text = text.replace('T\n', 'Mine\n')
    env.file.edit(text, Date.now() + 1_000)
  }
  await restartToNewTab(env)
  return {env, text}
}

function toText(count: number): string {
  return toURLs(count)
    .map(url => `${url} T\n`)
    .join('')
}

function toURLs(count: number): string[] {
  return Array.from({length: count}, (_, i) => `https://t${i}/`)
}

/** closes every normal window, as Chromium reports it. */
async function closeWins(env: Readonly<Env>): Promise<void> {
  const wins = env.browser.wins.filter(win => !win.incognito)
  await env.browser.closeTabs(wins.flatMap(win => win.tabs.map(tab => tab.id)))
  await env.sync.onBrowserEvent()
  await env.sync.flush()
}

/** closes the first window as its X or a quit does, before any write. */
async function closeWin(
  env: Readonly<Env>,
  worker: Sync = env.sync
): Promise<void> {
  worker.onWinClosing()
  await env.browser.closeTabs(env.browser.wins[0]!.tabs.map(tab => tab.id))
  await worker.onBrowserEvent()
}

/** a new window with one tab, as Chromium reports it. */
async function openWin(
  env: Readonly<Env>,
  worker: Sync,
  url: string
): Promise<void> {
  await env.browser.createWin({url})
  worker.onTabCreated()
  await worker.onBrowserEvent()
  await worker.flush()
}

function normalURLs(env: Readonly<Env>): string[] {
  return env.browser.wins.flatMap(win =>
    win.incognito ? [] : win.tabs.map(tab => tab.url)
  )
}

/**
 * makes a change once, or always, after a read merged and just before it
 * applies.
 */
function beforeApply(
  env: Env,
  change: () => Promise<void>,
  times: 'Once' | 'Always' = 'Once'
): void {
  const update = env.store.update.bind(env.store)
  env.store.update = async step => {
    const next = await update(step)
    const {effect} = next as {effect?: Effect}
    if (effect?.type !== 'Apply') return next
    if (times === 'Once') env.store.update = update
    await change()
    return next
  }
}

/** runs work until it opens a tab, which never finishes, as a stopped worker's. */
async function stopWhileApplying(
  env: Env,
  work: () => Promise<void>
): Promise<void> {
  const createTab = env.browser.createTab.bind(env.browser)
  await new Promise<void>((resolve, reject) => {
    env.browser.createTab = async () => {
      env.browser.createTab = createTab
      resolve()
      return await new Promise(() => {})
    }
    void (async () => {
      await work()
      reject(Error('finished without opening a tab'))
    })()
  })
}
