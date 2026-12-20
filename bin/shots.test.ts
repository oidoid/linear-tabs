import {expect, test} from 'bun:test'
import {captureScale, jpegSize, storeSize, webpSize} from './shots.ts'

const readme: string = await Bun.file(
  new URL('../readme.md', import.meta.url)
).text()

test(
  'shots: every readme image is captured ' + 'at 2 device pixels per CSS pixel',
  async () => {
    const images = [
      ...readme.matchAll(/<img src="(docs\/[^"]+\.webp)" width="(\d+)"/g)
    ]
    expect(images.length).toBeGreaterThanOrEqual(3)
    for (const [, path, width] of images) {
      const size = webpSize(await Bun.file(path!).bytes())
      expect({path, w: size.w}).toStrictEqual({
        path,
        w: Number(width) * captureScale
      })
    }
  }
)

test(
  'shots: every store shot is exactly 1280 by 800, downsampled by no more ' +
    'than its 2x capture',
  async () => {
    // screenshots.ts captures at storeSize * captureScale, checks that size,
    // and downsamples once to storeSize: a factor of captureScale, never more.
    expect(captureScale).toBe(2)
    expect(storeSize).toStrictEqual({w: 1280, h: 800})
    const paths = [...new Bun.Glob('store/screenshots/*.jpg').scanSync()].sort()
    expect(
      paths.map(path => path.replace('store/screenshots/', ''))
    ).toStrictEqual([
      '1-prompt-first-apply.jpg',
      '2-prompt-big-close.jpg',
      '3-opts-backups.jpg',
      '4-opts-parse-error.jpg',
      '5-opts-backups-dark.jpg'
    ])
    for (const path of paths)
      expect({path, ...jpegSize(await Bun.file(path).bytes())}).toStrictEqual({
        path,
        ...storeSize
      })
  }
)

test('shots: every readme shot comes in light and dark, and docs/ holds no other', () => {
  const shown = [...readme.matchAll(/<img src="docs\/([^"]+)\.webp"/g)].map(
    match => match[1]!
  )
  for (const name of shown.filter(name => !name.endsWith('-dark')))
    expect(shown).toContain(`${name}-dark`)
  const saved = [...new Bun.Glob('docs/*.webp').scanSync()].map(path =>
    path.replace(/^docs\/|\.webp$/g, '')
  )
  expect(saved.sort()).toStrictEqual([...shown].sort())
})
