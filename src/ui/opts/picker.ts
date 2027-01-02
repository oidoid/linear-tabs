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
 * how long Chromium gets to let go of a picked file. nothing says when it has,
 * and a stored copy loaded sooner keeps the access picking gave, so Chromium
 * asks only to save changes, without "Allow on every visit". it took under 100
 * ms on one slow CPU thread. kept under `parseRecheckMillis`, or the worker
 * would ask about the linked file, which Create File… over it just blanked.
 */
export const dropMillis: number = 150

/**
 * shows a picker in a hidden frame and returns the picked handle as loaded back
 * from storage, since Chromium offers "Allow on every visit" only for a stored
 * handle, and only once nothing holds the picked one: the access picking gave
 * lasts as long as that does, and so does its record of coming from a picker.
 * replacing the frame drops it at once, where a handle of the page's own would
 * wait for garbage collection (chrome/browser/file_system_access/
 * chrome_file_system_access_permission_context.cc,
 * IsEligibleToUpgradePermissionRequestToRestorePrompt()). the next pick needs
 * the new frame in place before its click, since only frames there for a click
 * may show a picker.
 */
export async function pickStored(
  frame: HTMLIFrameElement,
  showPicker: (win: Window) => Promise<FileSystemFileHandle>,
  setPicked: (handle: FileSystemFileHandle | undefined) => Promise<void>,
  readPicked: () => Promise<FileSystemFileHandle | undefined>,
  sleep: (millis: number) => Promise<void>
): Promise<FileSystemFileHandle> {
  // a closed picker throws here and leaves the frame, which holds nothing.
  await setPicked(await showPicker(frame.contentWindow!))
  frame.replaceWith(frame.cloneNode())
  await sleep(dropMillis)
  const handle = await readPicked()
  await setPicked(undefined)
  if (!handle) throw Error('the picked file was not stored')
  return handle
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
 * as `Picked`. it never asks for the linked handle without a picker, since
 * Chromium may remember only write, or nothing, for it. asking for read and
 * write then shows a plain read prompt, whose answer wipes what Chromium
 * remembered. picking the file again remembers read too, so Chromium asks with
 * "Allow on every visit" instead (chrome/browser/file_system_access/
 * chrome_file_system_access_permission_context.cc,
 * UpdateGrantsOnPermissionRequestResult()). `linkFile` stores a new file, and
 * `setHandle` the linked one again. returns whether it linked.
 */
export async function openFile(
  showPicker: () => Promise<FileSystemFileHandle>,
  readLinked: () => Promise<FileSystemFileHandle | undefined>,
  linkFile: (handle: FileSystemFileHandle) => Promise<void>,
  setHandle: (handle: FileSystemFileHandle) => Promise<void>,
  send: (msg: Msg) => Promise<void>
): Promise<boolean> {
  const handle = await showPicker()
  const linked = await readLinked()
  const same = linked != null && (await handle.isSameEntry(linked))
  return await linkPicked(
    handle,
    same ? setHandle : linkFile,
    async () => await send({type: same ? 'Regranted' : 'Picked'})
  )
}
