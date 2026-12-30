import {expect, test} from 'bun:test'
import {
  captureScale,
  jpegSize,
  optsLayout,
  shotLayout,
  shots,
  storeSize,
  webpSize
} from './shots.ts'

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
      '1-sync.jpg',
      '2-delete.jpg',
      '3-paste.jpg',
      '4-sort.jpg',
      '5-backups.jpg'
    ])
    for (const path of paths)
      expect({path, ...jpegSize(await Bun.file(path).bytes())}).toStrictEqual({
        path,
        ...storeSize
      })
  }
)

test('shots: docs/ holds just the shots the readme shows', () => {
  const shown = [...readme.matchAll(/<img src="docs\/([^"]+)\.webp"/g)].map(
    match => match[1]!
  )
  const saved = [...new Bun.Glob('docs/*.webp').scanSync()].map(path =>
    path.replace(/^docs\/|\.webp$/g, '')
  )
  expect(saved.sort()).toStrictEqual(shown.sort())
  const want = Object.values(shots)
    .filter(shot => shot.dirs.includes('docs/'))
    .map(shot => shot.name)
  expect(saved).toStrictEqual(want.sort())
})

for (const [name, layout] of Object.entries({shotLayout, optsLayout}))
  test(`shots: ${name}'s windows fit, above the caption`, () => {
    const {w, h, titleBarH, captionPx, winRects} = layout
    // the caption's one line, its padding, and its gap from the bottom.
    const captionTop = h - 14 - captionPx * 1.65
    for (const rect of Object.values(winRects)) {
      expect(Math.min(rect.x, rect.y - titleBarH)).toBeGreaterThan(0)
      expect(rect.x + rect.w).toBeLessThan(w)
      expect(rect.y + rect.h).toBeLessThan(captionTop)
    }
  })
