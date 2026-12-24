/** a picked file's handle, always allowed, over text in memory. */
export class FakeHandle {
  readonly name: string = 'linear.tabs'
  text: string
  /** every text written through the handle, oldest first. */
  readonly writes: string[] = []
  /** counts saves, so two in the same millisecond differ. */
  #lastModified: number = 1

  constructor(text: string) {
    this.text = text
  }

  async queryPermission(): Promise<PermissionState> {
    return await Promise.resolve('granted')
  }

  async getFile(): Promise<Pick<File, 'lastModified' | 'size' | 'text'>> {
    const {text} = this
    return await Promise.resolve({
      lastModified: this.#lastModified,
      size: new TextEncoder().encode(text).length,
      text: async () => await Promise.resolve(text)
    })
  }

  async createWritable(): Promise<{
    write: (text: string) => Promise<void>
    close: () => Promise<void>
    abort: () => Promise<void>
  }> {
    let next = ''
    return await Promise.resolve({
      write: async (text: string) => {
        next = text
        await Promise.resolve()
      },
      close: async () => {
        this.edit(next)
        this.writes.push(next)
        await Promise.resolve()
      },
      abort: async () => await Promise.resolve()
    })
  }

  /** an editor's save. */
  edit(text: string): void {
    this.text = text
    this.#lastModified++
  }
}
