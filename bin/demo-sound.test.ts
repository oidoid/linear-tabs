import {expect, test} from 'bun:test'
import {mix, sampleRate, type SoundKind, toWAV} from './demo-sound.ts'

const kinds: readonly SoundKind[] = ['Key', 'MouseDown', 'MouseUp']

for (const kind of kinds)
  test(`mix: a ${kind} starts at its time and fades out`, () => {
    const track = mix(1, [{at: 0.5, kind}], [])
    expect(track.length).toBe(sampleRate)
    expect(track.findIndex(sample => sample !== 0)).toBe(sampleRate / 2)
    expect(peak(track)).toBeGreaterThan(0.1)
    expect(peak(track.subarray(0.58 * sampleRate))).toBeLessThan(0.01)
  })

test('mix: the same presses make the same sound, and two keys differ', () => {
  const sounds = [
    {at: 0, kind: 'Key'},
    {at: 0.5, kind: 'Key'}
  ] as const
  const track = mix(1, sounds, [])
  expect(mix(1, sounds, [])).toStrictEqual(track)
  expect(track.slice(0, 1000)).not.toStrictEqual(
    track.slice(sampleRate / 2, sampleRate / 2 + 1000)
  )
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
    ]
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
