// the demo video's sound: made-up key and mouse clicks, and narration clips,
// mixed into one track.

export const sampleRate: number = 48_000

export type SoundKind = 'Key' | 'MouseDown' | 'MouseUp'
/** a press as it's sent, in seconds since the video began. */
export type Sound = {at: number; kind: SoundKind}
/** narration, as samples from -1 to 1 at sampleRate. */
export type Clip = {at: number; samples: Float32Array}

/** a ringing part of a click: its pitch, how fast it fades, and its volume. */
type Tone = {hz: number; fadeSec: number; gain: number}
type Click = {
  tones: readonly Tone[]
  /** a hiss that fades, for the contact itself. */
  noise: {fadeSec: number; gain: number}
}

const clicks: {readonly [kind in SoundKind]: Click} = {
  // a dull thock with a little click on top.
  Key: {
    tones: [
      {hz: 190, fadeSec: 0.014, gain: 0.2},
      {hz: 1150, fadeSec: 0.005, gain: 0.1},
      {hz: 2900, fadeSec: 0.002, gain: 0.05}
    ],
    noise: {fadeSec: 0.004, gain: 0.12}
  },
  // sharper than a key, and the release is lighter than the press.
  MouseDown: {
    tones: [
      {hz: 900, fadeSec: 0.004, gain: 0.12},
      {hz: 3400, fadeSec: 0.003, gain: 0.2}
    ],
    noise: {fadeSec: 0.002, gain: 0.16}
  },
  MouseUp: {
    tones: [
      {hz: 1200, fadeSec: 0.003, gain: 0.06},
      {hz: 4300, fadeSec: 0.002, gain: 0.12}
    ],
    noise: {fadeSec: 0.0015, gain: 0.1}
  }
}
const clickSec: number = 0.09

/** one track with every sound and clip at its time, silent elsewhere. */
export function mix(
  sec: number,
  sounds: readonly Readonly<Sound>[],
  clips: readonly Readonly<Clip>[]
): Float32Array {
  const track = new Float32Array(Math.round(sec * sampleRate))
  for (const [i, sound] of sounds.entries())
    add(track, sound.at, newClick(sound.kind, i))
  for (const clip of clips) add(track, clip.at, clip.samples)
  return track.map(sample => Math.max(-1, Math.min(1, sample)))
}

/** a mono 16-bit WAV file. */
export function toWAV(samples: Float32Array): Uint8Array<ArrayBuffer> {
  const headerSize = 44
  const dataSize = samples.length * 2
  const bin = new Uint8Array(headerSize + dataSize)
  const view = new DataView(bin.buffer)
  const text = new TextEncoder()
  bin.set(text.encode('RIFF'), 0)
  view.setUint32(4, headerSize - 8 + dataSize, true)
  bin.set(text.encode('WAVEfmt '), 8)
  view.setUint32(16, 16, true) // the format block's size.
  view.setUint16(20, 1, true) // PCM.
  view.setUint16(22, 1, true) // channels.
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true) // bytes a second.
  view.setUint16(32, 2, true) // bytes a frame.
  view.setUint16(34, 16, true) // bits a sample.
  bin.set(text.encode('data'), 36)
  view.setUint32(40, dataSize, true)
  for (const [i, sample] of samples.entries())
    view.setInt16(headerSize + i * 2, Math.round(sample * 32_767), true)
  return bin
}

/** adds samples to the track, dropping any outside it. */
function add(track: Float32Array, at: number, samples: Float32Array): void {
  const start = Math.round(at * sampleRate)
  for (const [i, sample] of samples.entries())
    if (start + i >= 0 && start + i < track.length) track[start + i]! += sample
}

/** a click, its pitch and volume varied by the seed, as real keys' are. */
function newClick(kind: SoundKind, seed: number): Float32Array {
  const rnd = newRandom(seed)
  const pitch = 0.9 + rnd() * 0.2
  const volume = 0.8 + rnd() * 0.2
  const {tones, noise} = clicks[kind]
  const samples = new Float32Array(Math.round(clickSec * sampleRate))
  for (const i of samples.keys()) {
    const sec = i / sampleRate
    let sample = noise.gain * (rnd() * 2 - 1) * Math.exp(-sec / noise.fadeSec)
    for (const {hz, fadeSec, gain} of tones)
      sample +=
        gain *
        Math.cos(2 * Math.PI * hz * pitch * sec) *
        Math.exp(-sec / fadeSec)
    samples[i] = sample * volume
  }
  return samples
}

/** repeatable random numbers from 0 to 1, so a video's sound can be remade. */
function newRandom(seed: number): () => number {
  let state = seed + 1
  return () => {
    // https://en.wikipedia.org/wiki/Lehmer_random_number_generator.
    state = (state * 48_271) % 2_147_483_647
    return state / 2_147_483_647
  }
}
