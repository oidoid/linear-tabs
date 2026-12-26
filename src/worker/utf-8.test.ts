// a file that isn't UTF-8, over the whole worker.
import {expect, test} from 'bun:test'
import {strip} from '../test/strip.ts'
import {WorkerEnv} from '../test/worker-env.ts'
import type {Msg} from './msgs.ts'
import type {Status} from './store.ts'

const notUTF8: string = "linear.tabs isn't UTF-8. Save it as UTF-8 to sync it."
/** a and a Latin-1 comment, without b. */
const latin1: Readonly<Uint8Array<ArrayBuffer>> = Uint8Array.from(
  'https://a/ A\n  caf\u00e9\n',
  char => char.charCodeAt(0)
)

/** a synced worker, which can only show windows it opens itself. */
async function newWorker(): Promise<WorkerEnv> {
  return await WorkerEnv.new(strip`a b`, 'popup', strip`p`)
}

function urls(env: WorkerEnv): string[] {
  return env.browser.wins[0]!.tabs.map(tab => tab.url)
}

function problems(env: WorkerEnv): string[] {
  return ((env.stored('status') as Status | undefined)?.problems ?? []).map(
    problem => problem.msg
  )
}

async function waitForError(env: WorkerEnv): Promise<void> {
  await env.waitFor(() => problems(env).includes(notUTF8), 'the error')
}

/** neither the file, the browser, nor the backups took anything from it. */
function expectUntouched(env: WorkerEnv): void {
  expect(problems(env)).toStrictEqual([notUTF8])
  expect(env.file.bin).toStrictEqual(latin1)
  expect(env.file.writes).toStrictEqual([])
  expect(env.db.stores.get('backups')!.size).toBe(0)
  expect(env.stored('pendingConfirm')).toBeUndefined()
}

/** opens a tab, and waits past when its line would be written. */
async function openTab(env: WorkerEnv, url: string): Promise<void> {
  const tabID = await env.browser.createTab(env.browser.wins[0]!.id, url)
  const {tabs} = await env.query(env.browser.wins[0]!.id)
  await env.fire(
    'tabs.onCreated',
    tabs.find(tab => tab.id === tabID)
  )
  await Bun.sleep(100)
}

test("UTF-8: a save that isn't pauses syncing, and one that is resumes it", async () => {
  await using env = await newWorker()
  env.file.edit(latin1)
  await waitForError(env)
  await openTab(env, 'https://c/')
  expectUntouched(env)
  expect(urls(env)).toStrictEqual(['https://a/', 'https://b/', 'https://c/'])

  env.file.edit('https://a/ A\n  caf\u00e9 \u65e5\u672c\nhttps://b/ B\n')
  await env.waitFor(() => env.file.text.includes('https://c/'), 'the write')
  expect(env.file.text).toBe(
    'https://a/ A\n  caf\u00e9 \u65e5\u672c\nhttps://b/ B\nhttps://c/\n'
  )
  await env.waitFor(() => !problems(env).length, 'the error to clear')
})

test("UTF-8: a save that isn't, landing during a write, is kept", async () => {
  await using env = await newWorker()
  const createWritable = env.file.createWritable.bind(env.file)
  env.file.createWritable = async () => {
    env.file.edit(latin1)
    return await createWritable()
  }
  await openTab(env, 'https://c/')
  await waitForError(env)
  expect(env.file.bin).toStrictEqual(latin1)
  expect(env.file.writes).toStrictEqual([])
  expect(urls(env)).toStrictEqual(['https://a/', 'https://b/', 'https://c/'])
})

test("UTF-8: polling a file that isn't stores and shows its error once", async () => {
  await using env = await newWorker()
  env.file.edit(latin1)
  await waitForError(env)
  await Bun.sleep(50)
  const {length: puts} = env.db.puts
  const {length: shown} = env.shown
  await Bun.sleep(100) // about five polls.
  expect(env.db.puts.length).toBe(puts)
  expect(env.shown.length).toBe(shown)
})

for (const row of [
  {name: 'Open File…', msg: {type: 'Picked'}, manual: false},
  {
    name: 'Open File… on the same file',
    msg: {type: 'Regranted'},
    manual: false
  },
  {name: 'Open File… in manual sync', msg: {type: 'Picked'}, manual: true},
  {name: 'Read File…', msg: {type: 'Read'}, manual: true},
  {name: 'Write File…', msg: {type: 'Write'}, manual: true},
  {name: 'ending manual sync', msg: {type: 'EndManualSync'}, manual: true},
  {name: 'Restore…', msg: {type: 'Restore', backupID: 1}, manual: true},
  {name: 'a browser start', msg: undefined, manual: false}
] satisfies {name: string; msg: Msg | undefined; manual: boolean}[])
  test(`UTF-8: ${row.name} leaves a file that isn't alone`, async () => {
    await using env = await newWorker()
    env.db.stores.get('local')!.set('manualSyncOnly', row.manual)
    env.file.edit(latin1)
    if (row.msg) await env.fire('runtime.onMessage', row.msg)
    else await env.fire('runtime.onStartup')
    await waitForError(env)
    expectUntouched(env)
    expect(urls(env)).toStrictEqual(['https://a/', 'https://b/'])
  })
