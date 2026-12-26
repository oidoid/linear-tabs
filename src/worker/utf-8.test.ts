// a file that isn't UTF-8, over the whole worker.
import {expect, test} from 'bun:test'
import {strip} from '../test/strip.ts'
import {WorkerEnv} from '../test/worker-env.ts'
import {confirmScope} from './confirm-scope.ts'
import type {Msg} from './msgs.ts'
import type {Backup, Confirmation, Status} from './store.ts'

const notUTF8: string = "linear.tabs isn't UTF-8. Save it as UTF-8 to sync it."
/** a and a Latin-1 comment, without b. */
const latin1: Readonly<Uint8Array<ArrayBuffer>> = Uint8Array.from(
  'https://a/ A\n  caf\u00e9\n',
  char => char.charCodeAt(0)
)

/** as damaged and as long, but another byte. */
const latin1Edited: Readonly<Uint8Array<ArrayBuffer>> = latin1.map(byte =>
  byte === 0xe9 ? 0xe8 : byte
)
/** closes b and opens c. */
const backupText: string = strip`a c`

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

function question(env: WorkerEnv): Confirmation | undefined {
  return env.stored('pendingConfirm') as Confirmation | undefined
}

function backupTexts(env: WorkerEnv): string[] {
  return [...env.db.stores.get('backups')!.values()].map(
    backup => (backup as Backup).text
  )
}

async function pressRestore(env: WorkerEnv): Promise<void> {
  await env.fire('runtime.onMessage', {type: 'Restore', backupID: 1})
}

async function answer(env: WorkerEnv, ok: boolean): Promise<void> {
  const key = confirmScope(question(env)!)
  await env.fire('runtime.onMessage', {type: 'ConfirmAnswer', key, ok})
}

/** a file that isn't UTF-8, its error shown, and one backup. */
async function newDamaged(manual: boolean = false): Promise<WorkerEnv> {
  const env = await newWorker()
  env.db.stores.get('local')!.set('manualSyncOnly', manual)
  const backup = {id: 1, savedAt: 1, filename: 'linear.tabs', text: backupText}
  env.db.stores.get('backups')!.set(1, backup)
  env.file.edit(latin1)
  // nothing polls in manual sync.
  if (manual) await env.fire('runtime.onMessage', {type: 'Read'})
  await waitForError(env)
  return env
}

/** `newDamaged()`, with Restore…'s question waiting. */
async function newAsked(manual: boolean = false): Promise<WorkerEnv> {
  const env = await newDamaged(manual)
  await pressRestore(env)
  return env
}

/** the backup is in the file and the browser, and the error is gone. */
function expectRestored(env: WorkerEnv): void {
  expect(env.file.text).toBe(backupText)
  expect(urls(env)).toStrictEqual(['https://a/', 'https://c/'])
  expect(problems(env)).toStrictEqual([])
  expect(question(env)).toBeUndefined()
  // the browser's b is kept, but no damaged copy of the file is.
  expect(backupTexts(env)).toStrictEqual([backupText, strip`a b`])
}

for (const manual of [false, true])
  test(`UTF-8: Restore… replaces a file that isn't once you Apply${manual ? ', in manual sync' : ', and syncing resumes'}`, async () => {
    await using env = await newAsked(manual)
    // polls that can't read the file leave the question up.
    await Bun.sleep(100)
    expect(question(env)).toMatchObject({
      closing: {tabs: 1, wins: 0},
      opening: {tabs: 1, wins: 0},
      origin: {type: 'Restore', notUTF8: true}
    })
    expect(env.file.bin).toStrictEqual(latin1)
    expect(urls(env)).toStrictEqual(['https://a/', 'https://b/'])
    await answer(env, true)
    expectRestored(env)
    if (!manual) await env.syncTab('https://d/')
  })

test("UTF-8: Cancel on Restore… leaves a file that isn't alone", async () => {
  await using env = await newAsked()
  await answer(env, false)
  expect(question(env)).toBeUndefined()
  expect(problems(env)).toStrictEqual([notUTF8])
  expect(env.file.bin).toStrictEqual(latin1)
  expect(env.file.writes).toStrictEqual([])
  expect(backupTexts(env)).toStrictEqual([backupText])
  expect(urls(env)).toStrictEqual(['https://a/', 'https://b/'])
  expect(env.stored('handle')).toBe(env.file)
})

for (const row of [
  {name: 'saved with another bad byte', from: latin1, to: latin1Edited},
  {name: 'damaged', from: strip`a b`, to: latin1}
])
  test(`UTF-8: Restore… asks again if the file is ${row.name} before Apply`, async () => {
    // manual, so no poll sees the save first.
    await using env = await newDamaged(true)
    env.file.edit(row.from)
    await pressRestore(env)
    env.file.edit(row.to)
    await answer(env, true)
    expect(question(env)?.origin).toMatchObject({notUTF8: true})
    expect(env.file.bin).toStrictEqual(row.to)
    expect(env.file.writes).toStrictEqual([])
    expect(urls(env)).toStrictEqual(['https://a/', 'https://b/'])
    await answer(env, true)
    expectRestored(env)
  })

test("UTF-8: a save as Restore… writes over a file that isn't asks again", async () => {
  await using env = await newAsked(true)
  const createWritable = env.file.createWritable.bind(env.file)
  env.file.createWritable = async () => {
    env.file.createWritable = createWritable
    env.file.edit(latin1Edited)
    return await createWritable()
  }
  await answer(env, true)
  expect(question(env)?.origin).toMatchObject({notUTF8: true})
  expect(env.file.bin).toStrictEqual(latin1Edited)
  await answer(env, true)
  expectRestored(env)
})

test("UTF-8: Restore… refuses a file that's gone, asked about or not", async () => {
  await using env = await newAsked(true)
  const gone = new DOMException('Not found.', 'NotFoundError')
  env.file.getFile = async () => await Promise.reject(gone)
  await answer(env, true)
  for (let i = 0; i < 2; i++) {
    expect(problems(env)).toStrictEqual(['Not found.'])
    expect(question(env)).toBeUndefined()
    expect(env.file.writes).toStrictEqual([])
    expect(urls(env)).toStrictEqual(['https://a/', 'https://b/'])
    await pressRestore(env)
  }
})

for (const manual of [false, true])
  test(`UTF-8: Restore… replaces a file that isn't, just picked${manual ? ' in manual sync' : ''}, asking once`, async () => {
    await using env = await newDamaged(manual)
    await env.fire('runtime.onMessage', {type: 'Picked'})
    expect(problems(env)).toStrictEqual([notUTF8])
    await pressRestore(env)
    await answer(env, true)
    expectRestored(env)
  })

test("UTF-8: Restore… replaces an edit's question once the file isn't", async () => {
  await using env = await newDamaged()
  env.db.stores.get('local')!.set('dontAskBigApplies', false)
  const many = Array.from({length: 12}, (_, i) => `https://t${i}/ T\n`).join('')
  env.file.edit(many)
  await env.waitFor(() => question(env)?.origin.type === 'Edit', 'the question')
  env.file.edit(latin1)
  await waitForError(env)
  await pressRestore(env)
  expect(question(env)?.origin.type).toBe('Restore')
  await answer(env, true)
  expectRestored(env)
})
