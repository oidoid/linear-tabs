import {expect, test} from 'bun:test'
import {FakeHandle} from '../test/fake-handle.ts'
import {rejection} from '../test/rejection.ts'
import {
  fingerprint,
  readFileText,
  readUsableName,
  writeFileText,
  writtenStamp
} from './file.ts'

const fakeFile = (
  text: string | Uint8Array<ArrayBuffer>,
  lastModified: number
) => new File([text], 'linear.tabs', {lastModified})

// from http://www.isthe.com/chongo/src/fnv/test_fnv.c.
for (const row of [
  {in: '', want: 0x81_1c_9d_c5},
  {in: 'a', want: 0xe4_0c_29_2c},
  {in: 'foobar', want: 0xbf_9c_f9_68}
])
  test(`fingerprint(${JSON.stringify(row.in)})`, () =>
    expect(fingerprint(row.in)).toBe(row.want))

test('file: a write read back as written stamps its time and size', async () => {
  const stamp = await writtenStamp('a\n', fakeFile('a\n', 5))
  expect([stamp.lastModified, stamp.size]).toStrictEqual([5, 2])
})

for (const row of [
  {
    name: 'non-ASCII',
    in: '\u00e9 \u65e5\u672c \u{1f600} \ufffd\n',
    want: '\u00e9 \u65e5\u672c \u{1f600} \ufffd\n'
  },
  {name: 'a byte order mark, which it drops', in: '\ufeffa\n', want: 'a\n'}
])
  test(`readFileText(): reads ${row.name}`, async () => {
    const handle = new FakeHandle(row.in) as unknown as FileSystemFileHandle
    expect((await readFileText(handle)).text).toBe(row.want)
  })

for (const row of [
  {name: 'Latin-1', in: [0x63, 0x61, 0x66, 0xe9, 0x0a]},
  {name: 'UTF-16', in: [0xff, 0xfe, 0x61, 0x00]},
  {name: 'a character cut short', in: [0x61, 0xe6, 0x97]}
])
  test(`readFileText(): gives no text for ${row.name}, and a hash of its bytes`, async () => {
    const file = new FakeHandle('')
    file.edit(new Uint8Array(row.in))
    const handle = file as unknown as FileSystemFileHandle
    const {stamp, text} = await readFileText(handle)
    expect(text).toBeUndefined()
    file.edit(new Uint8Array(row.in))
    expect((await readFileText(handle)).stamp.hash).toBe(stamp.hash)
    // as damaged, but another byte.
    file.edit(new Uint8Array([...row.in, 0xfe]))
    expect((await readFileText(handle)).stamp.hash).not.toBe(stamp.hash)
  })

test("file: a save that isn't UTF-8 right after a write never passes for it", async () => {
  const bin = new Uint8Array([0x61, 0xff])
  const stamp = await writtenStamp('a\ufffd', fakeFile(bin, 5))
  expect(stamp.lastModified).not.toBe(5)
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
  const over = {lastModified: 0, size: 0, hash: ''}
  expect(await rejection(writeFileText(handle, 'a\n', over))).toBe(full)
  expect(saved).toBe(false)
})

for (const row of [
  {name: 'replaces the version it was decided on', saved: 'a\n', want: 'b\n'},
  {name: 'leaves a save since alone', saved: 'mine\n', want: 'mine\n'},
  // eg by an editor that deletes it to save it anew.
  {name: 'leaves a file gone since alone', saved: undefined, want: undefined}
])
  test(`writeFileText(): ${row.name}`, async () => {
    const gone = new DOMException('Not found.', 'NotFoundError')
    let file = row.saved
    let swap: string | undefined
    const handle = {
      getFile: async () =>
        file == null
          ? await Promise.reject(gone)
          : await Promise.resolve(fakeFile(file, 5)),
      createWritable: async () =>
        await Promise.resolve({
          write: async (text: string) => {
            await Promise.resolve()
            swap = text
          },
          close: async () => {
            await Promise.resolve()
            file = swap!
            swap = undefined
          },
          abort: async () => {
            await Promise.resolve()
            swap = undefined
          }
        })
    } as unknown as FileSystemFileHandle
    const over = await writtenStamp('a\n', fakeFile('a\n', 5))
    const writing = writeFileText(handle, 'b\n', over)
    if (row.saved == null) expect(await rejection(writing)).toBe(gone)
    else expect((await writing)?.size).toBe(row.want === 'b\n' ? 2 : undefined)
    expect(file).toBe(row.want)
    // no swap file is left beside it.
    expect(swap).toBeUndefined()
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
