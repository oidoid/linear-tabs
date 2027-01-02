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
 * flush, failure, and write, it calls flush when one is due. all in memory, since
 * a new worker looks for a change a stopped one left (see `Sync.resume()`).
 */
export class Throttle {
  readonly #flush: () => Promise<void>
  #timer: ReturnType<typeof setTimeout> | undefined
  /**
   * the first and last changes since the last flush began, in epoch millis,
   * whether or not that wrote, eg while a question waits: otherwise every later
   * change would flush at once.
   */
  #firstEventAt: number | undefined
  #lastEventAt: number | undefined
  /** when the next write may come after the last, in epoch millis. */
  #nextWriteAt: number = 0
  /** when writes may go on after a window closed, in epoch millis. */
  #heldUntil: number = 0

  constructor(flush: () => Promise<void>) {
    this.#flush = flush
  }

  /** whether a browser change waits for a flush. */
  isDirty(): boolean {
    return this.#lastEventAt != null
  }

  /** a window is closing, perhaps the first of a quit: holds every write. */
  onWinClosing(): void {
    this.#heldUntil = Date.now() + winCloseHoldMillis
  }

  /** whether a window closed so recently that Chromium may be quitting. */
  isHeld(): boolean {
    return Date.now() < this.#heldUntil
  }

  /** waits until no window has closed for a while, so it wasn't a quit. */
  async waitForHold(): Promise<void> {
    while (this.isHeld())
      await new Promise(resolve =>
        setTimeout(resolve, this.#heldUntil - Date.now())
      )
  }

  /** a browser change to write. */
  async onChange(): Promise<void> {
    this.#lastEventAt = Date.now()
    this.#firstEventAt ??= this.#lastEventAt
    await this.schedule()
  }

  /**
   * flushes a pending change at once, so an edit made in the editor right
   * after is never older than the browser. a held one waits, since quitting
   * loses focus too.
   */
  async onFocusLost(): Promise<void> {
    if (this.isHeld()) return await this.schedule()
    if (this.isDirty()) await this.#flush()
  }

  /** a flush began, which any change from now on may have missed. */
  onFlush(): void {
    clearTimeout(this.#timer)
    this.#firstEventAt = undefined
    this.#lastEventAt = undefined
  }

  /**
   * a sync failed, so what it'd have written waits for the next change, or for
   * losing focus. not on a timer, since eg a full disk stays full.
   */
  onFail(): void {
    this.#lastEventAt ??= Date.now()
  }

  /** the file was just written. */
  onWrite(): void {
    this.#nextWriteAt = Date.now() + minWriteGapMillis
  }

  /**
   * flushes a pending change now if it's due, or on a timer that replaces any
   * earlier one.
   */
  async schedule(): Promise<void> {
    if (this.#lastEventAt == null) return
    const now = Date.now()
    const at = Math.max(
      Math.min(
        this.#lastEventAt + debounceMillis,
        (this.#firstEventAt ?? this.#lastEventAt) + maxWaitMillis
      ),
      this.#nextWriteAt,
      this.#heldUntil
    )
    if (at <= now) return await this.#flush()
    clearTimeout(this.#timer)
    // scheduled again rather than flushed, since a write finishing meanwhile
    // moves the time.
    this.#timer = setTimeout(() => void this.schedule(), at - now)
  }
}
