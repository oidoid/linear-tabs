import type {Stamp} from './store.ts'

export type FileText = {text: string; stamp: Stamp}

/** the file as read, whatever it holds. */
export type FileRead = {
  /** undefined if it isn't UTF-8, since writing it back would damage it. */
  text: string | undefined
  stamp: Stamp
}

/** whether the worker may read and write the file; it can't prompt. */
export async function hasAccess(
  handle: FileSystemFileHandle
): Promise<boolean> {
  return (await handle.queryPermission({mode: 'readwrite'})) === 'granted'
}

/**
 * the file's name when its handle can sync now: granted, and the file still
 * there, not moved or deleted. otherwise the buttons that need it disable.
 */
export async function readUsableName(
  handle:
    | Readonly<
        Pick<FileSystemFileHandle, 'name' | 'queryPermission' | 'getFile'>
      >
    | undefined
): Promise<string | undefined> {
  if (!handle) return
  if ((await handle.queryPermission({mode: 'readwrite'})) !== 'granted') return
  try {
    await handle.getFile()
  } catch {
    return
  }
  return handle.name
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
): Promise<FileRead> {
  const file = await handle.getFile()
  const bin = await file.arrayBuffer()
  const text = decode(bin)
  return {
    text,
    stamp: {
      lastModified: file.lastModified,
      size: file.size,
      hash: await hash(text ?? bin)
    }
  }
}

/**
 * writes atomically through a swap file, and returns the new stamp, or undefined
 * for a file saved since `over`, the version to replace, which is left alone.
 * nothing can lock a file, so the check is the last thing before the swap, to
 * give a save the least time to land unseen.
 */
export async function writeFileText(
  handle: FileSystemFileHandle,
  text: string,
  over: Readonly<Stamp>
): Promise<Stamp | undefined> {
  const writable = await handle.createWritable()
  // not closed when this fails: that already discards the swap file, and
  // closing would throw its own error over the reason, eg a full disk.
  await writable.write(text)
  let isPast = true
  try {
    isPast = await readFileChanged(handle, over)
  } finally {
    // even if the file's gone, or the swap file could stay beside it.
    if (isPast) await writable.abort()
  }
  if (isPast) return
  await writable.close()
  return await writtenStamp(text, await handle.getFile())
}

/**
 * the stamp of a file just written with text. a save landing between the
 * write and the read back, eg an editor's format on reload, leaves a stamp
 * that never matches, so the next check reads it instead of taking it as
 * seen.
 */
export async function writtenStamp(
  text: string,
  file: Readonly<Pick<File, 'arrayBuffer' | 'lastModified' | 'size'>>
): Promise<Stamp> {
  const hashed = await hash(text)
  if (decode(await file.arrayBuffer()) !== text)
    return {lastModified: -1, size: -1, hash: hashed}
  return {lastModified: file.lastModified, size: file.size, hash: hashed}
}

/**
 * a 32-bit FNV-1a hash of the text, by UTF-16 code unit: unlike `hash()`,
 * nothing to await, so it's stored in the same transaction as the decision to
 * write.
 */
export function fingerprint(text: string): number {
  let hashed = 0x81_1c_9d_c5
  for (let i = 0; i < text.length; i++)
    hashed = Math.imul(hashed ^ text.charCodeAt(i), 0x01_00_01_93)
  return hashed >>> 0
}

export async function hash(val: string | ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    typeof val === 'string' ? new TextEncoder().encode(val) : val
  )
  return [...new Uint8Array(digest)]
    .map(byte => byte.toString(16).padStart(2, '0'))
    .join('')
}

/**
 * the text without any byte order mark, or undefined if it isn't UTF-8.
 * `File.text()` would put U+FFFD in place of each invalid byte.
 */
export function decode(bin: ArrayBuffer): string | undefined {
  try {
    return new TextDecoder('utf-8', {fatal: true}).decode(bin)
  } catch {
    // invalid UTF-8.
    return
  }
}
