import type {Status} from './store.ts'

/**
 * the toolbar badge: the count of problems, parse errors and failed ops alike.
 */
export function badgeText(stat: Readonly<Status>): string {
  return stat.problems.length ? String(stat.problems.length) : ''
}
