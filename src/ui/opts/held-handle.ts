/**
 * the linked file's handle, held for as long as the options page is open.
 * Chromium keeps a one-time ("Allow this time") grant only while some Linear
 * Tabs page or worker holds a handle to the file. the worker stops after about
 * 30 s idle, so a page holding none loses access once it's garbage collected,
 * eg 30 s after its tab goes to the background.
 */
export class HeldHandle {
  /** the last read's. */
  handle: FileSystemFileHandle | undefined
  readonly #read: () => Promise<FileSystemFileHandle | undefined>

  constructor(read: () => Promise<FileSystemFileHandle | undefined>) {
    this.#read = read
  }

  /**
   * reads the stored handle and holds it in place of the last one, or holds
   * none once the file is unlinked.
   */
  async read(): Promise<FileSystemFileHandle | undefined> {
    this.handle = await this.#read()
    return this.handle
  }
}
