import {expect, test} from 'bun:test'
import {readVersionName} from './version-name.ts'

test('version name: the version, an ISO 8601 commit date, and the commit', async () => {
  expect(await readVersionName('1.2.3')).toMatch(
    /^1\.2\.3\+\d{4}-\d{2}-\d{2}\.[\da-f]{7,}(?:-dirty)?$/
  )
})
