/**
 * PCM16 audio encoding, decoding, and linear resampling helpers
 * shared by the Live Voice client and backend WebSocket bridge.
 */

export function float32ToPcm16Buffer(float32: Float32Array): ArrayBuffer {
  const buffer = new ArrayBuffer(float32.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < float32.length; i++) {
    const s = Math.max(-1, Math.min(1, float32[i]));
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return buffer;
}

export function pcm16Base64ToFloat32(base64: string): Float32Array {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const int16 = new Int16Array(bytes.buffer);
  const float32 = new Float32Array(int16.length);
  for (let i = 0; i < int16.length; i++) {
    float32[i] = int16[i] / 32768;
  }
  return float32;
}

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

/**
 * Linearly resamples mono 16-bit little-endian PCM between sample rates
 * (e.g. 16kHz -> 24kHz for OpenAI Realtime API compatibility).
 */
export function resamplePcm16(
  input: Buffer | Uint8Array,
  fromRate: number,
  toRate: number
): Buffer {
  if (fromRate === toRate || input.length < 2) {
    return Buffer.from(input);
  }

  const inputSamples = Math.floor(input.length / 2);
  const ratio = fromRate / toRate;
  const outputSamples = Math.max(1, Math.floor(inputSamples / ratio));
  const out = Buffer.allocUnsafe(outputSamples * 2);

  const readSample = (idx: number): number => {
    const clamped = Math.max(0, Math.min(inputSamples - 1, idx));
    const lo = input[clamped * 2];
    const hi = input[clamped * 2 + 1];
    let val = (hi << 8) | lo;
    if (val & 0x8000) val -= 0x10000;
    return val;
  };

  for (let i = 0; i < outputSamples; i++) {
    const srcPos = i * ratio;
    const idx0 = Math.floor(srcPos);
    const idx1 = Math.min(inputSamples - 1, idx0 + 1);
    const frac = srcPos - idx0;
    const s0 = readSample(idx0);
    const s1 = readSample(idx1);
    const interpolated = Math.max(-32768, Math.min(32767, Math.round(s0 + (s1 - s0) * frac)));
    out.writeInt16LE(interpolated, i * 2);
  }

  return out;
}
