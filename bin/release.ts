#!/usr/bin/env bun
// everything before a Chrome Web Store upload: checks the version is newer
// than every earlier release tag, runs every test, builds, zips public/ and the
// license into dist/zips/linear-tabs-<version>.zip, copies the same files into
// release/ and commits them, then tags and pushes that commit and makes a
// draft GitHub release with the zip. `bun run release 0.2.0`
// sets the version in package.json and commits it first. `--tested=<commit>`
// skips the browser tests if they passed on that commit and nothing they could
// touch differs. it uploads nothing to the store (readme: Publish).
import {mkdir} from 'node:fs/promises'
import {parseArgs} from 'node:util'
import {releaseCmds, tagName} from './release-git.ts'
import {retestReason} from './release-tested.ts'
import {checkReleaseVersion, parseVersion} from './release-version.ts'
import {
  readReleaseFiles,
  releaseDir,
  writeReleaseDir,
  zip
} from './release-zip.ts'

const pkgPath: string = 'package.json'
const pkg = (await Bun.file(pkgPath).json()) as {version: string}
const args = parseArgs({
  allowPositionals: true,
  options: {tested: {type: 'string'}}
})
const version: string = args.positionals[0] ?? pkg.version
// from git tags, not dist/, which a clean wipes.
const tags: string[] = (await Bun.$`git tag --list ${'v*'}`.text()).split('\n')
const problem: string | undefined = checkReleaseVersion(version, tags)
if (problem) {
  console.error(problem)
  process.exit(1)
}
// the full chain, then the build the zip takes.
await Bun.$`bun run test`
const {tested} = args.values
const reason: string | undefined =
  tested == null ? undefined : await retestReason(tested)
if (reason) console.info(`Running the browser tests: ${reason}.`)
if (tested == null || reason) await Bun.$`bun run test:e2e`
else console.info(`Skipping the browser tests: they passed on ${tested}.`)
// set only once the tests pass, so a failed run leaves the version alone, and
// committed before the build, so the zip's version name names that commit
// instead of ending in -dirty.
if (version !== pkg.version && parseVersion(version)) {
  await Bun.write(
    pkgPath,
    `${JSON.stringify({...pkg, version}, undefined, 2)}\n`
  )
  await Bun.$`git commit --only ${pkgPath} --message=${`Bump version to ${version}`}`
  console.info(`package.json version: ${version}, committed.`)
}
await Bun.$`./bin/build.ts`
await mkdir('dist/zips/', {recursive: true})

const out: string = `dist/zips/linear-tabs-${version}.zip`
const files = await readReleaseFiles()
await Bun.write(out, zip(files))
// a commit of its own, after the build: the version name names the commit
// the build came from, which can't also hold the build.
await writeReleaseDir(files)
await Bun.$`git add --all -- ${releaseDir}`
if (
  (await Bun.$`git diff --cached --quiet -- ${releaseDir}`.nothrow()).exitCode
)
  await Bun.$`git commit --message=${`Release ${version}`} -- ${releaseDir}`
for (const cmd of releaseCmds(version, out)) await Bun.$`${cmd}`

console.info(`
${out}

Tagged and pushed ${tagName(version)}, with a draft GitHub release.

Left to do, by hand (readme: Publish):
1. Upload ${out} in the Chrome Web Store developer dashboard, under Package.
2. Update the listing if anything changed: store/listing.md, and bun run screenshots.
3. Submit for review.
4. Publish the draft GitHub release once the store accepts it.`)
