// the picture for the demo video and the screenshots: a desktop with windows on
// it, drawn as a page. for the video, what happened when is logged as the screen
// records, and each frame is drawn from that log.

/** how long a key label stays up after its key. */
const keyHoldSec: number = 1.2
const rippleSec: number = 0.45
const cardFadeSec: number = 0.5

/** a window. the prompt is Linear Tabs' own, a small window of Chromium's. */
export type Win = 'browser' | 'editor' | 'prompt'
export type Point = {x: number; y: number}
export type Rect = {x: number; y: number; w: number; h: number}

/** a picture's size, and what goes where, all in its own pixels. */
export type Layout = {
  w: number
  h: number
  /** how many of the hidden screen's pixels each one is captured at. */
  scale: number
  /** the title bar drawn over each window, since no window manager runs. */
  titleBarH: number
  /** how big each program draws, so its text reads on a phone. */
  browserScale: number
  editorScale: number
  /** the size of the editor's text, and the height of its lines. */
  fontPx: number
  linePx: number
  captionPx: number
  captionMaxW: number
  /** each window's contents, below its title bar. */
  winRects: {[win in Win]: Rect}
}

/** a key or click as it's sent, for the on-screen labels. */
export type KeyEvent = {
  at: number
  label: string
  /** a character of typed text, which runs together with the ones around it. */
  typed: boolean
  click: boolean
}

/** everything a frame is drawn from, in order, in seconds since the start. */
export type Log = {
  /** the open windows, from front to back. */
  stacks: {at: number; wins: readonly Win[]}[]
  pointers: {at: number; x: number; y: number}[]
  titles: {at: number; win: Win; text: string}[]
  captions: {at: number; text: string}[]
  keys: KeyEvent[]
  /** when the end card starts to show. */
  cardAt: number
}

/** one frame of the video. */
export type Scene = {
  stack: readonly Win[]
  titles: {[win in Win]: string}
  /** undefined for none. */
  pointer: Point | undefined
  /** how far a click's ring has spread, from 0 to 1; undefined for none. */
  ripple: number | undefined
  caption: string
  keys: string
  /** the end card's opacity. */
  card: number
}

export const videoLayout: Readonly<Layout> = {
  w: 1920,
  h: 1080,
  scale: 1,
  titleBarH: 44,
  browserScale: 1.25,
  editorScale: 1.5,
  fontPx: 31.5,
  linePx: 37.5,
  captionPx: 40,
  captionMaxW: 1260,
  winRects: {
    browser: {x: 24, y: 72, w: 950, h: 772},
    editor: {x: 990, y: 64, w: 906, h: 806},
    // over the page, just under the tab strip. its size is how Linear Tabs
    // opens it.
    prompt: {x: 174, y: 170, w: 650, h: 700}
  }
}
export const wins: readonly Win[] = ['browser', 'editor', 'prompt']

/**
 * where each window's contents are on the hidden screen, which is captured: side
 * by side, so none covers another.
 */
export function screenRectsOf(layout: Readonly<Layout>): {
  readonly [win in Win]: Readonly<Rect>
} {
  const {browser, editor, prompt} = layout.winRects
  const at = (x: number, rect: Readonly<Rect>): Rect => ({
    x,
    y: 0,
    w: rect.w * layout.scale,
    h: rect.h * layout.scale
  })
  const browserX = prompt.w * layout.scale + 10
  return {
    prompt: at(0, prompt),
    browser: at(browserX, browser),
    editor: at(browserX + browser.w * layout.scale + 10, editor)
  }
}

/**
 * the point on the hidden screen under a point on the desktop, in whichever
 * window is on top there; undefined over the wallpaper or a title bar.
 */
export function toScreen(
  layout: Readonly<Layout>,
  point: Readonly<Point>,
  stack: readonly Win[]
): Point | undefined {
  for (const win of stack) {
    const rect = layout.winRects[win]
    const x = point.x - rect.x
    const y = point.y - rect.y
    if (x < 0 || x >= rect.w || y < -layout.titleBarH || y >= rect.h) continue
    if (y < 0) return undefined
    const screen = screenRectsOf(layout)[win]
    return {
      x: Math.round(screen.x + x * layout.scale),
      y: Math.round(screen.y + y * layout.scale)
    }
  }
  return undefined
}

/** what the video shows at a time. */
export function sceneAt(log: Readonly<Log>, sec: number): Scene {
  const click = log.keys.findLast(key => key.click && key.at <= sec)
  const titleOf = (win: Win): string =>
    textAt(
      log.titles.filter(title => title.win === win),
      sec
    )
  const ripple = click ? (sec - click.at) / rippleSec : 1
  return {
    stack: log.stacks.findLast(stack => stack.at <= sec)?.wins ?? [],
    titles: {
      browser: 'Chromium',
      editor: titleOf('editor'),
      prompt: titleOf('prompt')
    },
    pointer: pointerAt(log.pointers, sec),
    ripple: ripple < 1 ? ripple : undefined,
    // the card says its own.
    caption: sec < log.cardAt ? textAt(log.captions, sec) : '',
    keys: keysAt(log.keys, sec),
    card: Math.max(0, Math.min(1, (sec - log.cardAt) / cardFadeSec))
  }
}

/** eases from 0 to 1, as a hand moves. */
export function ease(frac: number): number {
  return (1 - Math.cos(Math.PI * Math.max(0, Math.min(1, frac)))) / 2
}

/** the page each frame is drawn on, by `drawScene()`. */
export function sceneHTML(
  layout: Readonly<Layout>,
  icons: {readonly [win in Win]: string},
  card: string
): string {
  const {titleBarH} = layout
  // the title bar's parts, sized for one 44 tall.
  const px = (size: number): string => `${(size * titleBarH) / 44}px`
  const win = (win: Win): string => {
    const {x, y, w, h} = layout.winRects[win]
    return `<div class="win" id="${win}" style="left: ${x}px; top: ${y - titleBarH}px; width: ${w}px; height: ${h + titleBarH}px">
      <div class="bar"><img src="${icons[win]}" alt=""><b></b><span>–</span><span>□</span><span>✕</span></div>
      <img class="shot" style="width: ${w}px; height: ${h}px" alt="">
    </div>`
  }
  return `<!doctype html><meta charset="utf-8"><title>Linear Tabs Demo</title>
    <style>
      * { box-sizing: border-box }
      body { margin: 0; width: ${layout.w}px; height: ${layout.h}px; overflow: hidden; font-family: 'DejaVu Sans', sans-serif; color: #1f2328 }
      #desk, #card { position: absolute; inset: 0 }
      /* keeps the windows' order to themselves, under the card. */
      #desk { isolation: isolate }
      #desk { background: radial-gradient(circle at 78% 12%, #ffd9a8 0, transparent 42%), radial-gradient(circle at 12% 88%, #2c5f8a 0, transparent 52%), linear-gradient(150deg, #6fb1c9, #7d7fc0 55%, #c97f9d) }
      .win { position: absolute; overflow: hidden; border-radius: 12px; background: white; box-shadow: 0 0 0 1px #0004, 0 10px 24px #0005 }
      .win.front { box-shadow: 0 0 0 1px #0005, 0 26px 70px #000a }
      .bar { display: flex; align-items: center; gap: ${px(11)}; height: ${titleBarH}px; padding: 0 ${px(16)}; font-size: ${px(21)}; background: #e4e6ea; color: #7a828b }
      .bar img { width: ${px(28)}; height: ${px(28)} }
      .bar b { flex: 1 }
      .bar span { width: ${px(28)}; text-align: center; font-family: 'DejaVu Sans', sans-serif }
      .front .bar { background: #2f3640; color: white }
      .shot { display: block }
      #pointer { position: absolute; z-index: 9; width: 40px }
      #ripple { position: absolute; z-index: 9; border: 4px solid #e5484d; border-radius: 50% }
      #keys, #caption { position: absolute; left: 50%; translate: -50% }
      #keys { top: 882px; padding: 5px 20px 7px; border-radius: 10px; background: white; border: 2px solid #1f2328; border-bottom-width: 6px; font: 700 32px 'DejaVu Sans Mono', monospace; white-space: pre }
      #caption { bottom: 14px; width: max-content; max-width: ${layout.captionMaxW}px; padding: .2em .7em .25em; border-radius: 16px; background: #14181ee8; color: white; font-size: ${layout.captionPx}px; line-height: 1.2; text-align: center; text-wrap: balance }
    </style>
    <div id="desk">${wins.map(win).join('')}
      <div id="ripple"></div>
      <svg id="pointer" viewBox="0 0 26 38"><path d="M2 2 V29 L8.5 23 L13 34 L18 32 L13.5 21.5 H22 Z" fill="black" stroke="white" stroke-width="2.5" stroke-linejoin="round"/></svg>
    </div>
    <div id="keys"></div>
    <div id="caption"></div>
    <div id="card">${card}</div>
    <script>${drawScene.toString()}</script>`
}

/**
 * shows a scene, once its windows' images are ready. runs in the page, so it
 * uses nothing from this file.
 */
export async function drawScene(
  scene: Scene,
  shots: {readonly [win in Win]?: string}
): Promise<void> {
  const find = (id: string): HTMLElement => document.getElementById(id)!
  for (const el of document.querySelectorAll<HTMLElement>('.win')) {
    const win = el.id as Win
    const depth = scene.stack.indexOf(win)
    el.style.display = depth < 0 ? 'none' : ''
    if (depth < 0) continue
    el.style.zIndex = String(scene.stack.length - depth)
    el.classList.toggle('front', depth === 0)
    el.querySelector('b')!.textContent = scene.titles[win]
    const img = el.querySelector<HTMLImageElement>('.shot')!
    img.src = shots[win]!
    await img.decode()
  }
  const {pointer, ripple} = scene
  find('pointer').style.display = pointer ? '' : 'none'
  // the arrow's tip is 3 in from its image's corner.
  find('pointer').style.translate = pointer
    ? `${pointer.x - 3}px ${pointer.y - 3}px`
    : ''
  const ring = find('ripple').style
  const size = 20 + (ripple ?? 0) * 70
  ring.opacity = String(ripple == null ? 0 : 1 - ripple)
  ring.width = ring.height = `${size}px`
  ring.translate = pointer
    ? `${pointer.x - size / 2}px ${pointer.y - size / 2}px`
    : ''
  for (const id of ['keys', 'caption'] as const) {
    find(id).textContent = scene[id]
    find(id).style.visibility = scene[id] ? 'visible' : 'hidden'
  }
  find('card').style.opacity = String(scene.card)
}

/** a run of keys as one label: typed text runs together, repeats are counted. */
export function keycast(run: readonly Readonly<KeyEvent>[]): string {
  let text = ''
  for (let i = 0; i < run.length; i++) {
    const key = run[i]!
    if (i && !(key.typed && run[i - 1]!.typed)) text += '  '
    text += key.label
    if (key.typed) continue
    let count = 1
    while (run[i + 1]?.label === key.label && !run[i + 1]!.typed) {
      count++
      i++
    }
    if (count > 1) text += ` ×${count}`
  }
  return text
}

/**
 * the keys pressed up to now, like a keycast: a run ends at a pause or a
 * click, which stands alone.
 */
function keysAt(keys: readonly Readonly<KeyEvent>[], sec: number): string {
  let run: Readonly<KeyEvent>[] = []
  for (const key of keys) {
    if (key.at > sec) break
    const prev = run.at(-1)
    if (prev && (key.at - prev.at > keyHoldSec || key.click || prev.click))
      run = []
    run.push(key)
  }
  const last = run.at(-1)
  return last && sec - last.at < keyHoldSec ? keycast(run) : ''
}

function pointerAt(
  pointers: readonly {
    readonly at: number
    readonly x: number
    readonly y: number
  }[],
  sec: number
): Point {
  const i = pointers.findLastIndex(pointer => pointer.at <= sec)
  const from = pointers[Math.max(0, i)]
  if (!from) throw Error('no pointer logged')
  const to = pointers[i + 1]
  if (i < 0 || !to) return {x: from.x, y: from.y}
  const frac = (sec - from.at) / (to.at - from.at)
  return {
    x: from.x + (to.x - from.x) * frac,
    y: from.y + (to.y - from.y) * frac
  }
}

function textAt(
  texts: readonly {readonly at: number; readonly text: string}[],
  sec: number
): string {
  return texts.findLast(text => text.at <= sec)?.text ?? ''
}
