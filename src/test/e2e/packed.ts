// installs linear-tabs packed, as the store does, for what an unpacked
// extension hides: Chromium turns "Allow access to file URLs" on for those.
import {createHash, createPublicKey} from 'node:crypto'
import {mkdir} from 'node:fs/promises'
import {join} from 'node:path'

/** where Chromium on Linux reads policies. */
const policyDir: string = '/etc/chromium'

/**
 * a packed build and the server Chromium downloads it from. a policy installs
 * it, since Chromium offers no other way without a click, and `normal_installed`
 * leaves its settings to the user, as a store install does.
 */
export class PackedExtension {
  /** packs the folder into dir, which it makes. */
  static async new(
    extensionDir: string,
    dir: string
  ): Promise<PackedExtension> {
    const ext = join(dir, 'ext')
    await mkdir(dir)
    // public/ links to the build.
    await Bun.$`cp --recursive --dereference ${extensionDir} ${ext}`
    // leaves a new key and the package beside the folder.
    await Bun.$`env --ignore-environment HOME=${dir} TMPDIR=${dir} PATH=/usr/bin:/bin chromium --headless=new --user-data-dir=${join(dir, 'pack-profile')} --pack-extension=${ext} --no-message-box`.quiet()
    const id = toExtensionID(await Bun.file(`${ext}.pem`).text())
    const {version} = (await Bun.file(join(ext, 'manifest.json')).json()) as {
      version: string
    }
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: req =>
        new URL(req.url).pathname === '/ext.crx'
          ? new Response(Bun.file(`${ext}.crx`), {
              headers: {'Content-Type': 'application/x-chrome-extension'}
            })
          : new Response(
              `<gupdate xmlns="http://www.google.com/update2/response" protocol="2.0"><app appid="${id}"><updatecheck codebase="${new URL('/ext.crx', req.url).href}" version="${version}"/></app></gupdate>`,
              {headers: {'Content-Type': 'text/xml'}}
            )
    })
    const packed = new PackedExtension(join(dir, 'etc'), server)
    try {
      await Bun.write(
        join(dir, 'etc/policies/managed/linear-tabs.json'),
        JSON.stringify({
          ExtensionSettings: {
            [id]: {
              installation_mode: 'normal_installed',
              update_url: new URL('/update.xml', server.url).href
            }
          }
        })
      )
    } catch (err) {
      await packed[Symbol.asyncDispose]()
      throw err
    }
    return packed
  }

  /**
   * goes before a command, so it alone sees the policy: it runs with the
   * policy folder mounted over the real one, as this user, without root.
   */
  readonly cmdPrefix: readonly string[]
  readonly #server: Bun.Server<undefined>

  private constructor(etc: string, server: Bun.Server<undefined>) {
    this.cmdPrefix = [
      'unshare',
      '--user',
      '--map-root-user',
      '--mount',
      'sh',
      '-c',
      `mount --bind "$0" ${policyDir} && exec unshare --user --map-user=${process.getuid!()} --map-group=${process.getgid!()} "$@"`,
      etc
    ]
    this.#server = server
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.#server.stop(true)
  }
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
