import {expect, test} from 'bun:test'

type Icons = {[size: string]: string}
const manifest = (await Bun.file('src/manifest.json').json()) as {
  readonly icons: Icons
  readonly action: {readonly default_icon: Icons}
}

/** PNG width and height, from the IHDR chunk that opens every PNG. */
async function pngSize(path: string): Promise<[number, number]> {
  const view = new DataView(await Bun.file(path).arrayBuffer())
  return [view.getUint32(16), view.getUint32(20)]
}

test('icons: every manifest icon is a PNG at its stated size', async () => {
  for (const icons of [manifest.icons, manifest.action.default_icon])
    for (const [size, path] of Object.entries(icons))
      expect([path, await pngSize(`public/${path}`)]).toEqual([
        path,
        [Number(size), Number(size)]
      ])
})

test('icons: every icon the code or pages name exists', async () => {
  const srcs = [
    ...new Bun.Glob('src/**/*.ts').scanSync(),
    ...new Bun.Glob('public/*.html').scanSync()
  ]
  for (const src of srcs)
    for (const [name] of (await Bun.file(src).text()).matchAll(
      /icon[\w-]*\.(?:png|svg)/g
    ))
      expect([src, name, await Bun.file(`public/${name}`).exists()]).toEqual([
        src,
        name,
        true
      ])
})

test('icons: every page shows the icon in its heading', async () => {
  const pages = [...new Bun.Glob('public/*.html').scanSync()]
  expect(pages.length).toBeGreaterThan(0)
  for (const page of pages) {
    const heading = /<h1>([\s\S]*?)<\/h1>/.exec(await Bun.file(page).text())
    // the page named, so a failure says which.
    expect({
      page,
      heading: heading?.[1]
        ?.trimStart()
        .startsWith('<img class="logo" src="icon.svg" alt="" />')
    }).toStrictEqual({page, heading: true})
  }
})

test(
  "icons: no page links a favicon, so its tab shows the manifest's PNGs, " +
    'the same crisp pixels as the toolbar',
  async () => {
    const pages = [...new Bun.Glob('public/*.html').scanSync()]
    expect(pages.length).toBeGreaterThan(0)
    for (const page of pages)
      expect({
        page,
        link: /<link\b[^>]*\brel="[^"]*\bicon\b/.test(
          await Bun.file(page).text()
        )
      }).toStrictEqual({page, link: false})
  }
)
