import {expect, test} from 'bun:test'
import {releaseCmds, tagName} from './release-git.ts'

test('release: a version tags as v<version>', () => {
  expect(tagName('0.1.0')).toBe('v0.1.0')
})

test(
  'release: tag, push the commit and tag together, then a draft GitHub ' +
    'release with the zip',
  () => {
    expect(
      releaseCmds('0.1.0', 'dist/zips/linear-tabs-0.1.0.zip')
    ).toStrictEqual([
      ['git', 'tag', '--annotate', 'v0.1.0', '--message=Linear Tabs 0.1.0'],
      ['git', 'push', '--atomic', 'origin', 'HEAD', 'refs/tags/v0.1.0'],
      [
        'gh',
        'release',
        'create',
        'v0.1.0',
        'dist/zips/linear-tabs-0.1.0.zip',
        '--draft',
        '--verify-tag',
        '--generate-notes',
        '--title=v0.1.0'
      ]
    ])
  }
)
