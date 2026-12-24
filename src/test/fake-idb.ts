import {upgradeDB} from '../worker/store.ts'

/**
 * the part of an IndexedDB database `Store` uses for its keyed values, in
 * memory. as in a real one, a transaction takes requests only until it has none
 * left, and one that aborts leaves every value as it was.
 */
export class FakeIDB {
  /** each store's values by key. */
  readonly stores: Map<string, Map<string, unknown>> = new Map()
  /** each transaction so far, as its mode and stores. */
  readonly transactions: string[] = []
  /** the next transaction aborts, as when the disk is full. */
  failsNext: boolean = false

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
        return {
          get: (key: string) => request(structuredClone(store.get(key))),
          put: (val: unknown, key: string) =>
            request(void store.set(key, structuredClone(val))),
          delete: (key: string) => request(void store.delete(key)),
          clear: () => request(void store.clear())
        }
      }
    })
    // once its requests, and any made as they succeed, have.
    setTimeout(() => end(fails ? 'abort' : 'complete'))
    return tx
  }
}

/** a request that succeeds with the result after its caller listens. */
function succeed(result: unknown): EventTarget {
  const req = Object.assign(new EventTarget(), {result})
  queueMicrotask(() => req.dispatchEvent(new Event('success')))
  return req
}
