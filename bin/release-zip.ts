// what a release holds, as a zip for the store and as the committed release/
// folder, apart from release.ts so a test can check them without running a
// release.
import {rm} from 'node:fs/promises'

export type ZipFile = {
  name: string
  bin: Uint8Array<ArrayBuffer>
}

/** where the license is kept; the AGPL asks that every copy carry it. */
export const licensePath: string = 'license.text'

/** the unpacked extension: source, plus links to the build in dist/out/. */
export const publicDir: string = 'public/'

/**
 * dir, as Chromium loads it, plus the license at the zip's top, sorted by
 * name. follows dir's links, so the zip holds the built files they point to.
 */
export async function readReleaseFiles(
  dir: string = publicDir
): Promise<ZipFile[]> {
  const files: ZipFile[] = [
    {name: 'license.text', bin: await Bun.file(licensePath).bytes()}
  ]
  const glob = new Bun.Glob('**')
  for await (const name of glob.scan({cwd: dir, followSymlinks: true}))
    files.push({name, bin: await Bun.file(`${dir}${name}`).bytes()})
  return files.sort((l, r) => l.name.localeCompare(r.name))
}

/** the committed copy of each release's files, so git history holds what shipped. */
export const releaseDir: string = 'release/'

/**
 * replaces dir's contents with exactly the files, so a file a release drops
 * leaves the copy too.
 */
export async function writeReleaseDir(
  files: readonly ZipFile[],
  dir: string = releaseDir
): Promise<void> {
  await rm(dir, {recursive: true, force: true})
  for (const file of files) await Bun.write(`${dir}${file.name}`, file.bin)
}

/** a zip of deflated files: no folders, comments, or timestamps. */
export function zip(files: readonly ZipFile[]): Uint8Array {
  const locals: Uint8Array[] = []
  const centrals: Uint8Array[] = []
  let offset = 0
  for (const file of files) {
    const name = new TextEncoder().encode(file.name)
    const deflated = Bun.deflateSync(file.bin)
    const crc = Bun.hash.crc32(file.bin)
    const local = new DataView(new ArrayBuffer(30))
    local.setUint32(0, 0x04034b50, true)
    local.setUint16(4, 20, true) // version needed: 2.0, for deflate.
    local.setUint16(8, 8, true) // method: deflate.
    local.setUint16(12, 0x21, true) // date: 1980-01-01, so zips reproduce.
    local.setUint32(14, crc, true)
    local.setUint32(18, deflated.length, true)
    local.setUint32(22, file.bin.length, true)
    local.setUint16(26, name.length, true)
    locals.push(new Uint8Array(local.buffer), name, deflated)
    const central = new DataView(new ArrayBuffer(46))
    central.setUint32(0, 0x02014b50, true)
    central.setUint16(4, 20, true)
    central.setUint16(6, 20, true)
    central.setUint16(10, 8, true)
    central.setUint16(14, 0x21, true)
    central.setUint32(16, crc, true)
    central.setUint32(20, deflated.length, true)
    central.setUint32(24, file.bin.length, true)
    central.setUint16(28, name.length, true)
    central.setUint32(42, offset, true)
    centrals.push(new Uint8Array(central.buffer), name)
    offset += 30 + name.length + deflated.length
  }
  const centralSize = centrals.reduce((sum, bin) => sum + bin.length, 0)
  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054b50, true)
  end.setUint16(8, files.length, true)
  end.setUint16(10, files.length, true)
  end.setUint32(12, centralSize, true)
  end.setUint32(16, offset, true)
  return Buffer.concat([...locals, ...centrals, new Uint8Array(end.buffer)])
}
