import type {Stamp} from './store.ts'

export type FileText = {text: string; stamp: Stamp}

/** whether the worker may read and write the file; it can't prompt. */
export async function hasAccess(
  handle: FileSystemFileHandle
): Promise<boolean> {
  return (await handle.queryPermission({mode: 'readwrite'})) === 'granted'
}

/** a cheap check that the file may have changed: no read, no hash. */
export async function readFileChanged(
  handle: FileSystemFileHandle,
  stamp: Readonly<Stamp> | undefined
): Promise<boolean> {
  const file = await handle.getFile()
  return file.lastModified !== stamp?.lastModified || file.size !== stamp.size
}

export async function readFileText(
  handle: FileSystemFileHandle
): Promise<FileText> {
  const file = await handle.getFile()
  const text = await file.text()
  return {
    text,
    stamp: {
      lastModified: file.lastModified,
      size: file.size,
      hash: await hash(text)
    }
  }
}

/** writes atomically through a swap file, and returns the new stamp. */
export async function writeFileText(
  handle: FileSystemFileHandle,
  text: string
): Promise<Stamp> {
  const writable = await handle.createWritable()
  try {
    await writable.write(text)
  } finally {
    await writable.close()
  }
  const file = await handle.getFile()
  return {
    lastModified: file.lastModified,
    size: file.size,
    hash: await hash(text)
  }
}

export async function hash(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(text)
  )
  return [...new Uint8Array(digest)]
    .map(byte => byte.toString(16).padStart(2, '0'))
    .join('')
}
