// the manifest's `version_name`, apart from build.ts so a test can check it
// without building.

/**
 * `v<version>+<commit time>.<commit>`, like void's, eg
 * `v0.1.0+20261217T1453Z.1a2b3c4-dirty`, so chrome://extensions tells builds
 * of one version apart. the time is UTC in ISO 8601's basic format, which
 * semver's build metadata allows. undefined outside git, which leaves out
 * `version_name`.
 */
export async function readVersionName(
  version: string
): Promise<string | undefined> {
  // tags are excluded since the version is already there. `*` is
  // interpolated, so Bun's shell passes it to git instead of globbing files.
  const commit = await Bun.$`git describe --always --dirty --exclude=${'*'}`
    .nothrow()
    .quiet()
  if (commit.exitCode !== 0) return
  const time =
    await Bun.$`git log -1 --format=%cd --date=format-local:%Y%m%dT%H%MZ`
      .env({...process.env, TZ: 'UTC'})
      .quiet()
  return `v${version}+${time.text().trim()}.${commit.text().trim()}`
}
