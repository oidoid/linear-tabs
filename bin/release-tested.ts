// whether an earlier browser test pass still covers a release, apart from
// release.ts so a test can check it without running a release.

/** files no browser test can touch: docs and the release scripts. */
const untouched: RegExp = /^((?!public\/).*\.md|bin\/release[^/]*\.ts)$/

/**
 * why the browser tests must run again though they passed on the tested
 * commit; undefined when dir has nothing since that they could touch.
 */
export async function retestReason(
  tested: string,
  dir: string = './'
): Promise<string | undefined> {
  // cwd() per command, since `Bun.$.cwd()` moves every later command too.
  const status =
    await Bun.$`git status --porcelain -z --no-renames --untracked-files=all`
      .cwd(dir)
      .text()
  const dirty = splitNul(status).map(entry => entry.slice(3)) // drops `XY `.
  if (dirty.length) return `uncommitted changes: ${dirty.join(', ')}`

  const commit =
    await Bun.$`git rev-parse --verify --quiet --end-of-options ${`${tested}^{commit}`}`
      .cwd(dir)
      .nothrow()
      .quiet()
  if (commit.exitCode) return `no commit ${JSON.stringify(tested)}`

  // without renames, so moving a source file to a .md still lists the source.
  const diff =
    await Bun.$`git diff-tree -r -z --name-only --no-renames ${commit.stdout.toString().trim()} HEAD`
      .cwd(dir)
      .text()
  const changed = splitNul(diff).filter(path => !untouched.test(path))
  if (changed.length) return `changed since ${tested}: ${changed.join(', ')}`
  return
}

function splitNul(str: string): string[] {
  return str.split('\0').filter(Boolean)
}
