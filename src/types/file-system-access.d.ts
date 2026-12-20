// TypeScript's DOM lib lacks these parts of the File System Access API, which
// Chromium ships; see https://wicg.github.io/file-system-access/.

type FileSystemPermissionMode = 'read' | 'readwrite'

interface FileSystemHandle {
  queryPermission(descriptor: {
    mode: FileSystemPermissionMode
  }): Promise<PermissionState>
  requestPermission(descriptor: {
    mode: FileSystemPermissionMode
  }): Promise<PermissionState>
}
