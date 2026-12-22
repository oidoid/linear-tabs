// each src/test/fixtures/<name>.in.tabs reads as <name>.want.text, in
// the reading notation, and writes back as <name>.written.tabs or else as
// itself normalized.
//
// written-by-0.1.3 is what 0.1.3's own `merge()` and `serialize()` wrote for a
// browser, and its want is 0.1.3's reading, so a file from it still reads the
// same.
import {test} from 'bun:test'
import {expectExample, readMarkers} from '../test/examples.ts'

const dir: string = new URL('../test/fixtures/', import.meta.url).pathname
for await (const path of new Bun.Glob('*.in.tabs').scan(dir)) {
  const name = path.slice(0, -'.in.tabs'.length)
  test(`fixture: ${name}`, async () => {
    const written = Bun.file(`${dir}${name}.written.tabs`)
    expectExample(
      await Bun.file(dir + path).text(),
      readMarkers(await Bun.file(`${dir}${name}.want.text`).text()),
      (await written.exists()) ? await written.text() : undefined
    )
  })
}
