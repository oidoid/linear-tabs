import {expect, test} from 'bun:test'
import {readVersionName} from './version-name.ts'

test(
  'version name: the version, the ' + 'UTC commit time, and the commit',
  async () => {
    expect(await readVersionName('1.2.3')).toMatch(
      /^v1\.2\.3\+\d{8}T\d{4}Z\.[\da-f]{7,}(?:-dirty)?$/
    )
  }
)
