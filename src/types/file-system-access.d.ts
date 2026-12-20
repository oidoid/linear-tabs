// TypeScript's DOM lib lacks these parts of the File System Access API, which
// Chromium ships; see https://wicg.github.io/file-system-access/.

type FileSystemPermissionMode = 'read' | 'readwrite'

type FilePickerAcceptType = {
  description?: string
  accept: {[mime: string]: string[]}
}

type FilePickerOptions = {
  types?: FilePickerAcceptType[]
  excludeAcceptAllOption?: boolean
  /** reopens the picker in the folder last used with the same ID. */
  id?: string
}

interface FileSystemHandle {
  queryPermission(descriptor: {
    mode: FileSystemPermissionMode
  }): Promise<PermissionState>
  requestPermission(descriptor: {
    mode: FileSystemPermissionMode
  }): Promise<PermissionState>
}

declare function showOpenFilePicker(
  options?: FilePickerOptions & {multiple?: false}
): Promise<[FileSystemFileHandle]>
declare function showSaveFilePicker(
  options?: FilePickerOptions & {suggestedName?: string}
): Promise<FileSystemFileHandle>
