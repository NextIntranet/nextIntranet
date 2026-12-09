import type { ScannerFeedbackConfig, ScannerFeedbackResult } from "./types"

const SIMPLE_ESCAPES: Record<string, number> = {
  r: 0x0d,
  n: 0x0a,
  t: 0x09,
  e: 0x1b,
  "0": 0x00,
  "\\": 0x5c,
}

/**
 * Turn a configured reply such as `\x07` or `OK\r` into bytes. Unknown escapes are kept literally,
 * other characters are UTF-8 encoded.
 */
export function decodeScannerFeedback(sequence: string | null | undefined): Uint8Array {
  if (!sequence) return new Uint8Array()
  const bytes: number[] = []
  const encoder = new TextEncoder()
  for (let i = 0; i < sequence.length; i += 1) {
    const char = sequence[i]
    if (char === "\\" && i + 1 < sequence.length) {
      const next = sequence[i + 1]
      if ((next === "x" || next === "X") && /^[0-9a-fA-F]{2}$/u.test(sequence.slice(i + 2, i + 4))) {
        bytes.push(parseInt(sequence.slice(i + 2, i + 4), 16))
        i += 3
        continue
      }
      if (next in SIMPLE_ESCAPES) {
        bytes.push(SIMPLE_ESCAPES[next])
        i += 1
        continue
      }
    }
    bytes.push(...encoder.encode(char))
  }
  return Uint8Array.from(bytes)
}

export function feedbackBytes(
  config: ScannerFeedbackConfig | null | undefined,
  result: ScannerFeedbackResult,
): Uint8Array {
  return decodeScannerFeedback(result === "good" ? config?.good : config?.bad)
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ""
  bytes.forEach((byte) => {
    binary += String.fromCharCode(byte)
  })
  return btoa(binary)
}
