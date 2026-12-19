#!/usr/bin/env bun
// bundles the extension's TypeScript into public/dist/ and writes
// public/manifest.json from src/manifest.json, stamped with package.json's
// version (the store's, bumped by bun run release) and a version name;
// `--watch` rebuilds on changes to src/.
import {watch} from 'node:fs'
import {readVersionName} from './version-name.ts'

const watching: boolean = process.argv.includes('--watch')
await writeBuild()
if (watching) {
  watch('src/', {recursive: true}, () => void rebuild())
  console.info('watching src/')
}

/** builds, logging a failure instead of throwing, so watching continues. */
async function rebuild(): Promise<void> {
  try {
    await writeBuild()
  } catch (err) {
    console.error(err)
  }
}

/** throws on a bundling error, as `Bun.build()` does. */
async function writeBuild(): Promise<void> {
  const build = await Bun.build({
    entrypoints: [
      'src/worker/index.ts',
      'src/pages/opts.ts',
      'src/pages/prompt.ts'
    ],
    root: 'src/',
    outdir: 'public/dist/',
    target: 'browser',
    format: 'esm',
    sourcemap: 'linked'
  })
  for (const log of build.logs) console.warn(log)
  const manifest = (await Bun.file('src/manifest.json').json()) as object
  const {version} = (await Bun.file('package.json').json()) as {
    version: string
  }
  const stamped = {
    ...manifest,
    version,
    version_name: await readVersionName(version)
  }
  await Bun.write(
    'public/manifest.json',
    `${JSON.stringify(stamped, undefined, 2)}\n`
  )
}
