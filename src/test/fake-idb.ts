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
  /** each transaction so far, as its mode and stores. */
  readonly transactions: string[] = []
  /** the next transaction aborts, as when the disk is full. */
  failsNext: boolean = false
  #nextBackupID: number = 1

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
    const end = (type: 'abort' | 'complete'): void => {
      if (isOver) return
      isOver = true
      if (type === 'abort')
        for (const [name, vals] of before) this.stores.set(name, vals)
      tx.dispatchEvent(new Event(type))
    }
    const request = (result: unknown): EventTarget => {
      if (isOver) throw new DOMException('over', 'TransactionInactiveError')
      return succeed(result)
    }
    const tx = Object.assign(new EventTarget(), {
      error: fails ? new DOMException('full', 'QuotaExceededError') : null,
      abort: () => end('abort'),
      objectStore: (name: string) => {
        const store = this.stores.get(name)!
        const put = (val: unknown, key: string | number): EventTarget => {
          this.puts.push(clone(val))
          return request(void store.set(key, clone(val)))
        }
        return {
          transaction: tx,
          get: (key: string) => request(clone(store.get(key))),
          put,
          add: (val: object) => {
            const id = this.#nextBackupID++
            return put({...val, id}, id)
          },
          getAll: () => request([...store.values()].map(clone)),
          getAllKeys: () => request([...store.keys()]),
          openCursor: () => {
            const last = [...store.values()].at(-1)
            return request(last == null ? null : {value: clone(last)})
          },
          delete: (key: string | number) => request(void store.delete(key)),
          clear: () => request(void store.clear())
        }
      }
    })
    // once its requests, and any made as they succeed, have.
    setTimeout(() => end(fails ? 'abort' : 'complete'))
    return tx
  }
}

/** a copy, as IndexedDB stores, but for a file handle, which stays itself. */
function clone(val: unknown): unknown {
  return val instanceof FakeHandle ? val : structuredClone(val)
}

/** a request that succeeds with the result after its caller listens. */
function succeed(result: unknown): EventTarget {
  const req = Object.assign(new EventTarget(), {result})
  queueMicrotask(() => req.dispatchEvent(new Event('success')))
  return req
}
