// the git and GitHub steps of a release, apart from release.ts so a test can
// check them without running a release.

/** the tag a version's release commit gets, eg v0.1.0. */
export function tagName(version: string): string {
  return `v${version}`
}

/**
 * the commands, in order, that tag the version commit, push it with the tag,
 * and make a draft GitHub release for the tag with the store zip attached.
 */
export function releaseCmds(version: string, zipPath: string): string[][] {
  const tag = tagName(version)
  return [
    ['git', 'tag', '--annotate', tag, `--message=Linear Tabs ${version}`],
    // both or neither, so the tag never lands without its commit.
    ['git', 'push', '--atomic', 'origin', 'HEAD', `refs/tags/${tag}`],
    [
      'gh',
      'release',
      'create',
      tag,
      zipPath,
      '--draft',
      '--verify-tag',
      '--generate-notes',
      `--title=${tag}`
    ]
  ]
}
