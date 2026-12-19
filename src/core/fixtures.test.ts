// each src/test/fixtures/<name>.input.tabs reads as <name>.expected.text, in
// the reading notation, and writes back as <name>.written.tabs or else as
// itself normalized.
import {test} from 'bun:test'
import {expectExample, readMarkers} from '../test/examples.ts'

const dir: string = new URL('../test/fixtures/', import.meta.url).pathname
for await (const path of new Bun.Glob('*.input.tabs').scan(dir)) {
  const name = path.slice(0, -'.input.tabs'.length)
  test(`fixture: ${name}`, async () => {
    const written = Bun.file(`${dir}${name}.written.tabs`)
    expectExample(
      await Bun.file(dir + path).text(),
      readMarkers(await Bun.file(`${dir}${name}.expected.text`).text()),
      (await written.exists()) ? await written.text() : undefined
    )
  })
}
