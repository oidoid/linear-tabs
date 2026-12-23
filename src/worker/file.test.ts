import {expect, test} from 'bun:test'
import {rejection} from '../test/rejection.ts'
import {readUsableName, writeFileText, writtenStamp} from './file.ts'

const fakeFile = (text: string, lastModified: number) => ({
  lastModified,
  size: text.length,
  // fakes an async API.
  // eslint-disable-next-line @typescript-eslint/require-await
  text: async () => text
})

test('file: a write read back as written stamps its time and size', async () => {
  const stamp = await writtenStamp('a\n', fakeFile('a\n', 5))
  expect([stamp.lastModified, stamp.size]).toStrictEqual([5, 2])
})

test(
  "file: a save landing right after a write leaves a stamp that won't " +
    'match it, so the next check reads the save',
  async () => {
    const stamp = await writtenStamp('a\n', fakeFile('b\n', 5))
    expect(stamp.lastModified).not.toBe(5)
  }
)

test("writeFileText(): a failed write reports its own error, not close's, and saves nothing", async () => {
  const full = new DOMException('No space left.', 'QuotaExceededError')
  let saved = false
  const stream = new WritableStream({
    write: async () => await Promise.reject(full),
    close: () => void (saved = true)
  })
  const handle = {
    createWritable: async () =>
      await Promise.resolve({
        // as `FileSystemWritableFileStream.write()` does.
        write: async (text: string) => {
          const writer = stream.getWriter()
          try {
            await writer.write(text)
          } finally {
            writer.releaseLock()
          }
        },
        close: async () => await stream.close()
      })
  } as unknown as FileSystemFileHandle
  expect(await rejection(writeFileText(handle, 'a\n'))).toBe(full)
  expect(saved).toBe(false)
})

test(
  "readUsableName(): a handle can sync only when granted and its file's " +
    'still there',
  async () => {
    const handle = (
      permission: PermissionState,
      found: boolean
    ): Parameters<typeof readUsableName>[0] => ({
      name: 'linear.tabs',
      queryPermission: async () => await Promise.resolve(permission),
      getFile: async () => {
        await Promise.resolve()
        if (!found) throw new DOMException('gone', 'NotFoundError')
        return new File([''], 'linear.tabs')
      }
    })
    expect(await readUsableName(handle('granted', true))).toBe('linear.tabs')
    // moved or deleted.
    expect(await readUsableName(handle('granted', false))).toBeUndefined()
    // Chromium dropped the grant, eg on a restart.
    expect(await readUsableName(handle('prompt', true))).toBeUndefined()
    expect(await readUsableName(undefined)).toBeUndefined()
  }
)
