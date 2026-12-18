#!/usr/bin/env bun
// bundles the extension's TypeScript into public/dist/ and writes
// public/manifest.json from src/manifest.json, stamped with package.json's
// version (the store's, bumped by bun run release) and a version name;
// `--watch` rebuilds on changes to src/.
import {watch} from 'node:fs'

const watching = process.argv.includes('--watch')
await build()
if (watching) {
  watch('src/', {recursive: true}, () => void build())
  console.info('watching src/')
}

async function build(): Promise<void> {
  const result = await Bun.build({
    entrypoints: [
      'src/sw/main.ts',
      'src/pages/options.ts',
      'src/pages/confirm.ts'
    ],
    root: 'src/',
    outdir: 'public/dist/',
    target: 'browser',
    format: 'esm',
    sourcemap: 'linked'
  })
  for (const log of result.logs) console.error(log)
  if (!result.success && !watching) process.exit(1)
  const manifest = (await Bun.file('src/manifest.json').json()) as object
  const {version} = (await Bun.file('package.json').json()) as {
    version: string
  }
  await Bun.write(
    'public/manifest.json',
    `${JSON.stringify({...manifest, version, version_name: await readVersionName()}, undefined, 2)}\n`
  )
}

/**
 * `<git describe>+<commit date>`, like void, eg `1a2b3c4-dirty+20261217`;
 * Chrome shows it in place of the manifest's numeric version.
 */
async function readVersionName(): Promise<string> {
  const describe = await Bun.$`git describe --always --dirty`.nothrow().quiet()
  if (describe.exitCode !== 0) return 'unversioned'
  const date = await Bun.$`git log -1 --format=%cd --date=format-local:%Y%m%d`
    .env({...process.env, TZ: 'UTC'})
    .quiet()
  return `${describe.text().trim()}+${date.text().trim()}`
}
