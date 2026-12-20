import {expect, test} from 'bun:test'
import {writtenStamp} from './file.ts'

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
