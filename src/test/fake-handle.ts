/** a picked file's handle, always allowed, over bytes in memory. */
export class FakeHandle {
  readonly name: string = 'linear.tabs'
  bin: Uint8Array<ArrayBuffer>
  /** every text written through the handle, oldest first. */
  readonly writes: string[] = []
  /** counts saves, so two in the same millisecond differ. */
  #lastModified: number = 1

  constructor(text: string) {
    this.bin = new TextEncoder().encode(text)
  }

  get text(): string {
    return new TextDecoder().decode(this.bin)
  }

  async queryPermission(): Promise<PermissionState> {
    return await Promise.resolve('granted')
  }

  async getFile(): Promise<File> {
    return await Promise.resolve(
      new File([this.bin], this.name, {lastModified: this.#lastModified})
    )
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
  edit(text: string | Uint8Array<ArrayBuffer>): void {
    this.bin = typeof text === 'string' ? new TextEncoder().encode(text) : text
    this.#lastModified++
  }
}
