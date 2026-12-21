import {expect, test} from 'bun:test'
import {lstat, mkdtemp, rm, symlink} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {
  licensePath,
  publicDir,
  readReleaseFiles,
  releaseDir,
  writeReleaseDir,
  zip
} from './release-zip.ts'

test(
  'release: the zip carries the license at its top, beside the built ' +
    'extension',
  async () => {
    const files = readZip(new Uint8Array(zip(await readReleaseFiles())))
    expect(files['license.text']).toBe(await Bun.file(licensePath).text())
    // committed, so the check holds before a build.
    expect(files['opts.html']).toBe(await Bun.file('public/opts.html').text())
  }
)

test('release: the same files zip to the same bytes, so a zip reproduces', () => {
  const files = [
    {name: 'a.text', bin: new TextEncoder().encode('a\n')},
    {name: 'b.text', bin: new TextEncoder().encode('b\n')}
  ]
  const bin = zip(files)
  const view = new DataView(bin.buffer, bin.byteOffset, bin.byteLength)
  // the DOS date in the first local and central headers: 1980-01-01, never
  // the time of zipping.
  const central = view.getUint32(bin.length - 22 + 16, true)
  expect(view.getUint16(12, true)).toBe(0x21)
  expect(view.getUint16(central + 14, true)).toBe(0x21)
  expect(readZip(new Uint8Array(zip(files)))).toStrictEqual({
    'a.text': 'a\n',
    'b.text': 'b\n'
  })
})

test(
  'release: the zip and release folder hold the built files public/ links ' +
    'to, as real files',
  async () => {
    const dir = `${await mkdtemp(join(tmpdir(), 'linear-tabs-release-'))}/`
    try {
      // public/'s shape: links into a build beside it.
      await Bun.write(`${dir}dist/js/worker/index.js`, 'w\n')
      await Bun.write(`${dir}dist/manifest.json`, '{}\n')
      await Bun.write(`${dir}public/opts.html`, 'o\n')
      await symlink('../dist/js', `${dir}public/js`)
      await symlink('../dist/manifest.json', `${dir}public/manifest.json`)
      const files = await readReleaseFiles(`${dir}public/`)
      expect(readZip(new Uint8Array(zip(files)))).toStrictEqual({
        'js/worker/index.js': 'w\n',
        'license.text': await Bun.file(licensePath).text(),
        'manifest.json': '{}\n',
        'opts.html': 'o\n'
      })
      await writeReleaseDir(files, `${dir}release/`)
      for (const name of ['js/worker/index.js', 'manifest.json'])
        expect([
          name,
          (await lstat(`${dir}release/${name}`)).isFile()
        ]).toStrictEqual([name, true])
    } finally {
      await rm(dir, {recursive: true, force: true})
    }
  }
)

test('release: the zip holds only public/ and the license, sorted', async () => {
  const names = (await readReleaseFiles()).map(file => file.name)
  expect(names).toStrictEqual(names.toSorted((l, r) => l.localeCompare(r)))
  const publicNames: string[] = []
  const glob = new Bun.Glob('**')
  for await (const name of glob.scan({cwd: publicDir, followSymlinks: true}))
    publicNames.push(name)
  expect(names.toSorted()).toStrictEqual(
    ['license.text', ...publicNames].toSorted()
  )
})

/** each file's name and text, from the zip's central directory. */
function readZip(bin: Uint8Array<ArrayBuffer>): {[name: string]: string} {
  const view = new DataView(bin.buffer, bin.byteOffset, bin.byteLength)
  const end = bin.length - 22
  let at = view.getUint32(end + 16, true)
  const files: {[name: string]: string} = {}
  for (let i = 0; i < view.getUint16(end + 10, true); i++) {
    const nameLength = view.getUint16(at + 28, true)
    const name = new TextDecoder().decode(
      bin.subarray(at + 46, at + 46 + nameLength)
    )
    const local = view.getUint32(at + 42, true)
    const start = local + 30 + view.getUint16(local + 26, true)
    const deflated = bin.subarray(start, start + view.getUint32(at + 20, true))
    files[name] = new TextDecoder().decode(Bun.inflateSync(deflated))
    at += 46 + nameLength
  }
  return files
}

test('release: the release folder holds exactly the files, nothing stale', async () => {
  const dir = `${await mkdtemp(join(tmpdir(), 'linear-tabs-release-'))}/`
  try {
    await Bun.write(`${dir}js/old.js`, 'stale\n')
    await writeReleaseDir(
      [
        {name: 'license.text', bin: new TextEncoder().encode('l\n')},
        {name: 'js/worker/index.js', bin: new TextEncoder().encode('w\n')}
      ],
      dir
    )
    const names = [...new Bun.Glob('**').scanSync({cwd: dir})].sort()
    expect(names).toStrictEqual(['js/worker/index.js', 'license.text'])
    expect(await Bun.file(`${dir}js/worker/index.js`).text()).toBe('w\n')
  } finally {
    await rm(dir, {recursive: true, force: true})
  }
})

test('release: git keeps the release folder, built files and all', async () => {
  const paths = [
    `${releaseDir}manifest.json`,
    `${releaseDir}js/worker/index.js`,
    `${releaseDir}license.text`
  ]
  const ignored = await Bun.$`git check-ignore --no-index ${paths}`
    .nothrow()
    .quiet()
  expect(ignored.stdout.toString()).toBe('')
})
