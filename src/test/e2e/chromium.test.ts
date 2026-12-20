import {expect, test} from 'bun:test'

test("e2e: the throwaway profile goes under the OS's temp folder, never a fixed path", async () => {
  const harness = await Bun.file(new URL('chromium.ts', import.meta.url)).text()
  expect(harness).toInclude("mkdtemp(join(tmpdir(), 'linear-tabs-e2e-'))")
  expect(harness).not.toMatch(/['"`]\/tmp\//)
})
