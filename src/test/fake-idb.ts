import {upgradeDB} from '../worker/store.ts'
import {FakeHandle} from './fake-handle.ts'

/**
 * the part of an IndexedDB database `Store` uses, in memory. as in a real one, a transaction takes requests only until it has none
 * left, and one that aborts leaves every value as it was.
 */
export class FakeIDB {
  /** each store's values by key, which is a number only for a backup. */
  readonly stores: Map<string, Map<string | number, unknown>> = new Map()
  /** every value ever stored, even one since replaced. */
  readonly puts: unknown[] = []
  /** every key a value was ever read, stored, or deleted by. */
  readonly keys: Set<string | number> = new Set()
  /** the key of every value read, but for a cursor's. */
  readonly gets: (string | number)[] = []
  /** each transaction so far, as its mode and stores. */
  readonly transactions: string[] = []
  /** the next transaction aborts, as when the disk is full. */
  failsNext: boolean = false
  /**
   * the error reading a value fails with, by key or backup ID, until it's
   * stored again or deleted: `NotReadableError` for one Chromium lost.
   */
  readonly unreadable: Map<string | number, string> = new Map()

  constructor() {
    upgradeDB({createObjectStore: name => this.stores.set(name, new Map())})
  }

  /** this, as the type `Connection` opens. */
  get api(): IDBDatabase {
    return this as unknown as IDBDatabase
  }

  addEventListener(): void {}

  transaction(names: string | string[], mode: IDBTransactionMode): unknown {
    this.transactions.push(`${mode} ${[names].flat().join(' ')}`)
    const before = [names]
      .flat()
      .map(name => [name, new Map(this.stores.get(name))] as const)
    const fails = this.failsNext
    this.failsNext = false
    let isOver = false
    let hasFailed = false
    const end = (type: 'abort' | 'complete'): void => {
      if (isOver) return
      isOver = true
      if (type === 'abort')
        for (const [name, vals] of before) this.stores.set(name, vals)
      tx.dispatchEvent(new Event(type))
    }
    const request = (result: unknown, error?: DOMException): EventTarget => {
      if (isOver) throw new DOMException('over', 'TransactionInactiveError')
      const req = Object.assign(new EventTarget(), {result, error})
      // after its caller listens.
      queueMicrotask(() => {
        if (isOver) req.error = new DOMException('aborted', 'AbortError')
        if (!req.error) return void req.dispatchEvent(new Event('success'))
        hasFailed = true
        // aborts the rest unless it's handled.
        const ev = new Event('error', {cancelable: true})
        if (req.dispatchEvent(ev)) end('abort')
      })
      return req
    }
    const read = (key: string | number, result: unknown): EventTarget => {
      const name = this.unreadable.get(key)
      return request(
        result,
        name == null ? undefined : new DOMException(`can't read ${key}`, name)
      )
    }
    const tx = Object.assign(new EventTarget(), {
      error: fails ? new DOMException('full', 'QuotaExceededError') : null,
      abort: () => end('abort'),
      objectStore: (name: string) => {
        const store = this.stores.get(name)!
        const put = (val: unknown, key: string | number): EventTarget => {
          this.keys.add(key)
          this.puts.push(clone(val))
          this.unreadable.delete(key)
          return request(void store.set(key, clone(val)))
        }
        return {
          transaction: tx,
          get: (key: string | number) => {
            this.keys.add(key)
            this.gets.push(key)
            return read(key, clone(store.get(key)))
          },
          put,
          add: (val: {id: number}) => put(val, val.id),
          getAllKeys: () => request([...store.keys()]),
          openCursor: () => {
            const [key, val] = [...store].at(-1) ?? []
            return key == null ? request(null) : read(key, {value: clone(val)})
          },
          delete: (key: string | number) => {
            this.keys.add(key)
            this.unreadable.delete(key)
            return request(void store.delete(key))
          },
          clear: () => request(void store.clear())
        }
      }
    })
    // once its requests, and any made as they succeed, have. Chromium never
    // commits one with a failed read, even a handled one.
    setTimeout(() => end(fails || hasFailed ? 'abort' : 'complete'))
    return tx
  }
}

/** a copy, as IndexedDB stores, but for a file handle, which stays itself. */
function clone(val: unknown): unknown {
  return val instanceof FakeHandle ? val : structuredClone(val)
}
