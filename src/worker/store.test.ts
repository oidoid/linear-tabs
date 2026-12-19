import {expect, test} from 'bun:test'
import {keysToPrune, maxBackups, upgradeDB, type UpgradingDB} from './store.ts'

test('store: 50 backups are kept, the oldest pruned first', () => {
  expect(maxBackups).toBe(50)
  const keys = (count: number): number[] =>
    Array.from({length: count}, (_, i) => i + 1)
  expect(keysToPrune(keys(50))).toStrictEqual([])
  expect(keysToPrune(keys(51))).toStrictEqual([1])
  expect(keysToPrune(keys(53))).toStrictEqual([1, 2, 3])
})

/** an IndexedDB database's stores, by name, as `upgradeDB()` sees them. */
type FakeStore = {keyPath: string | undefined; rows: unknown[]}

function fakeDB(stores: Map<string, FakeStore>): UpgradingDB {
  return {
    objectStoreNames: {contains: name => stores.has(name)},
    createObjectStore: (name, opts) =>
      void stores.set(name, {keyPath: opts?.keyPath, rows: []}),
    deleteObjectStore: name => void stores.delete(name)
  }
}

test(
  'store: a new database gets local, session, and backups ' + 'keyed by id',
  () => {
    const stores = new Map<string, FakeStore>()
    upgradeDB(fakeDB(stores), 0)
    expect(Object.fromEntries(stores)).toStrictEqual({
      local: {keyPath: undefined, rows: []},
      session: {keyPath: undefined, rows: []},
      backups: {keyPath: 'id', rows: []}
    })
  }
)

test(
  'store: a version 1 database drops its backups for a store ' + 'keyed by id',
  () => {
    const stores = new Map<string, FakeStore>([
      ['local', {keyPath: undefined, rows: ['handle']}],
      ['session', {keyPath: undefined, rows: ['gaps']}],
      ['backups', {keyPath: 'backupID', rows: [{backupID: 1, text: 'a'}]}]
    ])
    upgradeDB(fakeDB(stores), 1)
    expect(Object.fromEntries(stores)).toStrictEqual({
      local: {keyPath: undefined, rows: ['handle']},
      session: {keyPath: undefined, rows: ['gaps']},
      backups: {keyPath: 'id', rows: []}
    })
  }
)

test('store: a version 2 database keeps its backups', () => {
  const backups: FakeStore = {keyPath: 'id', rows: [{id: 1, text: 'a'}]}
  const stores = new Map<string, FakeStore>([
    ['local', {keyPath: undefined, rows: []}],
    ['session', {keyPath: undefined, rows: []}],
    ['backups', backups]
  ])
  upgradeDB(fakeDB(stores), 2)
  expect(stores.get('backups')).toBe(backups)
})
