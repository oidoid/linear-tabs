/**
 * Open File… and Create File…'s picker: .tabs files by default, under the
 * extension's name, with All Files still offered. the MIME type is made up:
 * Chromium adds a known type's extensions to the filter, eg text/plain's .txt
 * and .text, and Linux choosers filter only by those globs, so a real type
 * would list other files too (content/browser/file_system_access/
 * file_system_chooser.cc, ConvertAcceptsToFileTypeInfo()).
 */
export const pickerOpts: {
  readonly types: {description: string; accept: {[mime: string]: string[]}}[]
  readonly excludeAcceptAllOption: boolean
  readonly id: string
} = {
  types: [
    {description: 'Linear Tabs', accept: {'application/x-tabs': ['.tabs']}}
  ],
  excludeAcceptAllOption: false,
  id: 'linear-tabs'
}

/**
 * links a picked file, asking for write access first and storing the handle
 * only once granted. stored earlier, a sync the picker's own focus change
 * starts would find a handle without write access and unlink it before the
 * grant lands. returns whether it linked.
 */
export async function linkPicked(
  handle: FileSystemFileHandle,
  setHandle: (handle: FileSystemFileHandle) => Promise<void>,
  announce: () => Promise<void>
): Promise<boolean> {
  if ((await handle.requestPermission({mode: 'readwrite'})) !== 'granted')
    return false
  await setHandle(handle)
  await announce()
  return true
}

/**
 * Open File…'s first step after Chromium drops access, eg on a restart: asks
 * to allow the stored file again, one click with no picker, where Chromium
 * also offers Allow on every visit. returns whether access came back; false
 * means pick a file instead.
 */
export async function regrant(
  handle: FileSystemFileHandle | undefined
): Promise<boolean> {
  if (!handle) return false
  if ((await handle.queryPermission({mode: 'readwrite'})) === 'granted')
    return false
  return (await handle.requestPermission({mode: 'readwrite'})) === 'granted'
}
