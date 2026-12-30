// what's in each screenshot, and sizes shared by screenshots.ts and its test:
// every capture is at 2 device pixels per CSS pixel; the readme keeps that, and
// a store shot is that capture downsampled once, by exactly the scale, to the
// store's one size.
import type {Layout} from './demo-scene.ts'

export type Size = {w: number; h: number}
export type ShotDir = 'docs/' | 'store/screenshots/'
export type Shot = {
  /** its file's, less the extension. the store's start with their order. */
  name: string
  caption: string
  /** the readme shows the ones in docs/. */
  dirs: readonly ShotDir[]
}
type Step = 'sync' | 'delete' | 'paste' | 'sort' | 'backups' | 'backupsDark'

/** device pixels per CSS pixel for every capture. */
export const captureScale: number = 2

/** the Chrome Web Store's screenshot size, in CSS and output pixels alike. */
export const storeSize: Readonly<Size> = {w: 1280, h: 800}

export const shots: {readonly [step in Step]: Readonly<Shot>} = {
  sync: {
    name: '1-sync',
    caption: 'Your tabs, as one plaintext file.',
    dirs: ['docs/', 'store/screenshots/']
  },
  delete: {
    name: '2-delete',
    caption: 'Delete lines to close tabs.',
    dirs: ['docs/', 'store/screenshots/']
  },
  paste: {
    name: '3-paste',
    caption: 'Paste links to open them.',
    dirs: ['store/screenshots/']
  },
  sort: {
    name: '4-sort',
    caption: 'Sort lines to sort tabs.',
    dirs: ['store/screenshots/']
  },
  backups: {
    name: '5-backups',
    caption: 'Backs up your file before changing it.',
    dirs: ['docs/', 'store/screenshots/']
  },
  backupsDark: {
    name: '5-backups-dark',
    caption: 'Backs up your file before changing it.',
    dirs: ['docs/']
  }
}

/** the demo video's scene, laid out for the store's shape. */
export const shotLayout: Readonly<Layout> = {
  ...storeSize,
  scale: captureScale,
  titleBarH: 36,
  browserScale: 1,
  editorScale: 1.25,
  fontPx: 22.5,
  linePx: 33.75,
  captionPx: 46,
  captionMaxW: 1180,
  winRects: {
    browser: {x: 14, y: 54, w: 600, h: 630},
    editor: {x: 628, y: 50, w: 638, h: 640},
    // over the page, just under the tab strip.
    prompt: {x: 54, y: 132, w: 520, h: 560}
  }
}

/** just the browser, for the options page. */
export const optsLayout: Readonly<Layout> = {
  ...shotLayout,
  winRects: {
    ...shotLayout.winRects,
    browser: {x: 50, y: 54, w: 1180, h: 634}
  }
}

/** a WebP's size in pixels, from its first chunk's header. */
export function webpSize(bin: Uint8Array): Size {
  const chunk = new TextDecoder().decode(bin.subarray(12, 16))
  const u24 = (at: number): number =>
    bin[at]! | (bin[at + 1]! << 8) | (bin[at + 2]! << 16)
  if (chunk === 'VP8X') return {w: 1 + u24(24), h: 1 + u24(27)}
  if (chunk === 'VP8L') {
    const bits =
      bin[21]! | (bin[22]! << 8) | (bin[23]! << 16) | (bin[24]! << 24)
    return {w: 1 + (bits & 0x3fff), h: 1 + ((bits >>> 14) & 0x3fff)}
  }
  if (chunk === 'VP8 ')
    return {
      w: (bin[26]! | (bin[27]! << 8)) & 0x3fff,
      h: (bin[28]! | (bin[29]! << 8)) & 0x3fff
    }
  throw Error(`unknown WebP chunk ${chunk}`)
}

/** a PNG's size in pixels, from its IHDR chunk. */
export function pngSize(bin: Uint8Array): Size {
  const view = new DataView(bin.buffer, bin.byteOffset, bin.byteLength)
  return {w: view.getUint32(16), h: view.getUint32(20)}
}

/** a JPEG's size in pixels, from its start-of-frame segment. */
export function jpegSize(bin: Uint8Array): Size {
  let at = 2
  while (at < bin.length) {
    if (bin[at] !== 0xff) throw Error('not a JPEG segment')
    const marker = bin[at + 1]!
    const length = (bin[at + 2]! << 8) | bin[at + 3]!
    // SOF0 to SOF15, less the DHT, JPG, and DAC markers that share the range.
    if (
      marker >= 0xc0 &&
      marker <= 0xcf &&
      ![0xc4, 0xc8, 0xcc].includes(marker)
    )
      return {
        h: (bin[at + 5]! << 8) | bin[at + 6]!,
        w: (bin[at + 7]! << 8) | bin[at + 8]!
      }
    at += 2 + length
  }
  throw Error('no JPEG frame')
}
