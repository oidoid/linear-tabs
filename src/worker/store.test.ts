import {expect, setSystemTime, test} from 'bun:test'
import {FakeIDB} from '../test/fake-idb.ts'
import {rejection} from '../test/rejection.ts'
import type {Confirmation, StoredValues} from './store.ts'
import {
  type Closable,
  committed,
  type Committing,
  Connection,
  idsToPrune,
  maxBackupDays,
  maxDailyBackups,
  maxHourlyBackups,
  maxNewestBackups,
  Store,
  upgradeDB,
  type UpgradingDB
} from './store.ts'

/** a local time in December 2026; day 0 is November 30. */
function at(day: number, hour: number, min: number = 0): number {
  return new Date(2026, 11, day, hour, min).getTime()
}

/** the newest backups' IDs, a milli apart, the last at now. */
function newestIDs(now: number): number[] {
  return range(maxNewestBackups).map(i => now - maxNewestBackups + 1 + i)
}

function range(count: number): number[] {
  return Array.from({length: count}, (_, i) => i)
}

// what goes of those older than the newest 50, as of the 26th at 3:30p.
for (const row of [
  {name: 'none are older', in: [], want: []},
  {
    name: 'the first each clock hour stays for a day',
    in: [at(26, 1, 5), at(26, 1, 20), at(26, 1, 59), at(26, 2), at(26, 2, 1)],
    want: [at(26, 1, 20), at(26, 1, 59), at(26, 2, 1)]
  },
  {
    name: 'the first each calendar day stays after that',
    in: [at(20, 9), at(20, 23, 59), at(21, 0), at(21, 12), at(24, 8)],
    want: [at(20, 23, 59), at(21, 12)]
  },
  {
    name: 'one exactly a day old is still hourly',
    in: [at(25, 9), at(25, 15, 29), at(25, 15, 30), at(25, 16)],
    want: [at(25, 15, 29)]
  },
  {
    name: 'one over 28 days old goes',
    in: [at(-20, 9), at(-2, 15, 29), at(-2, 15, 30), at(-1, 9)],
    want: [at(-20, 9), at(-2, 15, 29)]
  },
  {
    name: 'of 25 clock hours in a day, the oldest goes',
    in: [at(25, 15, 40), ...range(24).map(i => at(25, 16 + i))],
    want: [at(25, 15, 40)]
  },
  {
    name: 'of 28 calendar days, the oldest goes',
    in: range(28).map(i => at(-2 + i, i ? 9 : 16)),
    want: [at(-2, 16)]
  },
  {
    name: 'ones numbered from 1, with no time, go',
    in: [1, 2, 3, at(26, 9)],
    want: [1, 2, 3]
  }
])
  test(`store: past the newest 50 backups, ${row.name}`, () => {
    const ids = [...row.in, ...newestIDs(at(26, 15, 30))]
    expect(idsToPrune(ids)).toStrictEqual(row.want)
  })

for (const row of [
  {name: 'no backups', in: []},
  {name: '50 numbered from 1', in: range(50).map(i => i + 1)},
  {name: '50 years apart', in: range(50).map(i => at(-365 * (50 - i), 0))}
])
  test(`store: ${row.name}, none pruned`, () =>
    expect(idsToPrune(row.in)).toStrictEqual([]))

for (const row of [
  {name: 'back', start: new Date(2026, 9, 10)},
  {name: 'forward', start: new Date(2026, 1, 15)}
])
  test(`store: a backup a minute for 40 days, with the clocks going ${row.name}, keeps at most 101`, () => {
    const zone = process.env['TZ']
    process.env['TZ'] = 'America/New_York'
    try {
      const start = row.start.getTime()
      let ids: number[] = []
      let most = 0
      for (let i = 0; i < 40 * 24 * 60; i++) {
        ids.push(start + i * 60_000)
        const newest = ids.slice(-maxNewestBackups)
        const pruned = new Set(idsToPrune(ids))
        ids = ids.filter(id => !pruned.has(id))
        if (!Bun.deepEquals(ids.slice(-maxNewestBackups), newest))
          throw Error(`pruned one of the newest at ${i}`)
        most = Math.max(most, ids.length)
      }
      expect(most).toBe(101)
      // 27 days are kept, each its first since midnight.
      const last = ids.at(-1)!
      const days = ids.filter(id => last - id > 24 * 60 * 60_000)
      expect(days).toHaveLength(maxDailyBackups)
      expect(days.map(id => new Date(id).getHours())).toStrictEqual(
        days.map(() => 0)
      )
    } finally {
      if (zone == null) delete process.env['TZ']
      else process.env['TZ'] = zone
    }
  })

/** adds a backup at each time, and returns every ID left, oldest first. */
async function addAt(
  db: Readonly<FakeIDB>,
  store: Store,
  times: readonly number[]
): Promise<number[]> {
  try {
    for (const time of times) {
      setSystemTime(time)
      await store.addBackup('a.tabs', `${time}`)
    }
  } finally {
    setSystemTime()
  }
  return [...db.stores.get('backups')!.keys()] as number[]
}

test('store: a backup is pruned by its time, without reading any text', async () => {
  const {db, store} = await newStore()
  const newest = newestIDs(at(26, 15, 30))
  const older = [at(25, 9), at(26, 9), at(26, 9, 1)]
  await addAt(db, store, [...older, ...newest.slice(0, -1)])
  // even with some lost, one of them pruned.
  for (const id of [...older.slice(1), newest[0]!])
    db.unreadable.set(id, 'NotReadableError')
  db.gets.length = 0
  expect(await addAt(db, store, newest.slice(-1))).toStrictEqual([
    at(25, 9),
    at(26, 9),
    ...newest
  ])
  expect(db.gets).toStrictEqual([])
})

test('store: backups numbered from 1 stay until 50 are newer', async () => {
  const {db, store} = await newStore()
  const old = range(50).map(i => i + 1)
  for (const id of old)
    db.stores.get('backups')!.set(id, {id, savedAt: id, text: 'a'})
  const times = newestIDs(at(26, 15, 30))
  expect(await addAt(db, store, times.slice(0, 1))).toStrictEqual([
    ...old.slice(1),
    times[0]!
  ])
  expect(await addAt(db, store, times.slice(1))).toStrictEqual(times)
})

test('store: backups stay in order, and none go, when the clock is set back', async () => {
  const {db, store} = await newStore()
  const days = range(20).map(i => at(1 + i, 9))
  const last = at(20, 9)
  const ids = await addAt(db, store, [...days, at(-300, 9), at(-300, 9)])
  expect(ids).toStrictEqual([...days, last + 1, last + 2])
  const [newest] = await store.queryBackups()
  expect(newest).toHaveProperty('savedAt', at(-300, 9))
  // with 50 newer, still none do.
  const later = range(48).map(i => at(-300, 9, i))
  expect((await addAt(db, store, later)).slice(0, 20)).toStrictEqual(days)
})

test('store: the newest 50 backups stay when the clock is set forward', async () => {
  const {db, store} = await newStore()
  const times = range(60).map(i => at(26, 9, i))
  expect(await addAt(db, store, [...times, at(400, 9)])).toStrictEqual([
    ...times.slice(-49),
    at(400, 9)
  ])
})

test('store: the options page and privacy policy say which backups are kept', async () => {
  const [options, policy] = await Promise.all(
    ['public/opts.html', 'store/privacy.md'].map(async path =>
      (
        await Bun.file(new URL(`../../${path}`, import.meta.url)).text()
      ).replace(/\s+/g, ' ')
    )
  )
  expect(options).toInclude(
    `the last ${maxNewestBackups} writes, then hourly for a day and daily for ${maxBackupDays} days.`
  )
  const older = maxHourlyBackups + maxDailyBackups
  expect(policy).toInclude(
    `**Up to ${maxNewestBackups + older} backups** of the file's earlier text: the newest ${maxNewestBackups}, however old, and up to ${older} more, which the next backup deletes once they're over ${maxBackupDays} days old.`
  )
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
  const [, b, c] = [...db.stores.get('backups')!.keys()]
  db.unreadable.set(b!, 'NotReadableError')
  const texts = async (): Promise<string[]> =>
    (await store.queryBackups()).map(backup => backup.text)
  expect(await texts()).toStrictEqual(['c', 'a'])
  expect(await store.newestBackup()).toHaveProperty('text', 'c')
  db.unreadable.set(c!, 'NotReadableError')
  expect(await texts()).toStrictEqual(['a'])
  expect(await store.newestBackup()).toBeUndefined()
})

test('store: new backups are read without the known ones, in one transaction', async () => {
  const {db, store} = await newStore()
  for (const text of ['a', 'b', 'c', 'd']) await store.addBackup('a.tabs', text)
  const [a, b, c, d] = [...db.stores.get('backups')!.keys()] as number[]
  db.unreadable.set(c!, 'NotReadableError')
  db.gets.length = db.transactions.length = 0
  const {ids, added} = await store.queryNewBackups(new Set([a!]))
  expect(ids).toStrictEqual([d!, c!, b!, a!])
  expect(added.map(backup => backup.text)).toStrictEqual(['d', 'b'])
  expect(db.gets).toStrictEqual([d!, c!, b!])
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
