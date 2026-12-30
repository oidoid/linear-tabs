import {expect, test} from 'bun:test'
import {
  keycast,
  type KeyEvent,
  type Log,
  sceneAt,
  toScreen,
  videoLayout
} from './demo-scene.ts'

const log: Readonly<Log> = {
  stacks: [
    {at: 0, wins: ['browser', 'editor']},
    {at: 3, wins: ['prompt', 'browser', 'editor']}
  ],
  titles: [
    {at: 0, win: 'editor', text: 'linear.tabs'},
    {at: 1, win: 'editor', text: '● linear.tabs'},
    {at: 3, win: 'prompt', text: 'Close 30 tabs?'}
  ],
  pointers: [
    {at: 1, x: 10, y: 10},
    {at: 2, x: 20, y: 30}
  ],
  captions: [
    {at: 0, text: 'One.'},
    {at: 2, text: 'Two.'}
  ],
  keys: [
    key(0.5, 'a', 'Typed'),
    key(0.6, 'b', 'Typed'),
    key(2, 'Click line 1', 'Click')
  ],
  cardAt: 9
}

test('scene: the pointer moves between its logged places', () => {
  expect(sceneAt(log, 0).pointer).toStrictEqual({x: 10, y: 10})
  expect(sceneAt(log, 1.5).pointer).toStrictEqual({x: 15, y: 20})
  expect(sceneAt(log, 4).pointer).toStrictEqual({x: 20, y: 30})
})

test('scene: windows, titles, and captions are the latest', () => {
  const before = sceneAt(log, 1.5)
  expect(before.stack).toStrictEqual(['browser', 'editor'])
  expect(before.titles.editor).toBe('● linear.tabs')
  expect(before.titles.prompt).toBe('')
  expect(before.caption).toBe('One.')
  const after = sceneAt(log, 3)
  expect(after.stack).toStrictEqual(['prompt', 'browser', 'editor'])
  expect(after.titles.prompt).toBe('Close 30 tabs?')
  expect(after.caption).toBe('Two.')
})

test('scene: the end card fades in and drops the caption', () => {
  expect(sceneAt(log, 8.9).card).toBe(0)
  expect(sceneAt(log, 9.25).card).toBe(0.5)
  expect(sceneAt(log, 9.25).caption).toBe('')
  expect(sceneAt(log, 20).card).toBe(1)
})

test('scene: keys show from when they are pressed until a pause or a click', () => {
  expect(sceneAt(log, 0.4).keys).toBe('')
  expect(sceneAt(log, 0.55).keys).toBe('a')
  expect(sceneAt(log, 1).keys).toBe('ab')
  expect(sceneAt(log, 1.9).keys).toBe('')
  expect(sceneAt(log, 2.1).keys).toBe('Click line 1')
})

test('scene: only a click rings', () => {
  expect(sceneAt(log, 0.6).ripple).toBeUndefined()
  expect(sceneAt(log, 2).ripple).toBe(0)
  expect(sceneAt(log, 3).ripple).toBeUndefined()
})

test('keycast: typed text runs together, and repeats are counted', () => {
  expect(
    keycast([
      key(0, 'Shift+↓'),
      key(0, 'Shift+↓'),
      key(0, 'Ctrl+S'),
      key(0, 'o', 'Typed'),
      key(0, 'o', 'Typed'),
      key(0, '⏎')
    ])
  ).toBe('Shift+↓ ×2  Ctrl+S  oo  ⏎')
})

test('toScreen: a point is on the front window there', () => {
  const point = {x: 300, y: 300}
  expect(toScreen(videoLayout, point, ['browser', 'editor'])).toStrictEqual({
    x: 936,
    y: 228
  })
  expect(
    toScreen(videoLayout, point, ['prompt', 'browser', 'editor'])
  ).toStrictEqual({
    x: 126,
    y: 130
  })
  expect(
    toScreen(videoLayout, {x: 1000, y: 100}, ['browser', 'editor'])
  ).toStrictEqual({
    x: 1630,
    y: 36
  })
})

test('toScreen: the wallpaper and title bars are not on screen', () => {
  expect(
    toScreen(videoLayout, {x: 5, y: 5}, ['browser', 'editor'])
  ).toBeUndefined()
  // the prompt's title bar, over the browser.
  expect(
    toScreen(videoLayout, {x: 300, y: 150}, ['prompt', 'browser'])
  ).toBeUndefined()
})

test('windows: Chromium is on the left, clear of the editor and the edges', () => {
  const {h: videoH, titleBarH, w: videoW, winRects} = videoLayout
  const {browser, editor} = winRects
  expect(browser.x + browser.w).toBeLessThan(editor.x)
  for (const {x, y, w, h} of Object.values(winRects)) {
    expect(Math.min(x, y - titleBarH)).toBeGreaterThan(0)
    expect(x + w).toBeLessThan(videoW)
    expect(y + h).toBeLessThan(videoH)
  }
})

function key(at: number, label: string, kind?: 'Typed' | 'Click'): KeyEvent {
  return {at, label, typed: kind === 'Typed', click: kind === 'Click'}
}
