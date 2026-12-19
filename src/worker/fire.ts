/**
 * adapts async work to a listener that wants a plain callback, reporting a
 * rejection as uncaught rather than dropping it.
 */
export function fire<Args extends unknown[]>(
  work: (...args: Args) => Promise<unknown>
): (...args: Args) => void {
  return (...args) => void work(...args).catch(reportError)
}
