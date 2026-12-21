#!/usr/bin/env bun
// bundles the extension's TypeScript into dist/out/js/ and writes
// dist/out/manifest.json, which public/ links to as js/ and manifest.json.
import {watch} from 'node:fs/promises'
import {readVersionName} from './version-name.ts'

await writeBuild()
if (process.argv.includes('--watch')) {
  console.info('watching…')
  for await (const _ev of watch('src/', {recursive: true})) {
    try {
      await writeBuild()
    } catch (err) {
      console.error(err) // logged, so watching continues.
    }
  }
}

/** throws on a bundling error, as `Bun.build()` does. */
async function writeBuild(): Promise<void> {
  const build = await Bun.build({
    entrypoints: [
      'src/worker/index.ts',
      'src/ui/opts/opts.ts',
      'src/ui/prompt/prompt.ts'
    ],
    root: 'src/',
    outdir: 'dist/out/js/',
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
    'dist/out/manifest.json',
    `${JSON.stringify(stamped, undefined, 2)}\n`
  )
}
