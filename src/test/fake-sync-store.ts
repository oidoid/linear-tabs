import type {Backup, LocalValues, SessionValues} from '../worker/store.ts'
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
  /**
   * the next read of this key returns its value as it was, but only once
   * `until` settles, as a slow IndexedDB read would, eg so a write lands first.
   */
  holdNextGet: {key: keyof LocalValues; until: Promise<void>} | undefined
  /** how many times a value was set, local or session. */
  sets: number = 0

  constructor(local: ReadonlyMap<string, unknown>) {
    this.local = new Map(local)
  }

  async getLocal<K extends keyof LocalValues>(
    key: K
  ): Promise<LocalValues[K] | undefined> {
    this.gets++
    const val = this.local.get(key) as LocalValues[K] | undefined
    const hold = this.holdNextGet
    if (hold?.key === key) {
      this.holdNextGet = undefined
      await hold.until
    }
    return val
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

  /** as `Store.linkFile()`; a test may stand in a string for the handle. */
  // fakes an async API.
  // eslint-disable-next-line @typescript-eslint/require-await
  async linkFile(handle: unknown): Promise<void> {
    this.local.set('handle', handle)
    this.local.set('firstApplyPending', true)
    this.local.delete('paused')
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

  // fakes an async API.
  // eslint-disable-next-line @typescript-eslint/require-await
  async addBackup(_filename: string, text: string): Promise<void> {
    this.backups.push(text)
  }

  // fakes an async API.
  // eslint-disable-next-line @typescript-eslint/require-await
  async getBackup(backupID: number): Promise<Backup | undefined> {
    return this.#backup(backupID)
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
