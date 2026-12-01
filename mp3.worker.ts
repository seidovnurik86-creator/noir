/// <reference lib="webworker" />
import * as lame from '@breezystack/lamejs'
const ctx = self as DedicatedWorkerGlobalScope
ctx.onmessage = (event: MessageEvent) => {
  const { left, right, sampleRate, bitrate } = event.data as { left: Float32Array; right?: Float32Array; sampleRate: number; bitrate: number }
  const stereo = !!right
  const encoder = new lame.Mp3Encoder(stereo ? 2 : 1, sampleRate, bitrate)
  const block = 1152
  const chunks: Int8Array[] = []
  const to16 = (samples: Float32Array, start: number, end: number) => {
    const out = new Int16Array(end-start)
    for (let i=0; i<out.length; i++) out[i] = Math.max(-32768, Math.min(32767, Math.round(samples[start+i] * 32767)))
    return out
  }
  for (let i=0; i<left.length; i+=block) {
    const end = Math.min(i+block, left.length)
    const l = to16(left, i, end)
    const r = right ? to16(right, i, end) : undefined
    const encoded = encoder.encodeBuffer(l, r)
    if (encoded.length) chunks.push(encoded)
    if (i % (block*100) === 0) ctx.postMessage({ progress: Math.min(99, Math.round(i/left.length*100)) })
  }
  const tail = encoder.flush()
  if (tail.length) chunks.push(tail)
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  const result = new Uint8Array(total)
  let offset = 0
  chunks.forEach(chunk => { result.set(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength), offset); offset += chunk.byteLength })
  ctx.postMessage({ done: true, bytes: result.buffer }, [result.buffer])
}
export {}
