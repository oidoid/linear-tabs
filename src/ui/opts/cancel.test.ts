import {expect, test} from 'bun:test'
import {fire} from '../../worker/fire.ts'
import {unlessCancelled} from './cancel.ts'

/** runs a click handler as the page does, collecting what it reports. */
async function click(work: () => Promise<void>): Promise<unknown[]> {
  const reported: unknown[] = []
  const report = globalThis.reportError
  globalThis.reportError = (err: unknown) => void reported.push(err)
  try {
    fire(async () => await unlessCancelled(work))()
    await Bun.sleep(0)
  } finally {
    globalThis.reportError = report
  }
  return reported
}

test('cancel: closing a file picker reports nothing', async () => {
  expect(
    await click(
      async () =>
        await Promise.reject(
          new DOMException('The user aborted a request.', 'AbortError')
        )
    )
  ).toStrictEqual([])
})

test("cancel: closing a picker shown by another frame, whose DOMException isn't this window's, reports nothing", async () => {
  const err = {name: 'AbortError', message: 'The user aborted a request.'}
  expect(err).not.toBeInstanceOf(DOMException)
  expect(
    // a frame's error is no Error of this window's either.
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
    await click(async () => await Promise.reject(err))
  ).toStrictEqual([])
})

test('cancel: other errors are still reported', async () => {
  const err = new DOMException('denied', 'NotAllowedError')
  expect(await click(async () => await Promise.reject(err))).toStrictEqual([
    err
  ])
})
