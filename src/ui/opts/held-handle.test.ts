import {expect, test} from 'bun:test'
import {HeldHandle} from './held-handle.ts'

/** the options page's store, as `HeldHandle` reads it. */
type FakeStore = {handle: FileSystemFileHandle | undefined}

test(
  "held handle: a read handle outlives the store's reference, so Chromium's " +
    'one-time grant lasts while the page is open',
  async () => {
    const store: FakeStore = {handle: newHandle()}
    const held = newHeld(store)
    const ref = await readRef(held)
    store.handle = undefined
    await collect()
    expect(ref.deref()).toBeDefined()
    // still read after the collection, so the holder itself stays alive.
    expect(await held.read()).toBeUndefined()
  }
)

test('held handle: a read after unlinking or relinking releases the old handle', async () => {
  for (const [label, next] of [
    ['unlinked', undefined],
    ['relinked', newHandle()]
  ] as const) {
    const store: FakeStore = {handle: newHandle()}
    const held = newHeld(store)
    const ref = await readRef(held)
    store.handle = next
    expect(await held.read()).toBe(next)
    await collect()
    expect(ref.deref(), label).toBeUndefined()
  }
})

/**
 * full garbage collections a few event loop turns apart, so nothing left on the
 * stack or in a settled promise keeps a handle alive.
 */
async function collect(): Promise<void> {
  for (let i = 0; i < 3; i++) {
    await Bun.sleep(1)
    Bun.gc(true)
  }
}

function newHandle(): FileSystemFileHandle {
  return {kind: 'file', name: 'linear.tabs'} as FileSystemFileHandle
}

function newHeld(store: Readonly<FakeStore>): HeldHandle {
  return new HeldHandle(async () => await Promise.resolve(store.handle))
}

/**
 * reads the handle and returns a weak reference to it, so no local of the
 * test keeps it alive.
 */
async function readRef(held: HeldHandle): Promise<WeakRef<object>> {
  const handle = await held.read()
  if (!handle) throw Error('no handle read')
  return new WeakRef(handle)
}
