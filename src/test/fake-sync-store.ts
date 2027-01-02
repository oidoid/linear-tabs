import type {StartKind} from '../worker/start.ts'
import type {
  Backup,
  LocalValues,
  SessionValues,
  StoredValues
} from '../worker/store.ts'
import {pickFile, readChangedKeys, storeName} from '../worker/store.ts'
import type {SyncStore} from '../worker/sync.ts'

/** the extension's IndexedDB, as the sync loop uses it, in memory. */
export class FakeSyncStore implements SyncStore {
  /** settings and the file's state, kept across restarts. */
  readonly local: Map<string, unknown>
  /** one browser session's state, eg a pending confirm. */
  readonly session: Map<string, unknown> = new Map()
  /** each backup's text, oldest first; its index is its ID. */
  readonly backups: string[] = []
  /** how many times a value was read, local or session. */
  gets: number = 0
  /** how many times a value was set, local or session. */
  sets: number = 0

  constructor(local: ReadonlyMap<string, unknown>) {
    this.local = new Map(local)
  }

  // fakes an async API.
  // eslint-disable-next-line @typescript-eslint/require-await
  async getLocal<K extends keyof LocalValues>(
    key: K
  ): Promise<LocalValues[K] | undefined> {
    this.gets++
    return this.local.get(key) as LocalValues[K] | undefined
  }

  // fakes an async API.
  // eslint-disable-next-line @typescript-eslint/require-await
  async setLocal<K extends keyof LocalValues>(
    key: K,
    val: LocalValues[K] | undefined
  ): Promise<void> {
    this.sets++
    if (val === undefined) this.local.delete(key)
    else this.local.set(key, val)
  }

  /** as `Store.update()`: a read, and a set if anything changed. */
  // fakes an async API.
  // eslint-disable-next-line @typescript-eslint/require-await
  async update<Ret extends {state: StoredValues}>(
    step: (vals: StoredValues) => Ret
  ): Promise<Ret & {changed: (keyof StoredValues)[]}> {
    this.gets++
    const vals: StoredValues = Object.fromEntries([
      ...this.local,
      ...this.session
    ])
    const ret = step(vals)
    const changed = readChangedKeys(vals, ret.state)
    if (changed.length) this.sets++
    for (const key of changed) {
      const val = ret.state[key]
      if (val === undefined) this[storeName(key)].delete(key)
      else this[storeName(key)].set(key, val)
    }
    return {...ret, changed}
  }

  /** as `Store.linkFile()`; a test may stand in a string for the handle. */
  async linkFile(handle: unknown): Promise<void> {
    await this.update(vals => ({
      state: pickFile(vals, handle as FileSystemFileHandle)
    }))
  }

  // fakes an async API.
  // eslint-disable-next-line @typescript-eslint/require-await
  async getSession<K extends keyof SessionValues>(
    key: K
  ): Promise<SessionValues[K] | undefined> {
    this.gets++
    return this.session.get(key) as SessionValues[K] | undefined
  }

  // fakes an async API.
  // eslint-disable-next-line @typescript-eslint/require-await
  async setSession<K extends keyof SessionValues>(
    key: K,
    val: SessionValues[K] | undefined
  ): Promise<void> {
    this.sets++
    if (val === undefined) this.session.delete(key)
    else this.session.set(key, val)
  }

  /** as `Store.clearSession()`. */
  // fakes an async API.
  // eslint-disable-next-line @typescript-eslint/require-await
  async clearSession(kind: StartKind): Promise<void> {
    this.session.clear()
    if (kind !== 'Startup') return
    this.local.delete('stamp')
    this.local.delete('rawBase')
  }

  // fakes an async API.
  // eslint-disable-next-line @typescript-eslint/require-await
  async addBackup(_filename: string, text: string): Promise<void> {
    this.backups.push(text)
  }

  // fakes an async API.
  // eslint-disable-next-line @typescript-eslint/require-await
  async newestBackup(): Promise<Backup | undefined> {
    return this.#backup(this.backups.length - 1)
  }

  // fakes an async API.
  // eslint-disable-next-line @typescript-eslint/require-await
  async queryBackups(): Promise<Backup[]> {
    return this.backups.map((_, id) => this.#backup(id)!).reverse()
  }

  // fakes an async API.
  // eslint-disable-next-line @typescript-eslint/require-await
  async clearBackups(): Promise<void> {
    this.backups.splice(0)
  }

  #backup(id: number): Backup | undefined {
    const text = this.backups[id]
    return text == null
      ? undefined
      : {id, savedAt: 0, filename: 'linear.tabs', text}
  }
}
