import {expect, test} from 'bun:test'
import {FakeIDB} from '../test/fake-idb.ts'
import {rejection} from '../test/rejection.ts'
import type {StoredValues} from './store.ts'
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
