import {expect, test} from 'bun:test'
import {
  checkReleaseVersion,
  compareVersions,
  newestTagged,
  parseVersion
} from './release-version.ts'

for (const [str, want] of [
  ['0.1.0', [0, 1, 0]],
  ['1', [1]],
  ['1.2.3.4', [1, 2, 3, 4]],
  ['65535.0', [65_535, 0]],
  ['1.2.3.4.5', undefined],
  ['01.0', undefined],
  ['65536', undefined],
  ['1.0-beta', undefined],
  ['', undefined],
  ['1..2', undefined]
] satisfies [string, number[] | undefined][])
  test(
    `version: ${JSON.stringify(str)} ` + `parses to ${JSON.stringify(want)}`,
    () => {
      expect(parseVersion(str)).toStrictEqual(want)
    }
  )

test('version: compares by number, with missing parts as 0', () => {
  expect(compareVersions([0, 10], [0, 9])).toBeGreaterThan(0)
  expect(compareVersions([1], [1, 0, 0])).toBe(0)
  expect(compareVersions([1, 2], [1, 2, 1])).toBeLessThan(0)
})

test(
  'version: the newest v<version> tag wins, by number, and other tags are ' +
    'ignored',
  () => {
    expect(
      newestTagged(['v0.9.0', 'v0.10.0', 'v1.0-beta', 'latest', '0.11.0'])
    ).toBe('0.10.0')
    expect(newestTagged(['latest', 'vnext'])).toBeUndefined()
    expect(newestTagged([])).toBeUndefined()
  }
)

test('version: a release must be newer than the last tag', () => {
  const tags = ['v0.1.0', 'latest']
  expect(checkReleaseVersion('0.1.1', tags)).toBeUndefined()
  expect(checkReleaseVersion('0.1.0', [])).toBeUndefined()
  expect(checkReleaseVersion('0.1.0', tags)).toBe(
    "0.1.0 isn't newer than the last release, 0.1.0. Bump it, eg bun run " +
      'release 0.1.1.'
  )
  expect(checkReleaseVersion('0.0.9', tags)).toBe(
    "0.0.9 isn't newer than the last release, 0.1.0. Bump it, eg bun run " +
      'release 0.1.1.'
  )
  expect(checkReleaseVersion('v1', tags)).toBe(
    "v1 isn't a Chromium version: one to four dot-separated integers from " +
      '0 to 65535, eg 0.1.0.'
  )
})

test(
  'version: package.json holds the one version, a Chromium one, and the ' +
    'source manifest none',
  async () => {
    const {version} = (await Bun.file('package.json').json()) as {
      version: string
    }
    expect(parseVersion(version)).toBeDefined()
    expect(await Bun.file('src/manifest.json').json()).not.toHaveProperty(
      'version'
    )
  }
)
