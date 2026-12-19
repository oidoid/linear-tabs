/**
 * quiet time after the last event before a write, so a burst makes one write.
 */
export const debounceMillis: number = 500
/** least time between writes (readme: Which Side Wins). */
export const minWriteGapMillis: number = 1_000

export type Focus = 'Kept' | 'Lost'

/**
 * when to write the file, or undefined if nothing changed. lastEventAt is the
 * last browser event since the last write. losing focus flushes at once, so
 * an edit made in the editor right after is never older than the browser.
 */
export function nextFlushAt(
  now: number,
  lastWriteAt: number | undefined,
  lastEventAt: number | undefined,
  focus: Focus
): number | undefined {
  if (lastEventAt == null) return
  if (focus === 'Lost') return now
  return Math.max(
    lastEventAt + debounceMillis,
    (lastWriteAt ?? -Infinity) + minWriteGapMillis
  )
}

/**
 * which side wins when both changed: the later change. changedAt is the first
 * browser change since the last write that isn't only a title, so a title
 * change never beats a hand edit.
 */
export function readWinner(
  fileModifiedAt: number,
  changedAt: number | undefined
): 'File' | 'Browser' {
  return changedAt != null && changedAt > fileModifiedAt ? 'Browser' : 'File'
}
