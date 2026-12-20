import {expect, test} from 'bun:test'
import {linkPicked, pickerOpts, regrant} from './picker.ts'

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
  'picker: Open File… after a restart ' + 'asks to allow the stored file again',
  async () => {
    const handle = (now: PermissionState, answer: PermissionState) =>
      ({
        // fakes an async API.
        // eslint-disable-next-line @typescript-eslint/require-await
        queryPermission: async () => now,
        // fakes an async API.
        // eslint-disable-next-line @typescript-eslint/require-await
        requestPermission: async () => answer
      }) as unknown as FileSystemFileHandle
    expect(await regrant(handle('prompt', 'granted'))).toBe(true)
    // refused: Open File… goes on to the picker.
    expect(await regrant(handle('prompt', 'denied'))).toBe(false)
    // already allowed, or nothing stored: just the picker.
    expect(await regrant(handle('granted', 'granted'))).toBe(false)
    expect(await regrant(undefined)).toBe(false)
  }
)
