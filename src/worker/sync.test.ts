import {expect, test} from 'bun:test'
import {listText} from '../core/listing.ts'
import type {TabStrip} from '../core/model.ts'
import {FakeBrowser} from '../test/fake-browser.ts'
import {chromeAPI} from '../test/fake-chrome.ts'
import {ChromeStrip} from './browser-state.ts'
import {hash} from './file.ts'
import {badgeText, notification} from './notify.ts'
import type {
  Change,
  Confirmation,
  LocalValues,
  SessionValues,
  Stamp,
  Status
} from './store.ts'
import type {ConfirmKind, SyncFile, SyncStore} from './sync.ts'
import {noWinID, Sync} from './sync.ts'

test(
  'sync: reading the file opens ' + 'its tabs and writes back titles',
  async () => {
    const env = newEnv('https://a/ A\n', 'https://a/ A\nhttps://b/ edited\n')
    await env.sync.readFromFile('Force')
    expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
    // the fake's new tab has no title yet, so the hand-edited one goes.
    expect(env.file.text).toBe('https://a/ A\nhttps://b/\n')
  }
)

test(
  'sync: a parse error pauses syncing until the file parses, then the file ' +
    'wins',
  async () => {
    const env = newEnv('https://a/ A\n', 'work\n')
    await env.sync.readFromFile('Force')
    expect(env.problems()).toStrictEqual(['Parse 1 E1 work'])
    // a browser change while paused writes nothing.
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://x/')
    await env.sync.onBrowserEvent('Structure')
    await env.sync.flush()
    expect(env.file.text).toBe('work\n')
    env.file.edit('work\n  https://c/ C\n')
    await env.sync.readFromFile('IfChanged')
    expect(env.problems()).toStrictEqual([])
    expect(env.urls()).toStrictEqual(['https://c/'])
  }
)

test(
  'sync: a save caught half-written is ' +
    're-read, and never pauses or reports',
  async () => {
    const env = newEnv('https://a/ A\n', 'https://a/ A\n')
    await env.sync.readFromFile('Force')
    // eg an editor that truncates, then writes: the first read sees a group
    // with no tab yet.
    env.file.edit('https://a/ A\nwork\n', Date.now() + 1_000)
    env.file.editAfterRead('https://a/ A\nwork\n  https://b/ B\n')
    await env.sync.readFromFile('Force')
    expect(env.reported.flatMap(status => status.problems)).toStrictEqual([])
    expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
  }
)

test('sync: a parse error that stays reports after one re-read', async () => {
  const env = newEnv('https://a/ A\n', 'https://a/ A\n')
  await env.sync.readFromFile('Force')
  env.file.edit('https://a/ A\nwork\n', Date.now() + 1_000)
  await env.sync.readFromFile('Force')
  expect(env.problems()).toStrictEqual(['Parse 2 E1 work'])
})

test(
  'sync: a parse error leaves the last ' +
    'sync time alone, and a fix moves it',
  async () => {
    const env = newEnv('https://a/ A\n', 'https://a/ A\n')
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
    const env = newEnv('https://a/ A\nhttps://b/ B\n', '')
    await env.sync.switchFile()
    expect(env.asked).toStrictEqual([])
    expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
    expect(env.file.text).toBe('https://a/ A\nhttps://b/ B\n')
  }
)

test(
  "sync: a new file picked while the last one's parse error paused syncing " +
    'clears the errors and syncs',
  async () => {
    const env = newEnv('https://a/ A\n', 'work\n')
    await env.sync.readFromFile('Force')
    expect(env.problems()).toStrictEqual(['Parse 1 E1 work'])
    // Create File…: a new, blank file.
    env.file.edit('')
    await env.sync.switchFile()
    expect(env.file.text).toBe('https://a/ A\n')
    expect(env.problems()).toStrictEqual([])
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://b/')
    await env.sync.onBrowserEvent('Structure')
    await env.sync.flush()
    expect(env.file.text).toBe('https://a/ A\nhttps://b/\n')
  }
)

test(
  "sync: Cancel on the last file's question, left open after Create File…, " +
    'keeps the new file',
  async () => {
    const tabs = Array.from({length: 12}, (_, i) => `https://t${i}/ T\n`).join(
      ''
    )
    const env = newEnv(tabs, tabs, 'Confirm')
    await env.sync.readFromFile('Force')
    env.file.edit('https://t0/ T\n', Date.now() + 1)
    await env.sync.readFromFile('IfChanged')
    expect(env.asked.length).toBe(1)
    env.file.edit('', Date.now() + 2)
    await env.sync.switchFile()
    await env.sync.answerConfirm(env.asked[0]!.hash, false)
    expect(env.local.has('handle')).toBe(true)
    expect(env.urls().length).toBe(12)
  }
)

test(
  'sync: a tab that fails to open is an error on the badge and in a ' +
    'notification, and its line stays in the file',
  async () => {
    const env = newEnv('https://a/ A\n', 'https://a/ A\nhttps://bad/ Bad\n')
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
    expect(notification(env.status()!, true)).toStrictEqual({
      type: 'Show',
      title: 'linear.tabs',
      msg: '1 error syncing.'
    })
    expect(env.file.text).toBe('https://a/ A\nhttps://bad/ Bad\n')
    expect(env.file.writes).toBe(0)
  }
)

test(
  'sync: a browser that never matches the file is an error on the badge, ' +
    "and the file isn't overwritten",
  async () => {
    const env = newEnv(
      'https://a/ A\nw\n  https://b/ B\n',
      'https://a/ A\nWork\n  https://b/ B\n'
    )
    // eg a browser that ignores the rename.
    env.browser.setGroupTitle = async () => {}
    await env.sync.readFromFile('Force')
    expect(env.problems()).toStrictEqual([
      "Failure SetGroupTitle: still doesn't match the file after 3 tries"
    ])
    expect(badgeText(env.status()!)).toBe('1')
    expect(env.file.text).toBe('https://a/ A\nWork\n  https://b/ B\n')
    expect(env.file.writes).toBe(0)
  }
)

test(
  'sync: an edit saved between the read and the write is kept and read, ' +
    'not overwritten',
  async () => {
    const env = newEnv('https://a/ A\n', 'https://a/ A\n')
    await env.sync.readFromFile('Force')
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://b/')
    await env.sync.onBrowserEvent('Structure')
    // the editor saves just after the write reads the file.
    env.file.editAfterRead('https://a/ A\nhttps://c/ C\n')
    await env.sync.flush()
    expect(env.urls()).toStrictEqual(['https://a/', 'https://c/'])
    expect(env.file.text).not.toInclude('https://b/')
    expect(env.file.text).toInclude('https://c/')
  }
)

test(
  'sync: picking a file of only blank lines writes the browser to it ' +
    'without asking',
  async () => {
    const env = newEnv('https://a/ A\n', '\n\n  \n')
    await env.sync.switchFile()
    expect(env.asked).toStrictEqual([])
    expect(env.file.text).toBe('https://a/ A\n')
  }
)

test('sync: a browser change newer than the file is written', async () => {
  const env = newEnv('https://a/ A\n', 'https://a/ A\n')
  await env.sync.readFromFile('Force')
  await env.browser.createTab(env.browser.wins[0]!.id, 'https://b/')
  await env.sync.onBrowserEvent('Structure')
  await env.sync.flush()
  expect(env.file.text).toBe('https://a/ A\nhttps://b/\n')
  expect(env.backups).toStrictEqual(['https://a/ A\n'])
})

test(
  'sync: disabling backups keeps the saved ones and writes none; enabling ' +
    'resumes',
  async () => {
    const env = newEnv('https://a/ A\n', 'https://a/ A\n')
    env.backups.push('https://old/ Old\n')
    env.local.set('disableBackups', true)
    await env.sync.readFromFile('Force')
    const winID = env.browser.wins[0]!.id
    await env.browser.createTab(winID, 'https://b/')
    await env.sync.onBrowserEvent('Structure')
    await env.sync.flush()
    expect(env.file.text).toBe('https://a/ A\nhttps://b/\n')
    expect(env.backups).toStrictEqual(['https://old/ Old\n'])
    env.local.set('disableBackups', false)
    await env.browser.createTab(winID, 'https://c/')
    await env.sync.onBrowserEvent('Structure')
    await env.sync.flush()
    expect(env.backups).toStrictEqual([
      'https://old/ Old\n',
      'https://a/ A\nhttps://b/\n'
    ])
  }
)

test('sync: with backups disabled, a write keeps no backup', async () => {
  const env = newEnv('https://a/ A\n', 'https://a/ A\n')
  env.local.set('disableBackups', true)
  await env.sync.readFromFile('Force')
  await env.browser.createTab(env.browser.wins[0]!.id, 'https://b/')
  await env.sync.onBrowserEvent('Structure')
  await env.sync.flush()
  expect(env.file.text).toBe('https://a/ A\nhttps://b/\n')
  expect(env.backups).toStrictEqual([])
})

test(
  'sync: Clear Backups… always asks, and deletes every backup only on ' +
    'Delete',
  async () => {
    const env = newEnv('https://a/ A\n', 'https://a/ A\n')
    env.backups.push('https://a/ A\n', 'https://b/ B\n')
    await env.sync.clearBackups()
    expect(env.asked.at(-1)?.origin).toStrictEqual({
      type: 'ClearBackups',
      count: 2
    })
    expect(env.backups).toHaveLength(2) // asking deletes nothing.
    await env.sync.answerConfirm(env.asked.at(-1)!.hash, true)
    expect(env.backups).toStrictEqual([])
    expect(env.local.has('handle')).toBe(true)
  }
)

test(
  "sync: Clear Backups…' Cancel or X deletes nothing and keeps the file " +
    'linked',
  async () => {
    const env = newEnv('https://a/ A\n', 'https://a/ A\n')
    env.backups.push('https://a/ A\n')
    await env.sync.clearBackups()
    await env.sync.answerConfirm(env.asked.at(-1)!.hash, false)
    expect(env.backups).toHaveLength(1)
    expect(env.local.has('handle')).toBe(true)
    expect(env.session.has('pendingConfirm')).toBe(false)
    // the X, as the window's listener reports it.
    await env.sync.clearBackups()
    await env.sync.onPromptClosed()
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
  'sync: lost file access shows no file and touches nothing, and a regrant ' +
    'syncs again',
  async () => {
    const env = newEnv('https://a/ A\n', 'https://b/ B\n')
    env.file.access = false
    await env.sync.readFromFile('Force')
    // the handle stays, so Open File… can ask to allow it again.
    expect(env.local.has('handle')).toBe(true)
    expect(env.status()?.fileName).toBeUndefined()
    expect(env.status()?.problems).toStrictEqual([])
    expect(env.urls()).toStrictEqual(['https://a/'])
    expect(env.file.text).toBe('https://b/ B\n')
    expect(env.file.writes).toBe(0)
    env.file.access = true
    await env.sync.readFromFile('Force')
    expect(env.urls()).toStrictEqual(['https://b/'])
    expect(env.status()?.fileName).toBe('linear.tabs')
  }
)

test('sync: Clear Backups… with none saved asks nothing', async () => {
  const env = newEnv('https://a/ A\n', 'https://a/ A\n')
  await env.sync.clearBackups()
  expect(env.asked).toStrictEqual([])
})

/** a backup's Restore, approved on the prompt window it always opens. */
async function restoreApproved(
  env: Readonly<Env>,
  backupID: number
): Promise<void> {
  await env.sync.restore(backupID)
  const asked = env.asked.at(-1)
  expect(asked?.origin).toMatchObject({type: 'Restore', backupID})
  await env.sync.answerConfirm(asked!.hash, true)
}

test(
  'sync: a Restore always asks, even a small one with asking off, and ' +
    'writes nothing until approved',
  async () => {
    const env = newEnv('https://a/ A\n', 'https://a/ A\n')
    await env.sync.readFromFile('Force')
    env.backups.push('https://a/ A\nhttps://b/ B\n')
    await env.sync.restore(0)
    expect(env.asked.map(sides)).toStrictEqual([
      {closing: undefined, opening: [1, 0]}
    ])
    expect(listText(env.asked[0]!.lines)).toBe(
      '  Window - A\n    https://a/ A\n+   https://b/ B'
    )
    expect(env.file.text).toBe('https://a/ A\n')
    expect(env.urls()).toStrictEqual(['https://a/'])
    expect(env.backups).toStrictEqual(['https://a/ A\nhttps://b/ B\n'])
    await env.sync.answerConfirm(env.asked[0]!.hash, true)
    expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
    expect(env.file.text).toBe('https://a/ A\nhttps://b/\n')
    // approved once: applying it doesn't ask again.
    expect(env.asked.length).toBe(1)
  }
)

test(
  'sync: a Restore asks even when ' + 'the browser would not change',
  async () => {
    const env = newEnv('https://a/ A\n', 'https://a/ A\n')
    env.backups.push('https://a/ A\n')
    await env.sync.restore(0)
    expect(env.asked.length).toBe(1)
    expect(env.asked[0]!.lines).toStrictEqual([])
  }
)

for (const how of ['Cancel', 'X'] as const)
  test(
    `sync: a Restore's ${how} keeps the ` + `file linked and changes nothing`,
    async () => {
      const env = newEnv('https://a/ A\n', 'https://a/ A\n')
      await env.sync.readFromFile('Force')
      env.backups.push('https://b/ B\n')
      await env.sync.restore(0)
      if (how === 'Cancel')
        await env.sync.answerConfirm(env.asked[0]!.hash, false)
      else await env.sync.onPromptClosed()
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
    const env = newEnv('https://a/ A\n', 'https://a/ A\n')
    await env.sync.readFromFile('Force')
    env.backups.push('https://b/ B\n')
    await env.sync.restore(0)
    // a new worker over the same stores, as after Chrome stops an idle one.
    const restarted = env.restartWorker()
    await restarted.answerConfirm(env.asked[0]!.hash, true)
    expect(env.urls()).toStrictEqual(['https://b/'])
    expect(env.local.has('handle')).toBe(true)
  }
)

test(
  'sync: a stale prompt page answering ' +
    'an earlier question changes nothing',
  async () => {
    const env = newEnv('https://a/ A\n', 'https://a/ A\n')
    await env.sync.readFromFile('Force')
    env.backups.push('https://b/ B\n')
    await env.sync.restore(0)
    await env.sync.answerConfirm('an-older-hash', false)
    expect(env.local.has('handle')).toBe(true)
    await env.sync.answerConfirm(env.asked[0]!.hash, true)
    expect(env.urls()).toStrictEqual(['https://b/'])
  }
)

test(
  "sync: a second Cancel, as by a double click, doesn't unlink the file " +
    "after a Restore's",
  async () => {
    const env = newEnv('https://a/ A\n', 'https://a/ A\n')
    await env.sync.readFromFile('Force')
    env.backups.push('https://b/ B\n')
    await env.sync.restore(0)
    const {hash} = env.asked[0]!
    await env.sync.answerConfirm(hash, false)
    await env.sync.answerConfirm(hash, false)
    expect(env.local.has('handle')).toBe(true)
    expect(env.urls()).toStrictEqual(['https://a/'])
  }
)

test(
  'sync: with backups disabled, a ' + 'restore keeps no backup but restores',
  async () => {
    const env = newEnv('https://a/ A\n', 'https://a/ A\n')
    env.backups.push('https://b/ B\n')
    env.local.set('disableBackups', true)
    await restoreApproved(env, 0)
    // the confirm says the current text won't be saved first.
    expect(env.asked.at(-1)?.origin).toMatchObject({backsUp: false})
    // the fake gives a new tab no title, and the browser's title wins on write.
    expect(env.file.text).toBe('https://b/\n')
    expect(env.backups).toStrictEqual(['https://b/ B\n'])
    expect(env.urls()).toStrictEqual(['https://b/'])
  }
)

test(
  'sync: a write over text the newest backup holds keeps no new backup, ' +
    'and changed text does',
  async () => {
    const env = newEnv('https://a/ A\n', 'https://a/ A\n')
    await env.sync.readFromFile('Force')
    env.backups.push('https://a/ A\n')
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://b/')
    await env.sync.onBrowserEvent('Structure')
    await env.sync.flush()
    expect(env.backups).toStrictEqual(['https://a/ A\n'])
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://c/')
    await env.sync.onBrowserEvent('Structure')
    await env.sync.flush()
    expect(env.backups).toStrictEqual([
      'https://a/ A\n',
      'https://a/ A\nhttps://b/\n'
    ])
  }
)

test(
  'sync: a restore over text the newest ' + 'backup holds keeps no new backup',
  async () => {
    const env = newEnv('https://a/ A\n', 'https://a/ A\n')
    env.backups.push('https://b/ B\n', 'https://a/ A\n')
    await restoreApproved(env, 0)
    expect(env.file.text).toBe('https://b/\n')
    // the restored text is backed up too, before the browser's titles replace
    // it.
    expect(env.backups).toStrictEqual([
      'https://b/ B\n',
      'https://a/ A\n',
      'https://b/ B\n'
    ])
  }
)

test('sync: a restore over changed text backs it up', async () => {
  const env = newEnv('https://a/ A\n', 'https://c/ C\n')
  env.backups.push('https://b/ B\n')
  await restoreApproved(env, 0)
  expect(env.backups).toStrictEqual([
    'https://b/ B\n',
    'https://c/ C\n',
    'https://b/ B\n'
  ])
})

test('sync: a file edit newer than the browser change wins', async () => {
  const env = newEnv('https://a/ A\n', 'https://a/ A\n')
  await env.sync.readFromFile('Force')
  await env.browser.createTab(env.browser.wins[0]!.id, 'https://b/')
  await env.sync.onBrowserEvent('Structure')
  env.file.edit('https://c/ C\n', Date.now() + 1_000)
  await env.sync.flush()
  expect(env.urls()).toStrictEqual(['https://c/'])
})

test(
  'sync: a large close asks first, and Cancel unsyncs the file: nothing ' +
    'applies, nothing is written',
  async () => {
    const tabs = Array.from({length: 12}, (_, i) => `https://t${i}/ T\n`).join(
      ''
    )
    const env = newEnv(tabs, 'https://t0/ T\n', 'Confirm')
    await env.sync.readFromFile('Force')
    expect(env.asked.map(sides)).toStrictEqual([
      {closing: [11, 0], opening: undefined}
    ])
    await env.sync.answerConfirm(env.asked[0]!.hash, false)
    await expectUnlinked(env, 'https://t0/ T\n', 12)
  }
)
test(
  'sync: a browser change while a large close waits, or after Cancel, ' +
    'never overwrites the edit',
  async () => {
    const tabs = Array.from({length: 12}, (_, i) => `https://t${i}/ T\n`).join(
      ''
    )
    const env = newEnv(tabs, tabs, 'Confirm')
    await env.sync.readFromFile('Force')
    env.file.edit('https://t0/ T\n', Date.now() - 1_000)
    await env.sync.readFromFile('Force')
    expect(env.asked.length).toBe(1)
    await env.sync.onBrowserEvent('Structure') // eg the prompt window opening.
    await env.sync.flush()
    expect(env.file.text).toBe('https://t0/ T\n')
    await env.sync.answerConfirm(env.asked[0]!.hash, false)
    await env.sync.onBrowserEvent('Structure')
    await env.sync.flush()
    await expectUnlinked(env, 'https://t0/ T\n', 12)
  }
)
test(
  'sync: a blank window closing with a large edit counts as a window in ' +
    'the heading and lines',
  async () => {
    const tabs = Array.from({length: 12}, (_, i) => `https://t${i}/ T\n`).join(
      ''
    )
    const env = newEnv(
      `${tabs}\nchrome://newtab/ New Tab\n`,
      'https://t0/ T\n',
      'Confirm'
    )
    await env.sync.readFromFile('Force')
    const asked = env.asked[0]!
    expect(asked.closing).toStrictEqual({tabs: 12, wins: 1})
    expect(listText(asked.lines)).toInclude('- Window - New Tab')
  }
)

test('sync: a blank window closing alone still asks nothing', async () => {
  const env = newEnv(
    'https://a/ A\n\nchrome://newtab/ New Tab\n',
    'https://a/ A\n',
    'Confirm'
  )
  await env.sync.readFromFile('Force')
  expect(env.asked).toStrictEqual([])
  expect(env.urls()).toStrictEqual(['https://a/'])
})

test('sync: a large open asks first, and Cancel unsyncs the file', async () => {
  const tabs = Array.from({length: 12}, (_, i) => `https://t${i}/ T\n`).join('')
  const env = newEnv('https://t0/ T\n', tabs, 'Confirm')
  await env.sync.readFromFile('Force')
  expect(env.asked.map(sides)).toStrictEqual([
    {closing: undefined, opening: [11, 0]}
  ])
  await env.sync.answerConfirm(env.asked[0]!.hash, false)
  await expectUnlinked(env, tabs, 1)
})
test('sync: an edit opening a window asks, even with few tabs', async () => {
  const env = newEnv(
    'https://a/ A\n',
    'https://a/ A\n\nhttps://b/ B\n',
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
    const env = newEnv(before, after, 'Confirm')
    await env.sync.readFromFile('Force')
    expect(env.asked.map(sides)).toStrictEqual([
      {closing: [12, 0], opening: [12, 0]}
    ])
  }
)

for (const [label, key, before, after] of [
  ['opens', 'dontAskLargeOpens', 1, 12],
  ['closes', 'dontAskLargeCloses', 12, 1]
] as const)
  test(
    `sync: large ${label} ask when the don't-ask setting is absent or ` +
      `false, and only true skips asking`,
    async () => {
      const text = (count: number): string =>
        Array.from({length: count}, (_, i) => `https://t${i}/ T\n`).join('')
      const asks = async (val: boolean | undefined): Promise<boolean> => {
        const env = newEnv(text(before), text(after), 'Confirm')
        if (val === undefined) env.local.delete(key)
        else env.local.set(key, val)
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
    const env = newEnv(
      'https://a/ A\n\nhttps://b/ B\n',
      'https://a/ A\n',
      'Confirm'
    )
    await env.sync.readFromFile('Force')
    expect(
      env.asked.map(confirmation => [
        side(confirmation.closing),
        listText(confirmation.lines)
      ])
    ).toStrictEqual([[{tabs: 1, wins: 1}, '- Window - B\n-   https://b/ B']])
  }
)

test(
  'sync: a window whose only tab is replaced is reused: one tab closes, ' +
    'one opens, and the window stays',
  async () => {
    const env = newEnv('https://p/ Photograph\n', 'https://a/ Against\n')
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
        '  Window - Photograph\n-   https://p/ Photograph\n' +
          '+   https://a/ Against'
      ]
    ])
    await env.sync.answerConfirm(env.asked[0]!.hash, true)
    // the real ops match the diff: the same window, with the new tab.
    expect(env.browser.wins.map(other => other.id)).toStrictEqual([win!.id])
    expect(env.urls()).toStrictEqual(['https://a/'])
  }
)

test(
  "sync: a window that keeps a tab doesn't close, so closing its other tab " +
    'applies',
  async () => {
    const env = newEnv(
      'https://a/ A\n\nhttps://b/ B\nhttps://c/ C\n',
      'https://a/ A\n\nhttps://b/ B\n',
      'Confirm'
    )
    await env.sync.readFromFile('Force')
    expect(env.asked).toStrictEqual([])
    expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
  }
)

test('sync: an opening window is listed by its file position', async () => {
  const env = newEnv(
    'https://a/ A\n',
    'https://a/ A\n\nhttps://b/ B\nhttps://c/ C\n',
    'Confirm'
  )
  await env.sync.readFromFile('Force')
  expect(
    env.asked.map(confirmation => [
      side(confirmation.opening),
      listText(confirmation.lines)
    ])
  ).toStrictEqual([
    [{tabs: 2, wins: 1}, '+ Window - B\n+   https://b/ B\n+   https://c/ C']
  ])
})

test('sync: 10 opened tabs apply without asking', async () => {
  const tabs = Array.from({length: 11}, (_, i) => `https://t${i}/ T\n`).join('')
  const env = newEnv('https://t0/ T\n', tabs, 'Confirm')
  await env.sync.readFromFile('Force')
  expect(env.asked).toStrictEqual([])
  expect(env.urls().length).toBe(11)
})

test(
  'sync: loading a file asks before its first change, even a small one ' +
    'with asking off',
  async () => {
    const env = newEnv(
      'https://a/ A\nhttps://b/ B\n',
      'https://b/ B\nhttps://a/ A\nhttps://c/ C\n'
    )
    await env.sync.switchFile()
    expect(
      env.asked.map(confirmation => ({
        question: confirmation.firstApply?.fileName,
        lines: listText(confirmation.lines),
        closing: confirmation.closing,
        moves: confirmation.firstApply?.moves
      }))
    ).toStrictEqual([
      // swapping a and b moves one past the other.
      {
        question: 'linear.tabs',
        lines:
          '  Window - A\n    https://b/ B\n    https://a/ A\n+   https://c/ C',
        closing: undefined,
        moves: 1
      }
    ])
    // held: neither side changes until it's answered.
    expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
    expect(env.file.text).toBe('https://b/ B\nhttps://a/ A\nhttps://c/ C\n')
    await env.sync.answerConfirm(env.asked[0]!.hash, true)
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
    const env = newEnv('https://a/ A\n', 'https://b/ B\n')
    await env.sync.switchFile()
    await env.sync.answerConfirm(env.asked[0]!.hash, false)
    await expectUnlinked(env, 'https://b/ B\n', 1)
    env.local.set('handle', 'picked')
    await env.sync.switchFile()
    expect(
      env.asked.map(confirmation => confirmation.firstApply?.fileName)
    ).toStrictEqual(['linear.tabs', 'linear.tabs'])
  }
)
test('sync: loading a file that matches the browser asks nothing', async () => {
  const env = newEnv('https://a/ A\n', 'https://a/ A\n')
  await env.sync.switchFile()
  expect(env.asked).toStrictEqual([])
  env.file.edit('https://a/ A\nhttps://b/ B\n', Date.now() + 1_000)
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
    const env = newEnv(tabs, 'https://t0/ T\n', 'Confirm')
    await env.sync.readFromFile('Force')
    expect(env.asked.length).toBe(1)
    await env.sync.onPromptClosed()
    await env.sync.onFocusChanged(-1)
    await env.sync.onFocusChanged(1)
    env.file.edit('https://t1/ T\n', Date.now() + 1_000)
    await env.sync.readFromFile('IfChanged')
    await expectUnlinked(env, 'https://t1/ T\n', 12)
    // a second close, with nothing pending, changes nothing.
    await env.sync.onPromptClosed()
    expect(env.asked.length).toBe(1)
  }
)
test(
  'sync: a read racing the prompt window closing by its X is the cancel, ' +
    'not a second ask',
  async () => {
    const tabs = Array.from({length: 12}, (_, i) => `https://t${i}/ T\n`).join(
      ''
    )
    const env = newEnv(tabs, 'https://t0/ T\n', 'Confirm')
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
    await env.sync.onPromptClosed()
    expect(env.local.has('handle')).toBe(false)
  }
)

test(
  'sync: a reload after a cancelled first apply asks nothing, since the ' +
    'file is unlinked',
  async () => {
    const env = newEnv('https://a/ A\n', 'https://b/ B\n')
    await env.sync.switchFile()
    await env.sync.answerConfirm(env.asked[0]!.hash, false)
    await env.reload()
    await expectUnlinked(env, 'https://b/ B\n', 1)
  }
)
test(
  'sync: a reload after a cancelled large close asks nothing, since the ' +
    'file is unlinked',
  async () => {
    const tabs = Array.from({length: 12}, (_, i) => `https://t${i}/ T\n`).join(
      ''
    )
    const env = newEnv(tabs, 'https://t0/ T\n', 'Confirm')
    await env.sync.readFromFile('Force')
    await env.sync.onPromptClosed()
    await env.reload()
    await expectUnlinked(env, 'https://t0/ T\n', 12)
  }
)
test('sync: a reload with no file change asks nothing', async () => {
  const env = newEnv('https://a/ A\n', 'https://a/ A\n')
  await env.sync.readFromFile('Force')
  await env.reload()
  expect(env.asked).toStrictEqual([])
})

test(
  'sync: a reload or startup never asks ' +
    'to apply a file nobody just picked',
  async () => {
    const env = newEnv('https://a/ A\n', 'https://a/ A\n')
    await env.sync.readFromFile('Force')
    env.file.edit('https://b/ B\n', Date.now() + 1_000)
    await env.reload()
    expect(env.asked).toStrictEqual([])
    expect(env.urls()).toStrictEqual(['https://b/'])
  }
)

test('sync: comments survive a browser write', async () => {
  const env = newEnv('https://a/ A\n', 'https://a/ A\n  note\n')
  await env.sync.readFromFile('Force')
  await env.browser.createTab(env.browser.wins[0]!.id, 'https://b/')
  await env.sync.onBrowserEvent('Structure')
  await env.sync.flush()
  expect(env.file.text).toBe('https://a/ A\n  note\nhttps://b/\n')
})

test(
  'by hand: focus, browser changes, and the write timer neither read nor ' +
    'write',
  async () => {
    const env = await newByHandEnv('https://a/ A\n')
    const writes = env.file.writes
    env.file.edit('https://a/ A\nhttps://b/ B\n', Date.now() + 1_000)
    await env.sync.onFocusChanged(noWinID)
    await env.sync.onFocusChanged(env.browser.wins[0]!.id)
    expect(env.urls()).toStrictEqual(['https://a/'])
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://c/')
    await env.sync.onBrowserEvent('Structure')
    await env.sync.flush()
    await env.sync.onFocusChanged(noWinID)
    expect(env.file.text).toBe('https://a/ A\nhttps://b/ B\n')
    expect(env.file.writes).toBe(writes)
    expect(env.asked).toStrictEqual([])
  }
)

test(
  'by hand: a browser start, a reload, a regrant, and a restarted worker ' +
    'sync nothing',
  async () => {
    const env = await newByHandEnv('https://a/ A\n')
    const writes = env.file.writes
    env.file.edit('https://b/ B\n', Date.now() + 1_000)
    await env.startBrowser()
    await env.reload()
    await env.sync.regranted()
    env.session.set('syncing', true)
    await env.restartWorker().resume()
    expect(env.urls()).toStrictEqual(['https://a/'])
    expect(env.file.text).toBe('https://b/ B\n')
    expect(env.file.writes).toBe(writes)
    expect(env.asked).toStrictEqual([])
  }
)

test(
  'by hand: Read always asks, even with no changes; Cancel changes ' +
    'nothing; Apply makes the browser match',
  async () => {
    const env = await newByHandEnv('https://a/ A\n')
    await env.sync.read()
    expect(
      env.asked.map(confirmation => confirmation.origin.type)
    ).toStrictEqual(['Read'])
    expect(env.asked[0]!.lines).toStrictEqual([])
    await env.sync.answerConfirm(env.asked[0]!.hash, true)
    env.file.edit('https://a/ A\nhttps://b/ B\n', Date.now() + 1_000)
    await env.sync.read()
    expect(listText(env.asked[1]!.lines)).toBe(
      '  Window - A\n    https://a/ A\n+   https://b/ B'
    )
    await env.sync.answerConfirm(env.asked[1]!.hash, false)
    expect(env.urls()).toStrictEqual(['https://a/'])
    expect(env.local.get('handle')).toBe('picked')
    await env.sync.read()
    await env.sync.answerConfirm(env.asked[2]!.hash, true)
    expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
    // an answer counts once: reading the same file again asks again.
    await env.sync.read()
    expect(env.asked.length).toBe(4)
  }
)

test(
  'by hand: a Read answered after another ' + 'save asks again about the save',
  async () => {
    const env = await newByHandEnv('https://a/ A\n')
    env.file.edit('https://a/ A\nhttps://b/ B\n', Date.now() + 1_000)
    await env.sync.read()
    env.file.edit('https://a/ A\nhttps://c/ C\n', Date.now() + 2_000)
    await env.sync.answerConfirm(env.asked[0]!.hash, true)
    expect(env.asked.length).toBe(2)
    expect(listText(env.asked[1]!.lines)).toInclude('+   https://c/ C')
    expect(env.urls()).toStrictEqual(['https://a/'])
  }
)

test(
  'by hand: Write asks with the file lines it drops and adds, then backs ' +
    'up the file and writes',
  async () => {
    const env = await newByHandEnv('https://a/ A\n')
    env.file.edit('https://a/ A\nhttps://b/ B\n', Date.now() + 1_000)
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://c/')
    await env.sync.write()
    expect(env.asked.map(confirmation => confirmation.origin)).toStrictEqual([
      {type: 'Write', fileName: 'linear.tabs', backsUp: true}
    ])
    expect(listText(env.asked[0]!.lines)).toBe(
      '  https://a/ A\n- https://b/ B\n+ https://c/'
    )
    expect(env.file.text).toBe('https://a/ A\nhttps://b/ B\n')
    await env.sync.answerConfirm(env.asked[0]!.hash, true)
    expect(env.file.text).toBe('https://a/ A\nhttps://c/\n')
    expect(env.backups.at(-1)).toBe('https://a/ A\nhttps://b/ B\n')
    expect(env.urls()).toStrictEqual(['https://a/', 'https://c/'])
  }
)

test(
  'by hand: Write asks even with no changes, Cancel writes nothing, and an ' +
    'answer to an older browser asks again',
  async () => {
    const env = await newByHandEnv('https://a/ A\n')
    const writes = env.file.writes
    await env.sync.write()
    expect(env.asked[0]!.lines).toStrictEqual([])
    await env.sync.answerConfirm(env.asked[0]!.hash, false)
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://c/')
    await env.sync.write()
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://d/')
    await env.sync.answerConfirm(env.asked[1]!.hash, true)
    expect(env.asked.length).toBe(3)
    expect(listText(env.asked[2]!.lines)).toInclude('+ https://d/')
    expect(env.file.text).toBe('https://a/ A\n')
    expect(env.file.writes).toBe(writes)
  }
)

test(
  'by hand: after a browser start, Write keeps the comment of a tab whose ' +
    'URL changed',
  async () => {
    const env = await newByHandEnv('https://a/ A\n', 'https://a/ A\n  note\n')
    await env.startBrowser()
    const win = env.browser.wins[0]!
    win.tabs = win.tabs.map(tab => ({...tab, url: 'https://z/'}))
    await env.sync.write()
    await env.sync.answerConfirm(env.asked[0]!.hash, true)
    expect(env.file.text).toBe('https://z/ A\n  note\n')
  }
)

test(
  'by hand: Open File… only links a file with text; nothing syncs until ' +
    'Read or Write',
  async () => {
    const env = newEnv('https://a/ A\n', 'https://b/ B\n')
    env.local.set('syncByHand', true)
    await env.sync.switchFile()
    expect(env.asked).toStrictEqual([])
    expect(env.urls()).toStrictEqual(['https://a/'])
    expect(env.file.text).toBe('https://b/ B\n')
    expect(env.file.writes).toBe(0)
    expect(env.status()).toStrictEqual({
      fileName: 'linear.tabs',
      lastSyncAt: undefined,
      problems: []
    })
  }
)

test(
  'by hand: Create File… fills the new, blank file with the browser right ' +
    'away, without asking',
  async () => {
    const env = newEnv('https://a/ A\n\nhttps://b/ B\n', '')
    env.local.set('syncByHand', true)
    await env.sync.switchFile()
    expect(env.asked).toStrictEqual([])
    expect(env.file.text).toBe('https://a/ A\n\nhttps://b/ B\n')
    expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
    // still by hand afterward: a browser change isn't written on its own.
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://c/')
    await env.sync.onBrowserEvent('Structure')
    await env.sync.flush()
    expect(env.file.text).toBe('https://a/ A\n\nhttps://b/ B\n')
  }
)

test(
  'by hand: turning it off asks when the browser would change; Cancel ' +
    'keeps syncing by hand, Apply turns it off',
  async () => {
    const env = await newByHandEnv('https://a/ A\n')
    env.file.edit('https://a/ A\nhttps://b/ B\n', Date.now() + 1_000)
    await env.sync.endByHand()
    expect(
      env.asked.map(confirmation => confirmation.origin.type)
    ).toStrictEqual(['EndByHand'])
    await env.sync.answerConfirm(env.asked[0]!.hash, false)
    expect(env.local.get('syncByHand')).toBe(true)
    expect(env.urls()).toStrictEqual(['https://a/'])
    await env.sync.endByHand()
    await env.sync.answerConfirm(env.asked[1]!.hash, true)
    expect(env.local.get('syncByHand')).toBe(false)
    expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
    // sync runs on its own again.
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://c/')
    await env.sync.onBrowserEvent('Structure')
    await env.sync.flush()
    expect(env.file.text).toBe('https://a/ A\nhttps://b/\nhttps://c/\n')
  }
)

test(
  'by hand: turning it off with nothing to change, or with no file, asks ' +
    'nothing',
  async () => {
    const env = await newByHandEnv('https://a/ A\n')
    await env.sync.endByHand()
    expect(env.local.get('syncByHand')).toBe(false)
    const unlinked = newEnv('https://a/ A\n', 'https://b/ B\n')
    unlinked.local.set('syncByHand', true)
    unlinked.local.delete('handle')
    await unlinked.sync.endByHand()
    expect(unlinked.local.get('syncByHand')).toBe(false)
    expect([...env.asked, ...unlinked.asked]).toStrictEqual([])
  }
)

test(
  'by hand: Read and Write do nothing ' + 'while sync runs on its own',
  async () => {
    const env = newEnv('https://a/ A\n', 'https://a/ A\n')
    await env.sync.readFromFile('Force')
    await env.sync.read()
    await env.sync.write()
    expect(env.asked).toStrictEqual([])
  }
)

/** synced once on its own, then switched to syncing by hand. */
async function newByHandEnv(
  browserText: string,
  fileText = browserText
): Promise<Env> {
  const env = newEnv(browserText, fileText)
  await env.sync.readFromFile('Force')
  env.local.set('syncByHand', true)
  return env
}

// the owner's repro (readme: File Access): add a group, add a tab to it, and

// delete it, each saved in an editor and picked up on returning to Chromium.
for (const report of ['Reported', 'NeverReported'] as const)
  test(`focus: the owner's 8 steps, losing focus ${report}`, async () => {
    const env = newEnv('https://a/ A\n', 'https://a/ A\n')
    await env.sync.readFromFile('Force')
    const editor = newEditor(env, report)
    // 1. open the file in the editor.
    await editor.focus()
    // 2-3.
    editor.save('https://a/ A\nfood\n  https://example.com/\n')
    await editor.returnToChromium()
    expect(env.tabs()).toStrictEqual([
      'https://a/',
      '[food] https://example.com/'
    ])
    await env.loadTitles('Example Domain')
    // 4-6.
    await editor.focus()
    editor.save(
      'https://a/ A\nfood\n  https://example.com/ Example Domain\n' +
        '  https://example.com/\n'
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
    const text = 'https://a/ A\n\nhttps://b/ B\n'
    const env = newEnv(text, text)
    await env.sync.readFromFile('Force')
    const [first, second] = env.browser.wins
    await env.sync.onFocusChanged(first!.id)
    env.file.edit('https://a/ A\n\nhttps://c/ C\n', Date.now() + 1_000)
    await env.sync.onFocusChanged(second!.id)
    expect(env.urls()).toStrictEqual(['https://a/', 'https://c/'])
  }
)

test('focus: each refocus of an unchanged file only stats it', async () => {
  const env = newEnv('https://a/ A\n', 'https://a/ A\n')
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
    const tabs = Array.from({length: 12}, (_, i) => `https://t${i}/ T\n`).join(
      ''
    )
    const text = `${tabs}\nhttps://w/ W\n`
    const env = newEnv(text, text, 'Confirm')
    await env.sync.readFromFile('Force')
    env.file.edit('https://t0/ T\n\nhttps://w/ W\n', Date.now() + 1_000)
    await env.sync.readFromFile('Force')
    const [first, second] = env.browser.wins.map(win => win.id)
    await env.sync.onFocusChanged(-1)
    await env.sync.onFocusChanged(first!)
    // eg clicking a closing line, which focuses its tab's window.
    await env.sync.onFocusChanged(second!)
    await env.sync.onFocusChanged(first!)
    expect(env.askKinds).toStrictEqual(['Ask', 'Reask', 'Check', 'Check'])
    expect(env.local.has('handle')).toBe(true)
    // closed by its X: the next focus, even between Chromium windows, is the
    // cancel.
    env.closePrompt()
    await env.sync.onFocusChanged(second!)
    expect(env.local.has('handle')).toBe(false)
    expect(env.urls().length).toBe(13)
  }
)

/**
 * the owner's editor: focusing it reports Chromium losing focus only when
 * the window manager does; returning reports Chromium's window.
 */
function newEditor(
  env: Readonly<Env>,
  report: 'Reported' | 'NeverReported'
): {
  focus(): Promise<void>
  save(text: string): void
  returnToChromium(): Promise<void>
} {
  return {
    async focus() {
      if (report === 'Reported') await env.sync.onFocusChanged(-1)
    },
    save(text) {
      // later than any write, as a hand edit is.
      env.file.edit(text, Math.max(Date.now(), env.file.lastModified) + 1_000)
    },
    async returnToChromium() {
      await env.sync.onFocusChanged(env.browser.wins[0]!.id)
    }
  }
}

type Env = {
  sync: Sync
  browser: FakeBrowser
  file: FakeFile
  asked: Confirmation[]
  /**
   * each ask's kind: Ask, Reask focusing the confirm, or Check leaving focus.
   */
  askKinds: ConfirmKind[]
  backups: string[]
  /** the local store, for settings. */
  local: Map<string, unknown>
  /** the session store, eg for a pending confirm. */
  session: Map<string, unknown>
  /** each `browser.*` call that reached a private window, tab, or group. */
  touched: string[]
  /** the private windows' URLs, in order. */
  privateURLs(): string[]
  /**
   * the browser starting again with this profile; its session store is cleared.
   */
  startBrowser(): Promise<void>
  /**
   * a new worker over the same stores and browser, as after Chrome stops an
   * idle one. its restore settle is instant unless given.
   */
  restartWorker(settleMillis?: number): Sync
  /**
   * closes the prompt window without its listener running yet, as a racing X
   * does.
   */
  closePrompt(): void
  /** reloads the extension, as Update in chrome://extensions does. */
  reload(): Promise<void>
  urls(): string[]
  /** each tab as `[group] url`, or the URL alone outside a group. */
  tabs(): string[]
  /**
   * every untitled tab finishes loading with the title, as onUpdated reports.
   */
  loadTitles(title: string): Promise<void>
  problems(): string[]
  status(): Status | undefined
  /** every status reported, oldest first. */
  reported: Status[]
}

class FakeFile implements SyncFile {
  readonly name = 'linear.tabs'
  text: string
  /** false once Chromium drops the grant, eg on a browser restart. */
  access = true
  lastModified = 0
  /** how many times Linear Tabs wrote the file. */
  writes = 0
  /** how many times Linear Tabs read the file's text, past the stat. */
  reads = 0

  constructor(text: string) {
    this.text = text
  }

  /**
   * texts the file becomes after each read, eg an editor's save in two writes.
   */
  readonly #afterReads: string[] = []

  /** the next read sees the current text, and the file then becomes text. */
  editAfterRead(text: string): void {
    this.#afterReads.push(text)
  }

  edit(text: string, at = Date.now()): void {
    this.text = text
    this.lastModified = at
  }

  // fakes an async API.
  // eslint-disable-next-line @typescript-eslint/require-await
  async hasAccess(): Promise<boolean> {
    return this.access
  }

  // fakes an async API.
  // eslint-disable-next-line @typescript-eslint/require-await
  async readChanged(stamp: Readonly<Stamp> | undefined): Promise<boolean> {
    return (
      stamp?.lastModified !== this.lastModified ||
      stamp.size !== this.text.length
    )
  }

  async readText(): Promise<{text: string; stamp: Stamp}> {
    this.reads++
    const read = {text: this.text, stamp: await this.#stamp()}
    const next = this.#afterReads.shift()
    if (next != null) this.edit(next, this.lastModified + 1)
    return read
  }

  async writeText(text: string): Promise<Stamp> {
    this.writes++
    this.edit(text)
    return await this.#stamp()
  }

  async #stamp(): Promise<Stamp> {
    return {
      lastModified: this.lastModified,
      size: this.text.length,
      hash: await hash(this.text)
    }
  }
}

/** each side's tab and window counts, or undefined when it doesn't ask. */
function sides(confirmation: Readonly<Confirmation>): {
  closing: [number, number] | undefined
  opening: [number, number] | undefined
} {
  return {
    closing: confirmation.closing && [
      confirmation.closing.tabs,
      confirmation.closing.wins
    ],
    opening: confirmation.opening && [
      confirmation.opening.tabs,
      confirmation.opening.wins
    ]
  }
}

/** a confirmation side's counts and its list as text. */
function side(
  change: Readonly<Change> | undefined
): {tabs: number; wins: number} | undefined {
  return change && {tabs: change.tabs, wins: change.wins}
}

/**
 * after a cancel: the file is forgotten, a later read does nothing, and the
 * browser and file stay as they were.
 */
async function expectUnlinked(
  env: Readonly<Env>,
  fileText: string,
  tabCount: number
): Promise<void> {
  await env.sync.readFromFile('Force')
  await env.sync.onBrowserEvent('Structure')
  await env.sync.flush()
  expect(env.local.has('handle')).toBe(false)
  expect(env.asked.length).toBe(1)
  expect(env.file.text).toBe(fileText)
  expect(env.urls().length).toBe(tabCount)
  expect(env.status()).toStrictEqual({
    fileName: undefined,
    lastSyncAt: undefined,
    problems: []
  })
}

function newEnv(
  browserText: string,
  fileText: string,
  confirm: 'Confirm' | 'NoConfirm' = 'NoConfirm',
  /**
   * a private window's text: syncs then go through ChromeStrip and the
   * `browser.*` calls Chrome sees.
   */
  incognitoText?: string
): Env {
  const browser = FakeBrowser.of(browserText)
  let strip: TabStrip = browser
  let touched: string[] = []
  if (incognitoText != null) {
    browser.add(incognitoText, true)
    const chrome = chromeAPI(browser)
    ;(globalThis as {browser?: typeof globalThis.browser}).browser = chrome.api
    touched = chrome.touched
    strip = new ChromeStrip()
  }
  const file = new FakeFile(fileText)
  // the prompt window, open once asked until closePrompt().
  let promptOpen = true
  const promptClosed = (): boolean => !promptOpen
  const local = new Map<string, unknown>([
    // stands in for the picked file's handle; Cancel deletes it.
    ['handle', 'picked'],
    ['dontAskLargeCloses', confirm === 'NoConfirm'],
    ['dontAskLargeOpens', confirm === 'NoConfirm']
  ])
  const session = new Map<string, unknown>()
  const backups: string[] = []
  const asked: Confirmation[] = []
  const askKinds: ConfirmKind[] = []
  let status: Status | undefined
  const reported: Status[] = []
  const store: SyncStore = {
    // fakes an async API.
    // eslint-disable-next-line @typescript-eslint/require-await
    getLocal: async <K extends keyof LocalValues>(key: K) =>
      local.get(key) as LocalValues[K] | undefined,
    // fakes an async API.
    // eslint-disable-next-line @typescript-eslint/require-await
    setLocal: async (key, val) =>
      void (val === undefined ? local.delete(key) : local.set(key, val)),
    // fakes an async API.
    // eslint-disable-next-line @typescript-eslint/require-await
    getSession: async <K extends keyof SessionValues>(key: K) =>
      session.get(key) as SessionValues[K] | undefined,
    // fakes an async API.
    // eslint-disable-next-line @typescript-eslint/require-await
    setSession: async (key, val) =>
      void (val === undefined ? session.delete(key) : session.set(key, val)),
    // fakes an async API.
    // eslint-disable-next-line @typescript-eslint/require-await
    addBackup: async (_name, text) => void backups.push(text),
    // fakes an async API.
    // eslint-disable-next-line @typescript-eslint/require-await
    getBackup: async backupID => {
      const text = backups[backupID]
      return text == null
        ? undefined
        : {id: backupID, savedAt: 0, fileName: 'linear.tabs', text}
    },
    // fakes an async API.
    // eslint-disable-next-line @typescript-eslint/require-await
    newestBackup: async () => {
      const text = backups.at(-1)
      return text == null
        ? undefined
        : {
            id: backups.length - 1,
            savedAt: 0,
            fileName: 'linear.tabs',
            text
          }
    },
    // fakes an async API.
    // eslint-disable-next-line @typescript-eslint/require-await
    queryBackups: async () =>
      backups
        .map((text, id) => ({
          id,
          savedAt: 0,
          fileName: 'linear.tabs',
          text
        }))
        .reverse(),
    // fakes an async API.
    // eslint-disable-next-line @typescript-eslint/require-await
    clearBackups: async () => void backups.splice(0)
  }
  const newSync = (settleMillis = 0): Sync =>
    new Sync(
      store,
      strip,
      {
        // fakes an async API.
        // eslint-disable-next-line @typescript-eslint/require-await
        showStatus: async next => {
          status = next
          reported.push(next)
        },
        askConfirm: async (confirmation, kind) => {
          asked.push(confirmation)
          askKinds.push(kind)
          await Promise.resolve()
          return kind !== 'Ask' && promptClosed() ? 'Closed' : 'Shown'
        }
      },
      // fakes an async API.
      // eslint-disable-next-line @typescript-eslint/require-await
      async () => (local.has('handle') ? file : undefined),
      0,
      settleMillis
    )
  const sync = newSync()
  return {
    sync,
    restartWorker: newSync,
    browser,
    file,
    asked,
    askKinds,
    backups,
    local,
    session,
    touched,
    privateURLs: () =>
      browser.wins.flatMap(win =>
        win.incognito ? win.tabs.map(tab => tab.url) : []
      ),
    closePrompt: () => {
      promptOpen = false
    },
    reload: async () => {
      session.clear()
      await sync.start('Reload', Promise.resolve())
    },
    startBrowser: async () => {
      session.clear()
      await newSync().start('Startup', Promise.resolve())
    },
    reported,
    status: () => status,
    urls: () => browser.wins.flatMap(win => win.tabs.map(tab => tab.url)),
    tabs: () =>
      browser.wins.flatMap(win =>
        win.tabs.map(tab => {
          const group = browser.groups.get(tab.groupID)
          return group ? `[${group.title}] ${tab.url}` : tab.url
        })
      ),
    loadTitles: async title => {
      for (const win of browser.wins)
        for (const tab of win.tabs) if (!tab.title) tab.title = title
      await sync.onBrowserEvent('Title')
      await sync.flush()
    },
    problems: () =>
      (status?.problems ?? []).map(problem =>
        problem.type === 'Parse'
          ? `Parse ${problem.line} ${problem.code} ${problem.text}`
          : `Failure ${problem.msg}`
      )
  }
}

// readme: Use. Chrome reports private windows to an extension allowed in
// incognito; Linear Tabs leaves them out of everything.
const privateText: string =
  'https://secret.test/ Secret\nshh\n  https://hidden.test/ Hidden\n'

test(
  'incognito: a private window never ' +
    'reaches the file, not a URL or a title',
  async () => {
    const env = newEnv(
      'https://a/ A\n',
      'https://a/ A\n',
      'NoConfirm',
      privateText
    )
    await env.sync.readFromFile('Force')
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://b/')
    await env.sync.onBrowserEvent('Structure')
    await env.sync.flush()
    expect(env.file.text).toBe('https://a/ A\nhttps://b/\n')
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
    const env = newEnv(
      'https://a/ A\nhttps://b/ B\n',
      'https://a/ A\nhttps://b/ B\n',
      'NoConfirm',
      privateText
    )
    await env.sync.readFromFile('Force')
    const before = JSON.stringify(env.browser.wins.filter(win => win.incognito))
    // a rewrite that closes, reorders, pins, and groups every tab it knows.
    env.file.edit('pinned\n  https://b/ B\nshh\n  https://c/ C\n')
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
    const env = newEnv(
      'https://a/ A\n',
      'https://a/ A\n',
      'NoConfirm',
      privateText
    )
    await env.sync.readFromFile('Force')
    env.file.edit('https://a/ A\nhttps://b/ B\n\nhttps://c/ C\n')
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
  const env = newEnv(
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
  await env.sync.onBrowserEvent('Structure')
  await env.sync.flush()
  expect(env.file.text).toBe('https://a/ A\n')
  expect(env.file.writes).toBe(0)
  expect(env.backups).toStrictEqual([])
})

test(
  'reload: an unchanged file with a browser change still pending writes ' +
    'the browser',
  async () => {
    const env = newEnv('https://a/ A\n', 'https://a/ A\n  note\n')
    await env.sync.readFromFile('Force')
    // a tab opened just before Update, within the write gap: dirty, not
    // written.
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://b/')
    await env.sync.onBrowserEvent('Structure')
    await env.reload()
    expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
    // the comment, matched to its tab again, stays.
    expect(env.file.text).toBe('https://a/ A\n  note\nhttps://b/\n')
    expect(env.asked).toStrictEqual([])
  }
)

test(
  'reload: a file edited since the ' + 'last sync wins, with the usual asks',
  async () => {
    const env = newEnv(
      'https://a/ A\nhttps://b/ B\n',
      'https://a/ A\nhttps://b/ B\n'
    )
    await env.sync.readFromFile('Force')
    await env.browser.createTab(env.browser.wins[0]!.id, 'https://c/')
    await env.sync.onBrowserEvent('Structure')
    env.file.edit('https://a/ A\n', Date.now() + 1)
    await env.reload()
    expect(env.urls()).toStrictEqual(['https://a/'])
    expect(env.file.text).toBe('https://a/ A\n')
  }
)

test('reload: a large file edit since the last sync still asks', async () => {
  const tabs = Array.from({length: 12}, (_, i) => `https://t${i}/ T\n`).join('')
  const env = newEnv(tabs, tabs, 'Confirm')
  await env.sync.readFromFile('Force')
  env.file.edit('https://t0/ T\n', Date.now() + 1)
  await env.reload()
  expect(env.asked.length).toBe(1)
  expect(env.urls().length).toBe(12)
})

test(
  'startup: the file wins even unchanged, and a nearly empty browser never ' +
    'overwrites it',
  async () => {
    const text = 'https://a/ A\nhttps://b/ B\n'
    const env = newEnv(text, text)
    await env.sync.readFromFile('Force')
    // session restore hasn't brought b back yet.
    await env.browser.closeTabs([env.browser.wins[0]!.tabs[1]!.id])
    await env.sync.onBrowserEvent('Structure')
    await env.startBrowser()
    expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
    // only the reopened tab's title, which the fake leaves blank, is written.
    expect(env.file.text).toBe('https://a/ A\nhttps://b/\n')
  }
)

for (const [first, second] of [
  ['Reload', 'Startup'],
  ['Startup', 'Reload']
] as const)
  test(
    `startup: a browser start that also reports an update, ${first} then ` +
      `${second}, reads the file and never writes the half-restored browser`,
    async () => {
      const text = 'https://a/ A\nhttps://b/ B\n'
      const env = newEnv(text, text)
      await env.sync.readFromFile('Force')
      // session restore hasn't brought b back yet.
      await env.browser.closeTabs([env.browser.wins[0]!.tabs[1]!.id])
      env.session.clear()
      const worker = env.restartWorker()
      await Promise.all([
        worker.start(first, Promise.resolve()),
        worker.start(second, Promise.resolve())
      ])
      expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
      // b stays; only its title, which the fake leaves blank, is written.
      expect(env.file.text).toBe('https://a/ A\nhttps://b/\n')
    }
  )

test(
  "startup: a write timer firing while session restore settles doesn't " +
    'write the half-restored browser',
  async () => {
    const text = 'https://a/ A\nhttps://b/ B\n'
    const env = newEnv(text, text)
    await env.sync.readFromFile('Force')
    // session restore hasn't brought b back yet, and a's restore was an event.
    await env.browser.closeTabs([env.browser.wins[0]!.tabs[1]!.id])
    env.session.clear()
    // a real wait, so the timer fires while restore settles.
    const worker = env.restartWorker(50)
    const started = worker.start('Startup', Promise.resolve())
    await worker.onBrowserEvent('Structure')
    await worker.flush()
    expect(env.file.text).toBe(text)
    await started
    expect(env.urls()).toStrictEqual(['https://a/', 'https://b/'])
  }
)

test(
  'resume: a restarted worker already syncing reads the file once, not ' +
    'again for the stopped one',
  async () => {
    const tabs = Array.from({length: 12}, (_, i) => `https://t${i}/ T\n`).join(
      ''
    )
    const env = newEnv(tabs, tabs, 'Confirm')
    await env.sync.readFromFile('Force')
    env.file.edit('https://t0/ T\n', Date.now() + 1)
    await env.sync.readFromFile('IfChanged')
    expect(env.asked.length).toBe(1)
    // left set by a worker Chrome stopped mid-sync.
    env.session.set('syncing', true)
    const worker = env.restartWorker()
    const focused = worker.onFocusChanged(env.browser.wins[0]!.id)
    await worker.resume()
    await focused
    expect(env.asked.length).toBe(2)
  }
)
