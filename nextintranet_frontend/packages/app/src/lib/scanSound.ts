/**
 * Short synthesized tones for scan results, so the operator hears the outcome without looking at
 * the screen. Generated with Web Audio — no sound files to ship.
 */

export type ScanSoundKind = "good" | "bad"

const MUTED_STORAGE_KEY = "ni.scanSound.muted"

let audioContext: AudioContext | null = null

const getContext = (): AudioContext | null => {
  if (typeof window === "undefined") return null
  const Ctor =
    window.AudioContext
    || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Ctor) return null
  if (!audioContext) audioContext = new Ctor()
  // Browsers suspend the context until a user gesture; any earlier click/keypress unlocks it.
  if (audioContext.state === "suspended") void audioContext.resume()
  return audioContext
}

const tone = (
  ctx: AudioContext,
  { freq, start, duration, type = "sine", gain = 0.2 }: {
    freq: number
    start: number
    duration: number
    type?: OscillatorType
    gain?: number
  },
) => {
  const osc = ctx.createOscillator()
  const amp = ctx.createGain()
  osc.type = type
  osc.frequency.setValueAtTime(freq, start)
  amp.gain.setValueAtTime(0.0001, start)
  amp.gain.exponentialRampToValueAtTime(gain, start + 0.01)
  amp.gain.setValueAtTime(gain, start + duration - 0.03)
  amp.gain.exponentialRampToValueAtTime(0.0001, start + duration)
  osc.connect(amp).connect(ctx.destination)
  osc.start(start)
  osc.stop(start + duration + 0.02)
}

export const isScanSoundMuted = () => {
  try {
    return window.localStorage.getItem(MUTED_STORAGE_KEY) === "1"
  } catch {
    return false
  }
}

export const setScanSoundMuted = (muted: boolean) => {
  try {
    window.localStorage.setItem(MUTED_STORAGE_KEY, muted ? "1" : "0")
  } catch {
    // Not persisted; fine.
  }
}

/** Rising double beep for success, low buzz twice for an error. */
export function playScanSound(kind: ScanSoundKind) {
  if (isScanSoundMuted()) return
  const ctx = getContext()
  if (!ctx) return
  const now = ctx.currentTime
  if (kind === "good") {
    tone(ctx, { freq: 1320, start: now, duration: 0.08 })
    tone(ctx, { freq: 1760, start: now + 0.09, duration: 0.1 })
    return
  }
  tone(ctx, { freq: 220, start: now, duration: 0.18, type: "square", gain: 0.12 })
  tone(ctx, { freq: 165, start: now + 0.22, duration: 0.3, type: "square", gain: 0.12 })
}
