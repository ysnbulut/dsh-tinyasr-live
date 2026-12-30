const MAX_PENDING_CHUNKS = 250

export class NativeClientSession {
  constructor(connection, { language, onEvents, onFinished, onError }) {
    this.onEvents = onEvents
    this.onFinished = onFinished
    this.onError = onError
    this.closed = false
    this.ready = false
    this.finishing = false
    this.failed = undefined
    this.pending = []
    this.readyResult = Promise.withResolvers()
    this.readyPromise = this.readyResult.promise
    // Always handled: startup can fail before VoiceInput awaits readyPromise.
    this.readyPromise.catch(() => {})
    this.socket = connection.openWebSocket('/api/tinyasr-live')
    this.socket.addEventListener('open', () => {
      if (this.closed) return
      this.socket.send(JSON.stringify({ type: 'start', language }))
    })
    this.socket.addEventListener('message', event => {
      if (this.closed) return
      try {
        const message = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data))
        if (message.type === 'ready') {
          this.ready = true
          this.readyResult.resolve()
          for (const samples of this.pending) this.send(samples)
          this.pending = []
        } else if (message.type === 'events') this.onEvents?.(message.events)
        else if (message.type === 'finished') {
          this.closed = true
          this.onFinished?.()
          if (this.socket.readyState === 1) this.socket.close(1000, 'Done')
        } else if (message.type === 'error') this.fail(new Error(message.message))
      } catch (error) { this.fail(error) }
    })
    this.socket.addEventListener('error', () => this.fail(new Error('TinyASR Live socket error')))
    this.socket.addEventListener('close', () => {
      if (this.closed) return
      this.fail(new Error(this.finishing ? 'TinyASR Live finished without a result' : 'TinyASR Live connection closed'))
    })
  }

  send(samples) {
    if (this.closed || samples.length === 0) return false
    if (!this.ready || this.socket.readyState !== 1) {
      if (this.pending.length >= MAX_PENDING_CHUNKS) {
        this.fail(new Error('TinyASR Live startup is too slow'))
        return false
      }
      this.pending.push(samples.slice())
      return true
    }
    const pcm = new Int16Array(samples.length)
    for (let index = 0; index < samples.length; index++) {
      const sample = Math.max(-1, Math.min(1, samples[index]))
      pcm[index] = Math.round(sample * (sample < 0 ? 32768 : 32767))
    }
    this.socket.send(pcm.buffer)
    return true
  }

  finish() {
    if (this.closed || this.finishing) return false
    if (!this.ready || this.socket.readyState !== 1) {
      this.fail(new Error('TinyASR Live session is not ready'))
      return false
    }
    this.finishing = true
    this.pending = []
    this.socket.send(JSON.stringify({ type: 'finish' }))
    return true
  }

  fail(error) {
    if (this.closed) return
    this.closed = true
    this.failed = error
    this.pending = []
    this.readyResult.reject(error)
    this.onError?.(error)
    if (this.socket.readyState === 0 || this.socket.readyState === 1) this.socket.close(1011, 'TinyASR Live failed')
  }

  close() {
    if (this.closed) return
    this.closed = true
    this.pending = []
    this.readyResult.resolve()
    if (this.socket.readyState === 0 || this.socket.readyState === 1) {
      try {
        if (this.ready && !this.finishing) this.socket.send(JSON.stringify({ type: 'cancel' }))
      } catch {}
      this.socket.close(1000, 'Dictation cancelled')
    }
  }
}
