// Chromium losing a big stored value, over the whole worker.
import {expect, test} from 'bun:test'
import {strip} from '../test/strip.ts'
import {WorkerEnv} from '../test/worker-env.ts'
import type {Confirmation} from './store.ts'

const lostError: string = 'NotReadableError'

/** a synced worker, which can only show windows it opens itself. */
async function newWorker(text: string): Promise<WorkerEnv> {
  return await WorkerEnv.new(text, 'popup', strip`p`)
}

function urls(env: WorkerEnv): string[] {
  return env.browser.wins[0]!.tabs.map(tab => tab.url)
}

/** what the question waiting lists closing, once one waits. */
async function closing(env: WorkerEnv): Promise<string[]> {
  await env.waitFor(() => env.stored('pendingConfirm') != null, 'a question')
  const {lines} = env.stored('pendingConfirm') as Confirmation
  return lines.filter(ln => ln.mark === '-').map(ln => ln.text)
}

for (const key of [
  'rawBase',
  'commentsByTabID',
  'gapsByWinID',
  'urlsByTabID',
  'status',
  'the newest backup'
])
  test(`lost data: syncing goes on without ${key}`, async () => {
    await using env = await newWorker('https://a/ A\n  note\nhttps://b/ B\n')
    await env.syncTab('https://c/') // makes a backup.
    const backupID = [...env.db.stores.get('backups')!.keys()].at(-1)!
    env.db.unreadable.set(key.includes(' ') ? backupID : key, lostError)
    await env.syncTab('https://d/')
    expect(env.file.text).toBe(
      'https://a/ A\n  note\nhttps://b/ B\nhttps://c/\nhttps://d/\n'
    )
  })

test('lost data: a save asks before closing a tab opened while paused', async () => {
  await using env = await newWorker(strip`a b`)
  env.file.edit('nope\n')
  await env.waitFor(() => env.stored('paused') === true, 'the pause')
  await env.browser.createTab(env.browser.wins[0]!.id, 'https://mine/')
  env.db.unreadable.set('rawBase', lostError)
  env.file.edit(strip`a b c`)
  expect(await closing(env)).toStrictEqual(['https://mine/'])
  expect(urls(env)).toStrictEqual(['https://a/', 'https://b/', 'https://mine/'])
})

test('lost data: a lost question is asked again', async () => {
  await using env = await newWorker(strip`a b`)
  env.db.unreadable.set('rawBase', lostError)
  env.file.edit(strip`a`)
  expect(await closing(env)).toStrictEqual(['https://b/ B'])
  env.db.stores.get('session')!.set('pendingConfirm', undefined)
  env.db.unreadable.set('pendingConfirm', lostError)
  expect(await closing(env)).toStrictEqual(['https://b/ B'])
  expect(urls(env)).toStrictEqual(['https://a/', 'https://b/'])
})

test('lost data: an error that may pass shows on the badge until it does', async () => {
  await using env = await newWorker(strip`a b`)
  const base = env.stored('rawBase')
  const badges = (): unknown[] =>
    env.shown.flatMap(shown =>
      Array.isArray(shown) && shown[0] === 'badge'
        ? [(shown[1] as {text: string}).text]
        : []
    )
  env.db.unreadable.set('rawBase', 'UnknownError')
  await env.waitFor(() => badges().at(-1) === '!', 'the error')
  expect(env.stored('rawBase')).toBe(base)
  env.db.unreadable.clear()
  await env.waitFor(() => badges().at(-1) === '', 'the badge to clear')
  await env.syncTab('https://c/')
})
