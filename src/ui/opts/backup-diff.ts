import {ctxLines} from '../../core/listing.ts'
import type {DiffLine} from '../../core/text-diff.ts'
import {collapseDiff, diffLines, lineEndingsNote} from '../../core/text-diff.ts'

/**
 * a backup's Diff: how its text differs from the backup before it, collapsed
 * like the confirm's diff; [] when the texts match, and one note when only
 * their line endings differ.
 */
export function backupDiffLines(older: string, newer: string): DiffLine[] {
  const lines = diffLines(older, newer)
  if (lines.every(line => line.mark === ' '))
    return older === newer ? [] : [lineEndingsNote]
  return collapseDiff(lines, ctxLines)
}
