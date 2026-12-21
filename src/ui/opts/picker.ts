import type {Msg} from '../../worker/msgs.ts'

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
 * Open File…: picks a file and links it, announcing the linked file picked
 * again as `Regranted`, so its sync picks up where it stopped, and any other
 * as `Picked`. it never asks for the stored handle without a picker. after the
 * open picker and the write prompt, Chromium remembers only write, so on a
 * later visit asking the stored handle for read and write shows a plain read
 * prompt, whose answer wipes what Chromium remembered and voids the "Allow on
 * every visit" prompt queued behind it. picking the file again remembers read
 * too, so Chromium asks with "Allow on every visit" instead
 * (chrome/browser/file_system_access/
 * chrome_file_system_access_permission_context.cc,
 * UpdateGrantsOnPermissionRequestResult()). returns whether it linked.
 */
export async function openFile(
  showPicker: () => Promise<FileSystemFileHandle>,
  readLinked: () => Promise<FileSystemFileHandle | undefined>,
  setHandle: (handle: FileSystemFileHandle) => Promise<void>,
  send: (msg: Msg) => Promise<void>
): Promise<boolean> {
  const handle = await showPicker()
  const linked = await readLinked()
  const msg: Msg = {
    type: linked && (await handle.isSameEntry(linked)) ? 'Regranted' : 'Picked'
  }
  return await linkPicked(handle, setHandle, async () => await send(msg))
}
