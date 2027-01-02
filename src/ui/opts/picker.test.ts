import {expect, test} from 'bun:test'
import {parseRecheckMillis} from '../../worker/sync.ts'
import {
  dropMillis,
  linkPicked,
  openFile,
  pickerOpts,
  pickStored
} from './picker.ts'

test(
  'picker: .tabs files are named Linear ' + 'Tabs, and All Files stays offered',
  () => {
    expect(pickerOpts.types).toStrictEqual([
      {description: 'Linear Tabs', accept: {'application/x-tabs': ['.tabs']}}
    ])
    expect(pickerOpts.excludeAcceptAllOption).toBe(false)
  }
)

test(
  'picker: a picked handle is dropped with its frame before its stored copy ' +
    'loads, so Chromium can offer Allow on every visit',
  async () => {
    const steps: string[] = []
    const picked = {name: 'picked'} as FileSystemFileHandle
    const loaded = {name: 'loaded'} as FileSystemFileHandle
    const win = {} as Window
    const frame = {
      contentWindow: win,
      cloneNode: () => 'new frame',
      replaceWith: (next: string) => void steps.push(`drop for ${next}`)
    } as unknown as HTMLIFrameElement
    const pick = async (
      show: (win: Window) => Promise<FileSystemFileHandle>
    ): Promise<FileSystemFileHandle> =>
      await pickStored(
        frame,
        show,
        // fakes an async API.
        // eslint-disable-next-line @typescript-eslint/require-await
        async handle => void steps.push(`store ${handle?.name}`),
        // fakes an async API.
        // eslint-disable-next-line @typescript-eslint/require-await
        async () => (steps.push('load'), loaded),
        // fakes an async API.
        // eslint-disable-next-line @typescript-eslint/require-await
        async millis => void steps.push(`wait ${millis}`)
      )

    expect(
      await pick(async shownIn => {
        steps.push(shownIn === win ? 'pick in frame' : 'pick elsewhere')
        return await Promise.resolve(picked)
      })
    ).toBe(loaded)
    expect(steps).toStrictEqual([
      'pick in frame',
      'store picked',
      'drop for new frame',
      `wait ${dropMillis}`,
      'load',
      'store undefined'
    ])

    // closed: the frame stays for the next click.
    steps.length = 0
    const closed = new DOMException('The user aborted a request.', 'AbortError')
    let err: unknown
    try {
      await pick(async () => await Promise.reject(closed))
    } catch (caught) {
      err = caught
    }
    expect(err).toBe(closed)
    expect(steps).toStrictEqual([])
  }
)

test('picker: a pick links before the worker would ask about the file it blanked', () => {
  expect(dropMillis).toBeLessThanOrEqual(parseRecheckMillis / 2)
})

test(
  'picker: a picked file is stored ' + 'only after write access is granted',
  async () => {
    const steps: string[] = []
    const handle = (grant: PermissionState) =>
      ({
        // fakes an async API.
        // eslint-disable-next-line @typescript-eslint/require-await
        requestPermission: async () => (steps.push('ask'), grant)
      }) as unknown as FileSystemFileHandle
    // fakes an async API.
    // eslint-disable-next-line @typescript-eslint/require-await
    const store = async () => void steps.push('store')
    // fakes an async API.
    // eslint-disable-next-line @typescript-eslint/require-await
    const announce = async () => void steps.push('announce')
    expect(await linkPicked(handle('granted'), store, announce)).toBe(true)
    expect(steps).toStrictEqual(['ask', 'store', 'announce'])
    steps.length = 0
    expect(await linkPicked(handle('denied'), store, announce)).toBe(false)
    expect(steps).toStrictEqual(['ask'])
  }
)

test(
  'picker: Open File… asks only for the picked file, never the stored one, ' +
    'so Chromium can offer Allow on every visit',
  async () => {
    const steps: string[] = []
    const handle = (name: string, grant: PermissionState = 'granted') =>
      ({
        name,
        // fakes an async API.
        // eslint-disable-next-line @typescript-eslint/require-await
        isSameEntry: async (other: FileSystemHandle) => other.name === name,
        // fakes an async API.
        // eslint-disable-next-line @typescript-eslint/require-await
        queryPermission: async () => (steps.push(`query ${name}`), 'prompt'),
        // fakes an async API.
        // eslint-disable-next-line @typescript-eslint/require-await
        requestPermission: async () => (steps.push(`ask ${name}`), grant)
      }) as unknown as FileSystemFileHandle
    const open = async (
      picked: FileSystemFileHandle,
      linked: FileSystemFileHandle | undefined
    ): Promise<boolean> =>
      await openFile(
        // fakes an async API.
        // eslint-disable-next-line @typescript-eslint/require-await
        async () => (steps.push('pick'), picked),
        // fakes an async API.
        // eslint-disable-next-line @typescript-eslint/require-await
        async () => linked,
        // fakes an async API.
        // eslint-disable-next-line @typescript-eslint/require-await
        async stored => void steps.push(`link ${stored.name}`),
        // fakes an async API.
        // eslint-disable-next-line @typescript-eslint/require-await
        async stored => void steps.push(`store ${stored.name}`),
        // fakes an async API.
        // eslint-disable-next-line @typescript-eslint/require-await
        async msg => void steps.push(msg.type)
      )

    // the linked file again, eg after a restart: resumes its sync.
    expect(await open(handle('a.tabs'), handle('a.tabs'))).toBe(true)
    expect(steps).toStrictEqual([
      'pick',
      'ask a.tabs',
      'store a.tabs',
      'Regranted'
    ])

    steps.length = 0
    expect(await open(handle('b.tabs'), handle('a.tabs'))).toBe(true)
    expect(steps).toStrictEqual(['pick', 'ask b.tabs', 'link b.tabs', 'Picked'])

    steps.length = 0
    expect(await open(handle('a.tabs'), undefined)).toBe(true)
    expect(steps).toStrictEqual(['pick', 'ask a.tabs', 'link a.tabs', 'Picked'])

    // refused: nothing stored or sent.
    steps.length = 0
    expect(await open(handle('a.tabs', 'denied'), handle('a.tabs'))).toBe(false)
    expect(steps).toStrictEqual(['pick', 'ask a.tabs'])
  }
)
