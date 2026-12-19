// each src/test/fixtures/<name>.tabs reads as <name>.expected.text, in the
// reading notation, and writes back as <name>.written.tabs or else as itself
// normalized.
import {test} from 'bun:test'
import {expectExample, readMarkers} from '../test/examples.ts'

const dir: string = new URL('../test/fixtures/', import.meta.url).pathname
for await (const path of new Bun.Glob('*.tabs').scan(dir)) {
  if (path.endsWith('.written.tabs')) continue
  const name = path.slice(0, -'.tabs'.length)
  test(`fixture: ${name}`, async () => {
    const written = Bun.file(`${dir}${name}.written.tabs`)
    expectExample(
      await Bun.file(dir + path).text(),
      readMarkers(await Bun.file(`${dir}${name}.expected.text`).text()),
      (await written.exists()) ? await written.text() : undefined
    )
  })
}
