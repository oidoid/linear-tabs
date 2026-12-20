/**
 * adapts async work to a listener that wants a plain callback, reporting a
 * rejection as uncaught rather than dropping it: `reportError()` is the
 * standard global that logs an error as uncaught without throwing, so it shows
 * on chrome://extensions' Errors.
 */
export function fire<Args extends unknown[]>(
  work: (...args: Args) => Promise<unknown>
): (...args: Args) => void {
  return (...args) =>
    void (async () => {
      try {
        await work(...args)
      } catch (err) {
        reportError(err)
      }
    })()
}
