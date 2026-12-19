// the manifest's `version_name`, apart from build.ts so a test can check it
// without building.

/**
 * `<version>+<commit date>.<commit>`, like voidjs, eg
 * `0.1.0+2026-12-17.1a2b3c4-dirty`, so chrome://extensions tells builds of
 * one version apart. undefined outside git, which leaves out `version_name`.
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
  const date = await Bun.$`git log -1 --format=%cd --date=format-local:%Y-%m-%d`
    .env({...process.env, TZ: 'UTC'})
    .quiet()
  return `${version}+${date.text().trim()}.${commit.text().trim()}`
}
