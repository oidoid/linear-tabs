import type {Status} from './store.ts'

/** the badge for an error that couldn't be stored, so only the badge has it. */
export const unstoredBadge: string = '!'

/**
 * the toolbar badge: the count of problems, parse errors and failed ops alike,
 * or none for an error that couldn't be stored.
 */
export function badgeText(stat: Readonly<Status> | undefined): string {
  if (!stat) return unstoredBadge
  return stat.problems.length ? String(stat.problems.length) : ''
}
