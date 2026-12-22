/**
 * quiet time after the last event before a write, so a burst makes one write.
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

export type Focus = 'Kept' | 'Lost'

/**
 * when to write the file, or undefined if nothing changed. firstEventAt and
 * lastEventAt are the first and last browser events since the last write;
 * with no first, eg in a restarted worker, only quiet counts. losing focus
 * flushes at once, so an edit made in the editor right after is never older
 * than the browser.
 */
export function nextFlushAt(
  now: number,
  lastWriteAt: number | undefined,
  firstEventAt: number | undefined,
  lastEventAt: number | undefined,
  focus: Focus
): number | undefined {
  if (lastEventAt == null) return
  if (focus === 'Lost') return now
  return Math.max(
    Math.min(
      lastEventAt + debounceMillis,
      (firstEventAt ?? lastEventAt) + maxWaitMillis
    ),
    (lastWriteAt ?? -Infinity) + minWriteGapMillis
  )
}
