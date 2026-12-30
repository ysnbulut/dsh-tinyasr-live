import assert from 'node:assert/strict'
import { audioBase64, createResampler, encodeWave, PcmRecording, SAMPLE_RATE } from '../src/live-audio.js'

{
  const wave = encodeWave(Float32Array.from([0, 0.5, -0.5, 1, -1, 2, -2]))
  const view = new DataView(wave.buffer)
  assert.equal(wave.length, 58)
  assert.equal(String.fromCharCode(...wave.subarray(0, 4)), 'RIFF')
  assert.equal(String.fromCharCode(...wave.subarray(8, 12)), 'WAVE')
  assert.equal(view.getUint32(24, true), SAMPLE_RATE)
  assert.equal(view.getUint16(22, true), 1)
  assert.equal(view.getUint16(34, true), 16)
  assert.equal(view.getUint32(40, true), 14)
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map(i => view.getInt16(44 + i * 2, true)),
    [0, 16384, -16384, 32767, -32768, 32767, -32768])
  assert.equal(audioBase64(Uint8Array.from([0, 1, 2, 253, 254, 255]), text => Buffer.from(text, 'binary').toString('base64')),
    Buffer.from([0, 1, 2, 253, 254, 255]).toString('base64'))
}

{
  const chunks = []
  const resample = createResampler(samples => chunks.push(samples))
  const input = Float32Array.from({ length: 48000 }, (_, i) => Math.sin(i / 100))
  for (let offset = 0; offset < input.length; offset += 127) resample(input.subarray(offset, Math.min(offset + 127, input.length)), 48000)
  const output = chunks.flatMap(chunk => [...chunk])
  assert.ok(Math.abs(output.length - 16000) <= 1, `resampled length ${output.length}`)
  assert.ok(output.every(Number.isFinite))
}

{
  const recording = new PcmRecording({ maxDurationSeconds: 3 / SAMPLE_RATE, AudioContextClass: class {} })
  recording.append(Float32Array.from([1, 2]))
  recording.append(Float32Array.from([3, 4, 5]))
  assert.equal(recording.sampleCount, 3)
  assert.deepEqual([...recording.samples()], [1, 2, 3])
  assert.equal(recording.snapshot(0.00005).length, 44)
  assert.equal(recording.snapshot(2 / SAMPLE_RATE).length, 48)
  await recording.dispose()
  await recording.dispose()
  assert.equal(recording.lifetime.signal.aborted, true)
}

console.log('PASS live audio: WAV, base64, resampler, snapshot cap, cleanup')
