import {expect, test} from 'bun:test'
import {FakeIDB} from '../test/fake-idb.ts'
import {rejection} from '../test/rejection.ts'
import type {Confirmation, StoredValues} from './store.ts'
import {
  type Closable,
  committed,
  type Committing,
  Connection,
  keysToPrune,
  maxBackups,
  Store,
  upgradeDB,
  type UpgradingDB
} from './store.ts'

test('store: 50 backups are kept, the oldest pruned first', () => {
  expect(maxBackups).toBe(50)
  const keys = (count: number): number[] =>
    Array.from({length: count}, (_, i) => i + 1)
  expect(keysToPrune(keys(50))).toStrictEqual([])
  expect(keysToPrune(keys(51))).toStrictEqual([1])
  expect(keysToPrune(keys(53))).toStrictEqual([1, 2, 3])
})

test('store: the options page says how many backups it keeps', async () => {
  const options = await Bun.file(
    new URL('../../public/opts.html', import.meta.url)
  ).text()
  expect(options).toInclude(`the last ${maxBackups} writes.`)
})

/** an IndexedDB database's stores, by name, as `upgradeDB()` sees them. */
type FakeStore = {keyPath: string | undefined; rows: unknown[]}

function fakeDB(stores: Map<string, FakeStore>): UpgradingDB {
  return {
    createObjectStore: (name, opts) =>
      void stores.set(name, {keyPath: opts?.keyPath, rows: []})
  }
}

test('store: a new database gets local, session, and backups by id', () => {
  const stores = new Map<string, FakeStore>()
  upgradeDB(fakeDB(stores))
  expect(Object.fromEntries(stores)).toStrictEqual({
    local: {keyPath: undefined, rows: []},
    session: {keyPath: undefined, rows: []},
    backups: {keyPath: 'id', rows: []}
  })
})

test(
  'store: a backup write settles when its transaction commits or ' + 'aborts',
  async () => {
    const transaction = (): Committing & EventTarget =>
      Object.assign(new EventTarget(), {error: null})
    const ok = transaction()
    const saved = committed(ok)
    ok.dispatchEvent(new Event('complete'))
    expect(await saved).toBeUndefined()
    for (const type of ['error', 'abort']) {
      const failed = transaction()
      const lost = committed(failed)
      failed.dispatchEvent(new Event(type))
      expect(await rejection(lost)).toStrictEqual(
        Error('IndexedDB write failed')
      )
    }
  }
)

const stored: Readonly<StoredValues> = {
  stamp: {lastModified: 1, size: 2, hash: 'h'},
  rawBase: 'https://a/ A\n',
  syncedHash: 'h',
  writing: 6,
  paused: true,
  disableBackups: true,
  promptWinID: 3,
  urlsByTabID: new Map([[4, 'https://a/']])
}

/** a store holding vals. */
async function newStore(): Promise<{db: FakeIDB; store: Store}> {
  const db = new FakeIDB()
  const store = new Store(
    new Connection(async () => await Promise.resolve(db.api))
  )
  await store.update(() => ({state: stored}))
  db.transactions.splice(0)
  return {db, store}
}

/** every value stored, by key. */
function readStored(db: Readonly<FakeIDB>): {[key: string]: unknown} {
  return Object.fromEntries(
    [...db.stores.values()].flatMap(store => [...store])
  )
}

test('store: a picked file is linked and marked as just loaded in one transaction', async () => {
  const {db, store} = await newStore()
  await store.linkFile('b.tabs' as unknown as FileSystemFileHandle)
  expect(db.transactions).toStrictEqual(['readwrite local session'])
  // nothing of the last file's stays, eg its pause.
  expect(readStored(db)).toStrictEqual({
    handle: 'b.tabs',
    pick: 1,
    firstApplyPending: true,
    disableBackups: true,
    promptWinID: 3
  })
})

test('store: an update reads every value and stores what changed in one transaction', async () => {
  const {db, store} = await newStore()
  let read: StoredValues | undefined
  const {changed, effect} = await store.update(vals => {
    read = vals
    const state = {
      ...vals,
      rawBase: 'new',
      syncedHash: undefined,
      promptWinID: 5
    }
    return {state, effect: 'Write'}
  })
  // toEqual(), since a value not stored is undefined.
  expect(read).toEqual(stored)
  expect(db.transactions).toStrictEqual(['readwrite local session'])
  expect(changed).toStrictEqual(['rawBase', 'syncedHash', 'promptWinID'])
  expect(effect).toBe('Write')
  const {syncedHash: _, ...rest} = stored
  expect(readStored(db)).toStrictEqual({
    ...rest,
    rawBase: 'new',
    promptWinID: 5
  })
})

for (const row of [
  {name: 'whose step throws', fails: false},
  {name: 'that fails, eg with the disk full,', fails: true}
])
  test(`store: an update ${row.name} stores nothing`, async () => {
    const {db, store} = await newStore()
    db.failsNext = row.fails
    const updated = store.update(vals => {
      if (!row.fails) throw Error('step')
      return {state: {...vals, rawBase: 'new', promptWinID: 5}}
    })
    expect(await rejection(updated)).toBeInstanceOf(
      row.fails ? DOMException : Error
    )
    expect(readStored(db)).toStrictEqual({...stored})
  })

test("store: an update leaves a page's picked handle alone, unread, so it isn't held", async () => {
  const {db, store} = await newStore()
  await store.setSession('picked', 'a.tabs' as unknown as FileSystemFileHandle)
  const {state} = await store.update(vals => ({state: vals}))
  expect(state).not.toHaveProperty('picked')
  expect(readStored(db)).toHaveProperty('picked', 'a.tabs')
})

for (const row of [
  {key: 'urlsByTabID', want: {}},
  // so a changed file asks before it closes a tab.
  {key: 'rawBase', want: {firstApplyPending: true}},
  // so the file is read, and asks, again.
  {key: 'pendingConfirm', want: {stamp: undefined}}
] as const)
  test(`store: an update goes on without a lost ${row.key}, and deletes it`, async () => {
    const {db, store} = await newStore()
    await store.setSession('pendingConfirm', {} as Confirmation)
    db.unreadable.set(row.key, 'NotReadableError')
    const {state} = await store.update(vals => ({
      state: {...vals, promptWinID: 5}
    }))
    const want: {[key: string]: unknown} = {
      ...stored,
      pendingConfirm: {},
      ...row.want,
      [row.key]: undefined,
      promptWinID: 5
    }
    // toEqual(), since a value not stored is undefined.
    expect<object>(state).toEqual(want)
    expect(readStored(db)).toEqual(want)
  })

for (const row of [
  {name: 'before a lost value is deleted', transactions: 1},
  {name: 'once a lost value is deleted', transactions: 2}
])
  test(`store: stopped ${row.name}, the next worker still asks first`, async () => {
    const {db, store} = await newStore()
    const transaction = db.transaction.bind(db)
    let left = row.transactions
    db.transaction = (...args) => {
      if (!left--) throw Error('stopped')
      return transaction(...args)
    }
    db.unreadable.set('rawBase', 'NotReadableError')
    const update = store.update(vals => ({state: vals}))
    expect(await rejection(update)).toStrictEqual(Error('stopped'))
    db.transaction = transaction
    const next = new Store(
      new Connection(async () => await Promise.resolve(db.api))
    )
    const {state} = await next.update(vals => ({state: vals}))
    expect(state.rawBase).toBeUndefined()
    expect(state.firstApplyPending).toBe(true)
  })

test('store: a value that fails to read for now is kept, and nothing is stored', async () => {
  const {db, store} = await newStore()
  db.unreadable.set('rawBase', 'UnknownError')
  // even with another lost.
  db.unreadable.set('urlsByTabID', 'NotReadableError')
  const update = store.update(vals => ({state: {...vals, promptWinID: 5}}))
  expect(await rejection(update)).toHaveProperty('name', 'UnknownError')
  expect(readStored(db)).toStrictEqual({...stored})
  db.unreadable.clear()
  const {state} = await store.update(vals => ({state: vals}))
  expect(state).toEqual(stored)
})

test('store: a lost value reads as none', async () => {
  const {db, store} = await newStore()
  db.unreadable.set('rawBase', 'NotReadableError')
  db.unreadable.set('urlsByTabID', 'NotReadableError')
  expect(await store.getLocal('rawBase')).toBeUndefined()
  expect(await store.getSession('urlsByTabID')).toBeUndefined()
})

test('store: a lost backup hides none of the others', async () => {
  const {db, store} = await newStore()
  for (const text of ['a', 'b', 'c']) await store.addBackup('a.tabs', text)
  db.unreadable.set(2, 'NotReadableError')
  const texts = async (): Promise<string[]> =>
    (await store.queryBackups()).map(backup => backup.text)
  expect(await texts()).toStrictEqual(['c', 'a'])
  expect(await store.newestBackup()).toHaveProperty('text', 'c')
  db.unreadable.set(3, 'NotReadableError')
  expect(await texts()).toStrictEqual(['a'])
  expect(await store.newestBackup()).toBeUndefined()
})

test('store: new backups are read without the known ones, in one transaction', async () => {
  const {db, store} = await newStore()
  for (const text of ['a', 'b', 'c', 'd']) await store.addBackup('a.tabs', text)
  db.unreadable.set(3, 'NotReadableError')
  db.gets.length = db.transactions.length = 0
  const {ids, added} = await store.queryNewBackups(new Set([1]))
  expect(ids).toStrictEqual([4, 3, 2, 1])
  expect(added.map(backup => backup.text)).toStrictEqual(['d', 'b'])
  expect(db.gets).toStrictEqual([4, 3, 2])
  expect(db.transactions).toStrictEqual(['readonly backups'])
})

for (const row of [
  // the last browser's base would make this one's missing tabs closed ones.
  // a write cut short by the quit is still known.
  {
    kind: 'Startup',
    want: ['syncedHash', 'writing', 'paused', 'disableBackups']
  },
  {
    kind: 'Reload',
    want: [
      'stamp',
      'rawBase',
      'syncedHash',
      'writing',
      'paused',
      'disableBackups'
    ]
  }
] as const)
  test(`store: a ${row.kind} clears the session, with what its browser agreed on, in one transaction`, async () => {
    const {db, store} = await newStore()
    await store.clearSession(row.kind)
    expect(db.transactions).toStrictEqual(['readwrite local session'])
    expect(Object.keys(readStored(db)).toSorted()).toStrictEqual(
      row.want.toSorted()
    )
  })

/** a database that only records its listeners and whether it's closed. */
class FakeConnDB implements Closable {
  readonly listeners: Map<string, () => void> = new Map()
  closed: boolean = false

  addEventListener(
    type: 'close' | 'versionchange',
    listener: () => void
  ): void {
    this.listeners.set(type, listener)
  }

  close(): void {
    this.closed = true
  }
}

test(
  "store: a connection the browser closes, eg on clearing the extension's " +
    'data, opens again on next use',
  async () => {
    const opened: FakeConnDB[] = []
    const conn = new Connection(async () => {
      opened.push(new FakeConnDB())
      return await Promise.resolve(opened.at(-1)!)
    })
    const first = await conn.get()
    expect(await conn.get()).toBe(first)
    first.listeners.get('close')!()
    expect(await conn.get()).not.toBe(first)
    expect(opened).toHaveLength(2)
  }
)

test(
  'store: a connection closes itself for another context deleting or ' +
    'upgrading the database, then opens again',
  async () => {
    const conn = new Connection(
      async () => await Promise.resolve(new FakeConnDB())
    )
    const first = await conn.get()
    first.listeners.get('versionchange')!()
    expect(first.closed).toBe(true)
    expect(await conn.get()).not.toBe(first)
  }
)

test('store: a failed open is tried again on the next use', async () => {
  let fails = 1
  const conn = new Connection(async () => {
    if (fails-- > 0) throw Error('UnknownError')
    return await Promise.resolve(new FakeConnDB())
  })
  expect(await rejection(conn.get())).toStrictEqual(Error('UnknownError'))
  expect(await conn.get()).toBeInstanceOf(FakeConnDB)
})
