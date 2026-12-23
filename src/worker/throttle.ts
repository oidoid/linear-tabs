import type {Store} from './store.ts'

/**
 * quiet time after the last change before a write, so a burst makes one write.
 */
export const debounceMillis: number = 500
/**
 * longest a change waits for quiet, so a page retitling itself faster than
 * debounceMillis can't hold back every write.
 */
export const maxWaitMillis: number = 1_000
/**
 * least time between writes, so a steady stream of changes, eg a page
 * retitling itself, rewrites the file at most once a second.
 */
export const minWriteGapMillis: number = 1_000
/**
 * how long a closed window's lines stay in the file. quitting closes windows
 * one at a time, each once its pages unload, and nothing says it's a quit, so a
 * write between two would drop the first's lines. Chromium gives a stuck page
 * 500 ms, one tab after another, so this outlasts three.
 */
export const winCloseHoldMillis: number = 2_000

/**
 * decides when browser changes are written to the file: told of each change,
 * flush, and write, it calls flush when one is due. it owns the write timer
 * and the stored `dirty`, `lastEventAt`, and `lastWriteAt`, which outlive a
 * stopped worker.
 */
export class Throttle {
  /**
   * browser changes seen. read before a snapshot and passed to `onSynced()`,
   * so a change landing after the snapshot stays pending. in memory, since a
   * snapshot and its write share a worker.
   */
  changes: number = 0
  readonly #store: Pick<Store, 'getSession' | 'setSession'>
  readonly #flush: () => Promise<void>
  #timer: ReturnType<typeof setTimeout> | undefined
  /**
   * the first change since the last flush, in epoch millis, even a flush that
   * wrote nothing, eg while a question waits: otherwise every later change
   * would flush at once. in memory, since a restarted worker's pending change
   * is already past its quiet time.
   */
  #firstEventAt: number | undefined
  /**
   * when writes may go on after a window closed, in epoch millis. in memory,
   * since the worker outlives the wait.
   */
  #heldUntil: number = 0

  constructor(
    store: Pick<Store, 'getSession' | 'setSession'>,
    flush: () => Promise<void>
  ) {
    this.#store = store
    this.#flush = flush
  }

  /** whether a browser change waits to be written. */
  async isDirty(): Promise<boolean> {
    return (await this.#store.getSession('dirty')) === true
  }

  /** a window is closing, perhaps the first of a quit: holds every write. */
  onWinClosing(): void {
    this.#heldUntil = Date.now() + winCloseHoldMillis
  }

  /** whether a window closed so recently that Chromium may be quitting. */
  isHeld(): boolean {
    return Date.now() < this.#heldUntil
  }

  /** a browser change to write. */
  async onChange(): Promise<void> {
    this.changes++
    this.#firstEventAt ??= Date.now()
    await this.#store.setSession('dirty', true)
    await this.#store.setSession('lastEventAt', Date.now())
    await this.schedule()
  }

  /**
   * flushes a pending change at once, so an edit made in the editor right
   * after is never older than the browser. a held one waits, since quitting
   * loses focus too.
   */
  async onFocusLost(): Promise<void> {
    if (this.isHeld()) return await this.schedule()
    if ((await this.#readLastEventAt()) != null) await this.#flush()
  }

  /** a flush began, whether or not it writes. */
  onFlush(): void {
    clearTimeout(this.#timer)
    this.#timer = undefined
    this.#firstEventAt = undefined
  }

  /** the file was just written. */
  async onWrite(): Promise<void> {
    await this.#store.setSession('lastWriteAt', Date.now())
  }

  /**
   * the file and browser agree as of a snapshot, changes being the count read
   * before it. a later change stays pending, and its scheduled flush writes it.
   */
  async onSynced(changes: number): Promise<void> {
    if (changes !== this.changes) return
    this.#firstEventAt = undefined
    await this.#store.setSession('dirty', false)
    await this.#store.setSession('lastEventAt', undefined)
  }

  /**
   * flushes a pending change, eg one a stopped worker left, now if it's due,
   * or on a timer that replaces any earlier one.
   */
  async schedule(): Promise<void> {
    const now = Date.now()
    const lastWriteAt = await this.#store.getSession('lastWriteAt')
    const lastEventAt = await this.#readLastEventAt()
    if (lastEventAt == null) return
    const at = Math.max(
      Math.min(
        lastEventAt + debounceMillis,
        (this.#firstEventAt ?? lastEventAt) + maxWaitMillis
      ),
      (lastWriteAt ?? -Infinity) + minWriteGapMillis,
      this.#heldUntil
    )
    if (at <= now) return await this.#flush()
    clearTimeout(this.#timer)
    // scheduled again rather than flushed, since a write finishing meanwhile
    // moves the time.
    this.#timer = setTimeout(() => void this.schedule(), at - now)
  }

  /** the last change still to write, if any. */
  async #readLastEventAt(): Promise<number | undefined> {
    return (await this.isDirty())
      ? await this.#store.getSession('lastEventAt')
      : undefined
  }
}
