import {fire} from '../../worker/fire.ts'

/** how often the page looks for a save while it shows the file, a stat each. */
export const watchMillis: number = 250
/** the version of a file that's missing, or can't be reached. */
const missing: string = 'Missing'

/**
 * watches the linked file on disk while the page shows its text, only to keep
 * that current: the worker, which syncs it, neither hears of this nor looks in
 * every state, eg in manual sync. it polls since `FileSystemObserver` can't
 * watch a missing file, and stops for good once the file is renamed or deleted,
 * which some editors do on every save.
 */
export class FileWatch {
  readonly #isShown: () => boolean
  readonly #onChange: () => Promise<void>
  readonly #onReturn: () => Promise<void>
  #handle: FileSystemFileHandle | undefined
  /** the version shown; undefined if its read failed, to read it again. */
  #shown: string | undefined
  /** the version at the last look; undefined before the first. */
  #last: string | undefined
  /** a look is scheduled or under way, which schedules the next. */
  #isLooking: boolean = false

  /**
   * @arg isShown whether the page shows the file; once not, looking stops.
   * @arg onReturn called in place of onChange once a missing file is back.
   */
  constructor(
    isShown: () => boolean,
    onChange: () => Promise<void>,
    onReturn: () => Promise<void>
  ) {
    this.#isShown = isShown
    this.#onChange = onChange
    this.#onReturn = onReturn
  }

  /**
   * calls back once the file is another version than the page just read.
   * @arg handle undefined for no file to watch.
   * @arg file undefined if missing.
   */
  watch(
    handle: FileSystemFileHandle | undefined,
    file: Readonly<File> | undefined,
    read: 'Read' | 'Failed'
  ): void {
    this.#handle = handle
    if (!file) this.#shown = missing
    else this.#shown = read === 'Read' ? versionOf(file) : undefined
    this.#schedule()
  }

  #schedule(): void {
    if (this.#isLooking || !this.#handle || !this.#isShown()) return
    this.#isLooking = true
    setTimeout(
      fire(async () => await this.#look()),
      watchMillis
    )
  }

  async #look(): Promise<void> {
    try {
      if (!this.#handle || !this.#isShown()) return
      const version = await readVersion(this.#handle)
      // the same at two looks, so a save under way or a burst of them shows
      // once done, never half written or missing.
      const isSettled = version === this.#last
      this.#last = version
      if (!isSettled || version === this.#shown) return
      if (this.#shown === missing) await this.#onReturn()
      else await this.#onChange()
    } finally {
      this.#isLooking = false
      this.#schedule()
    }
  }
}

async function readVersion(handle: FileSystemFileHandle): Promise<string> {
  try {
    return versionOf(await handle.getFile())
  } catch {
    return missing // or access is lost.
  }
}

function versionOf(file: Readonly<File>): string {
  return `${file.lastModified} ${file.size}`
}
