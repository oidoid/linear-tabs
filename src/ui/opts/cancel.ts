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

/**
 * a DOMException from closing a file picker. told by name, since the picker's
 * frame throws its own window's DOMException, which isn't this window's.
 */
export function isCancel(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err != null &&
    'name' in err &&
    err.name === 'AbortError'
  )
}
