// installs linear-tabs packed, as the store does, since an unpacked extension
// differs: Chromium turns "Allow access to file URLs" on for it.
import {createHash, createPublicKey} from 'node:crypto'
import {mkdir} from 'node:fs/promises'
import {join} from 'node:path'

/** where Chromium on Linux reads policies. */
const policyDir: string = '/etc/chromium'
const extensionDir: string = new URL('../../../public/', import.meta.url)
  .pathname

/** a packed build, served as the store would. */
type Served = {id: string; updateURL: string}

/** packed on first use, then shared, since packing takes a Chromium. */
let served: Promise<Served> | undefined

/**
 * writes a policy that installs linear-tabs, and returns what goes before a
 * command so it alone sees the policy: the command runs with the policy folder
 * mounted over the real one, as this user, without root. a policy, since
 * Chromium offers no other way without a click, and `normal_installed` leaves
 * the extension's settings to the user, as a store install does.
 * @arg dir a folder to work in, which it makes.
 */
export async function installPacked(dir: string): Promise<string[]> {
  await mkdir(dir)
  served ??= servePacked(dir)
  const {id, updateURL} = await served
  const etc = join(dir, 'etc')
  await Bun.write(
    join(etc, 'policies/managed/linear-tabs.json'),
    JSON.stringify({
      ExtensionSettings: {
        [id]: {installation_mode: 'normal_installed', update_url: updateURL}
      }
    })
  )
  return [
    'unshare',
    '--user',
    '--map-root-user',
    '--mount',
    'sh',
    '-c',
    `mount --bind "$0" ${policyDir} && exec unshare --user --map-user=${process.getuid!()} --map-group=${process.getgid!()} "$@"`,
    etc
  ]
}

/** packs public/ in dir, and serves it from memory until this process ends. */
async function servePacked(dir: string): Promise<Served> {
  const ext = join(dir, 'ext')
  // public/ links to the build.
  await Bun.$`cp --recursive --dereference ${extensionDir} ${ext}`
  // leaves a new key and the package beside the folder.
  await Bun.$`env --ignore-environment HOME=${dir} TMPDIR=${dir} PATH=/usr/bin:/bin chromium --headless=new --user-data-dir=${join(dir, 'pack-profile')} --pack-extension=${ext} --no-message-box`.quiet()
  const id = toExtensionID(await Bun.file(`${ext}.pem`).text())
  const crx = await Bun.file(`${ext}.crx`).bytes()
  const {version} = (await Bun.file(join(ext, 'manifest.json')).json()) as {
    version: string
  }
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: req =>
      new URL(req.url).pathname === '/ext.crx'
        ? new Response(crx, {
            headers: {'Content-Type': 'application/x-chrome-extension'}
          })
        : new Response(
            `<gupdate xmlns="http://www.google.com/update2/response" protocol="2.0"><app appid="${id}"><updatecheck codebase="${new URL('/ext.crx', req.url).href}" version="${version}"/></app></gupdate>`,
            {headers: {'Content-Type': 'text/xml'}}
          )
  })
  server.unref() // or a script using it would never end.
  return {id, updateURL: new URL('/update.xml', server.url).href}
}

/** Chromium's ID for a key: its public half's hash, in the letters a to p. */
function toExtensionID(pem: string): string {
  const key = createPublicKey(pem).export({type: 'spki', format: 'der'})
  return createHash('sha256')
    .update(key)
    .digest('hex')
    .slice(0, 32)
    .replace(/./g, digit =>
      String.fromCharCode('a'.charCodeAt(0) + Number.parseInt(digit, 16))
    )
}
