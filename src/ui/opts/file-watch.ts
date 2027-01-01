import {fire} from '../../worker/fire.ts'

/** how often an open View File looks for a save, a stat each. */
export const watchMillis: number = 250
/** the version of a file that's missing, or can't be reached. */
const missing: string = 'Missing'

/**
 * watches the linked file on disk while View File is open, only to show it: the
 * worker, which syncs it, neither hears of this nor looks in every state, eg in
 * manual sync. it polls since `FileSystemObserver` can't watch a missing file,
 * and stops for good once the file is renamed or deleted, which some editors do
 * on every save.
 */
export class FileWatch {
  readonly #getHandle: () => FileSystemFileHandle | undefined
  readonly #onChange: () => Promise<void>
  /** the version shown; undefined if its read failed, to read it again. */
  #shown: string | undefined
  /** the version at the last look; undefined before the first. */
  #last: string | undefined
  #timer: ReturnType<typeof setTimeout> | undefined

  constructor(
    getHandle: () => FileSystemFileHandle | undefined,
    onChange: () => Promise<void>
  ) {
    this.#getHandle = getHandle
    this.#onChange = onChange
  }

  /**
   * notes the file as shown, so only another version calls back.
   * @arg file undefined if missing.
   */
  setShown(file: Readonly<File> | undefined, read: 'Read' | 'Failed'): void {
    if (!file) this.#shown = missing
    else this.#shown = read === 'Read' ? versionOf(file) : undefined
  }

  start(): void {
    this.#timer ??= setTimeout(
      fire(async () => await this.#look()),
      watchMillis
    )
  }

  stop(): void {
    clearTimeout(this.#timer)
    this.#timer = undefined
    this.#last = undefined
  }

  async #look(): Promise<void> {
    const timer = this.#timer
    try {
      const version = await readVersion(this.#getHandle())
      if (timer !== this.#timer) return
      // the same at two looks, so a save under way or a burst of them shows
      // once done, never half written or missing.
      const isSettled = version === this.#last
      this.#last = version
      if (isSettled && version !== this.#shown) await this.#onChange()
    } finally {
      // unless stopped meanwhile.
      if (timer === this.#timer) {
        this.#timer = undefined
        this.start()
      }
    }
  }
}

async function readVersion(
  handle: FileSystemFileHandle | undefined
): Promise<string> {
  try {
    return handle ? versionOf(await handle.getFile()) : missing
  } catch {
    return missing // or access is lost.
  }
}

function versionOf(file: Readonly<File>): string {
  return `${file.lastModified} ${file.size}`
}
