import {expect, test} from 'bun:test'
import {rejection} from '../test/rejection.ts'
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

test('store: a picked file is linked and marked as just loaded in one transaction', async () => {
  const steps: string[] = []
  const tx = Object.assign(new EventTarget(), {
    error: null,
    objectStore: () => ({
      transaction: tx,
      put: (val: string | boolean, key: string) =>
        void steps.push(`${key}=${val}`),
      delete: (key: string) => void steps.push(`delete ${key}`)
    })
  }) as unknown as IDBTransaction
  const db = Object.assign(new FakeConnDB(), {
    transaction: (name: string) => {
      steps.push(`begin ${name}`)
      return tx
    }
  }) as unknown as IDBDatabase
  const store = new Store(new Connection(async () => await Promise.resolve(db)))
  const linked = store.linkFile('b.tabs' as unknown as FileSystemFileHandle)
  await Bun.sleep(0)
  tx.dispatchEvent(new Event('complete'))
  await linked
  expect(steps).toStrictEqual([
    'begin local',
    'handle=b.tabs',
    'firstApplyPending=true',
    'delete paused'
  ])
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
