import {expect, test} from 'bun:test'
import {cutPresses, mix, sampleRate, toWAV} from './demo-sound.ts'

const press = new Float32Array([0.1, 0.05])

for (const kind of ['MouseDown', 'MouseUp'] as const)
  test(`mix: a ${kind} starts at its time and fades out`, () => {
    const track = mix(1, [{at: 0.5, kind}], [], [])
    expect(track.length).toBe(sampleRate)
    expect(track.findIndex(sample => sample !== 0)).toBe(sampleRate / 2)
    expect(peak(track)).toBeCloseTo(0.11)
    expect(peak(track.subarray(0.58 * sampleRate))).toBeLessThan(0.01)
  })

test('mix: keys take turns with the recorded presses, each loud at its time', () => {
  const track = mix(
    1,
    [
      {at: 0.25, kind: 'Key'},
      {at: 0.5, kind: 'Key'},
      {at: 0.75, kind: 'Key'}
    ],
    [],
    [press, new Float32Array([0.3])]
  )
  const at = (sec: number): number => track[(sec - 0.01) * sampleRate]!
  expect(at(0.25)).toBeCloseTo(0.1)
  expect(at(0.5)).toBeCloseTo(0.3)
  expect(at(0.75)).toBeCloseTo(0.1)
})

test('presses: each is cut at one volume, silent at both ends', () => {
  const recording = new Float32Array(39 * sampleRate).map(
    (_, i) => Math.sin(i / 7) / (1 + (i % 1000))
  )
  const presses = cutPresses(recording)
  expect(presses.length).toBeGreaterThan(5)
  for (const press of presses) {
    expect(peak(press)).toBeLessThanOrEqual(0.1101)
    expect(peak(press)).toBeGreaterThan(0.02)
    expect(Math.abs(press[0]!)).toBe(0)
    expect(Math.abs(press.at(-1)!)).toBe(0)
  }
})

test('mix: narration plays at its time, cut off at the end and at full volume', () => {
  const samples = new Float32Array([0.25, 0.5, 0.75])
  const end = 10 / sampleRate
  const track = mix(
    end,
    [],
    [
      {at: 2 / sampleRate, samples},
      {at: 4 / sampleRate, samples},
      {at: 9 / sampleRate, samples}
    ],
    []
  )
  expect([...track]).toStrictEqual([0, 0, 0.25, 0.5, 1, 0.5, 0.75, 0, 0, 0.25])
})

test('toWAV: a header, then 16-bit samples', () => {
  const bin = toWAV(new Float32Array([0, 1, -1]))
  const view = new DataView(bin.buffer)
  expect(new TextDecoder().decode(bin.subarray(0, 4))).toBe('RIFF')
  expect(view.getUint32(4, true)).toBe(bin.length - 8)
  expect(view.getUint32(24, true)).toBe(sampleRate)
  expect(view.getUint32(40, true)).toBe(6)
  expect([44, 46, 48].map(at => view.getInt16(at, true))).toStrictEqual([
    0, 32_767, -32_767
  ])
})

function peak(samples: Float32Array): number {
  return samples.reduce((max, sample) => Math.max(max, Math.abs(sample)), 0)
}
