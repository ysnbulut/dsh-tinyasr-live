export const SAMPLE_RATE = 16000

export class RecordingError extends Error {
  constructor(kind) {
    super(kind)
    this.kind = kind
    this.name = 'RecordingError'
  }
}

export function encodeWave(samples, sampleRate = SAMPLE_RATE) {
  const bytes = new Uint8Array(44 + samples.length * 2)
  const view = new DataView(bytes.buffer)
  const text = (offset, value) => {
    for (let index = 0; index < value.length; index++) bytes[offset + index] = value.charCodeAt(index)
  }
  text(0, 'RIFF')
  view.setUint32(4, bytes.length - 8, true)
  text(8, 'WAVE')
  text(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  text(36, 'data')
  view.setUint32(40, samples.length * 2, true)
  for (let index = 0; index < samples.length; index++) {
    const sample = Math.max(-1, Math.min(1, samples[index]))
    view.setInt16(44 + index * 2, Math.round(sample * (sample < 0 ? 32768 : 32767)), true)
  }
  return bytes
}

export function audioBase64(bytes, encode = globalThis.btoa) {
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192))
  }
  return encode(binary)
}

// Streaming linear resampler. Input blocks are never retained by the resampler.
export function createResampler(deliver, outputRate = SAMPLE_RATE) {
  let position = 0
  let previous = 0
  let havePrevious = false
  return (input, inputRate) => {
    if (input.length === 0) return
    if (!Number.isFinite(inputRate) || inputRate <= 0) throw new RangeError('Invalid input sample rate')
    if (inputRate === outputRate) {
      position = 0
      previous = input[input.length - 1]
      havePrevious = true
      deliver(input.slice())
      return
    }
    const ratio = inputRate / outputRate
    const output = []
    while (position < input.length) {
      if (position < 0) {
        if (!havePrevious) break
        const fraction = position + 1
        output.push(previous + (input[0] - previous) * fraction)
      } else {
        const index = Math.floor(position)
        const fraction = position - index
        if (index >= input.length - 1 && fraction > 0) break
        const next = input[Math.min(index + 1, input.length - 1)]
        output.push(input[index] + (next - input[index]) * fraction)
      }
      position += ratio
    }
    position -= input.length
    previous = input[input.length - 1]
    havePrevious = true
    if (output.length > 0) deliver(Float32Array.from(output))
  }
}

function mediaError(error) {
  if (typeof DOMException !== 'undefined' && error instanceof DOMException) {
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError') return new RecordingError('permission')
    if (error.name === 'NotFoundError' || error.name === 'OverconstrainedError' || error.name === 'NotReadableError') {
      return new RecordingError('deviceMissing')
    }
  }
  return error
}

export class PcmRecording {
  constructor({ onDispose = () => {}, onAudio, deviceId = '', maxDurationSeconds = 600,
    AudioContextClass = globalThis.AudioContext, mediaDevices = globalThis.navigator?.mediaDevices } = {}) {
    this.onDispose = onDispose
    this.onAudio = onAudio
    this.deviceId = deviceId
    this.maxSamples = Math.max(1, Math.floor(maxDurationSeconds * SAMPLE_RATE))
    this.AudioContextClass = AudioContextClass
    this.mediaDevices = mediaDevices
    this.chunks = []
    this.sampleCount = 0
    this.level = 0
    this.meter = new Float32Array(256)
    this.lifetime = new AbortController()
  }

  async open(onError, capture) {
    if (!this.mediaDevices?.getUserMedia) throw new RecordingError('unavailable')
    if (typeof this.AudioContextClass !== 'function') throw new RecordingError('unavailable')
    let stream
    try {
      stream = await this.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          ...(this.deviceId === '' ? {} : { deviceId: { exact: this.deviceId } }),
        },
        video: false,
      })
    } catch (error) {
      throw mediaError(error)
    }
    if (this.lifetime.signal.aborted) {
      stream.getTracks().forEach(track => track.stop())
      throw new RecordingError('cancelled')
    }
    this.stream = stream
    try {
      this.context = new this.AudioContextClass()
      this.source = this.context.createMediaStreamSource(stream)
      this.analyser = this.context.createAnalyser()
      this.analyser.fftSize = this.meter.length
      this.source.connect(this.analyser)
      if (capture) {
        this.processor = this.context.createScriptProcessor(4096, 1, 1)
        this.silence = this.context.createGain()
        this.silence.gain.value = 0
        const resample = createResampler(samples => this.append(samples))
        this.processor.onaudioprocess = event => {
          if (this.lifetime.signal.aborted) return
          const input = event.inputBuffer.getChannelData(0)
          let sum = 0
          for (const sample of input) sum += sample * sample
          this.level = Math.sqrt(sum / Math.max(1, input.length))
          resample(input, event.inputBuffer.sampleRate)
          event.outputBuffer.getChannelData(0).fill(0)
        }
        this.source.connect(this.processor)
        this.processor.connect(this.silence)
        this.silence.connect(this.context.destination)
      }
      const ended = () => this.interrupted(onError)
      for (const track of stream.getAudioTracks()) {
        track.addEventListener('ended', ended, { signal: this.lifetime.signal })
      }
      if (this.context.state === 'suspended') await this.context.resume()
      if (this.lifetime.signal.aborted) throw new RecordingError('cancelled')
    } catch (error) {
      await this.dispose()
      throw error
    }
  }

  async preview(onError) {
    await this.open(onError, false)
  }

  async start(onError) {
    await this.open(onError, true)
  }

  interrupted(onError) {
    if (this.lifetime.signal.aborted) return
    void this.dispose().catch(() => undefined)
    try { onError?.(new RecordingError('interrupted')) }
    catch (error) { console.error('Speech recording error handler failed', error) }
  }

  append(samples) {
    const remaining = this.maxSamples - this.sampleCount
    if (remaining <= 0) return
    const accepted = samples.length > remaining ? samples.slice(0, remaining) : samples
    if (accepted.length > 0) this.onAudio?.(accepted)
    this.chunks.push(accepted.slice())
    this.sampleCount += accepted.length
  }

  samples() {
    const result = new Float32Array(this.sampleCount)
    let offset = 0
    for (const chunk of this.chunks) {
      result.set(chunk, offset)
      offset += chunk.length
    }
    return result
  }

  snapshot(maxDurationSeconds = this.maxSamples / SAMPLE_RATE) {
    const limit = Math.max(0, Math.min(this.sampleCount, Math.floor(maxDurationSeconds * SAMPLE_RATE)))
    return encodeWave(this.samples().subarray(0, limit))
  }

  amplitude() {
    if (this.processor) return this.level
    if (!this.analyser) return 0
    this.analyser.getFloatTimeDomainData(this.meter)
    let sum = 0
    for (const sample of this.meter) sum += sample * sample
    return Math.sqrt(sum / this.meter.length)
  }

  deviceInfo() {
    const track = this.stream?.getAudioTracks()[0]
    return track ? { label: track.label, groupId: track.getSettings().groupId ?? '' } : undefined
  }

  async stop(maxDurationSeconds = this.maxSamples / SAMPLE_RATE) {
    if (!this.processor || this.sampleCount === 0) {
      await this.dispose()
      throw new RecordingError('empty')
    }
    try {
      this.lifetime.signal.throwIfAborted()
      return this.snapshot(maxDurationSeconds)
    } finally {
      await this.dispose()
    }
  }

  dispose() {
    if (!this.disposal) {
      this.lifetime.abort(new RecordingError('cancelled'))
      this.disposal = this.release()
    }
    return this.disposal
  }

  async release() {
    if (this.processor) this.processor.onaudioprocess = null
    try { this.source?.disconnect() } catch {}
    try { this.processor?.disconnect() } catch {}
    try { this.analyser?.disconnect() } catch {}
    try { this.silence?.disconnect() } catch {}
    this.stream?.getTracks().forEach(track => track.stop())
    const context = this.context
    this.stream = undefined
    this.source = undefined
    this.processor = undefined
    this.analyser = undefined
    this.silence = undefined
    this.context = undefined
    this.chunks = []
    this.sampleCount = 0
    try {
      if (context && context.state !== 'closed') await context.close()
    } finally {
      this.onDispose()
    }
  }
}

// Keep the original client's constructor name at the integration boundary.
export { PcmRecording as Recording }
