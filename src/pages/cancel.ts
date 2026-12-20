/**
 * runs work from a click, treating a dismissed picker or prompt as nothing
 * happening rather than an error: closing the picker rejects with AbortError.
 */
export async function unlessCancelled(
  work: () => Promise<void>
): Promise<void> {
  try {
    await work()
  } catch (err) {
    if (isCancel(err)) return
    throw err
  }
}

/** a DOMException from closing a file picker. */
export function isCancel(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError'
}
