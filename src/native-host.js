import { randomUUID } from 'node:crypto'
import { Worker } from 'node:worker_threads'
import WebSocket, { WebSocketServer } from 'ws'

const SOCKET_PATH = '/api/tinyasr-live'
const MAX_BUFFERED_BYTES = 4 * 1024 * 1024
const MAX_MESSAGE_BYTES = 2 * 1024 * 1024

function send(socket, value) {
  if (socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > MAX_BUFFERED_BYTES) {
    if (socket.readyState === WebSocket.OPEN) socket.close(1013, 'TinyASR client too slow')
    return false
  }
  socket.send(JSON.stringify(value), error => {
    if (error && socket.readyState === WebSocket.OPEN) socket.close(1011, 'TinyASR send failed')
  })
  return true
}

export class NativeTinyASRHost {
  constructor(options) {
    this.options = options
    this.logger = options.logger
    this.workers = new Map()
    this.sessions = new Map()
    this.server = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES })
    this.lifetime = new AbortController()
  }

  register(ctx) {
    ctx.effect(() => {
      const dispose = ctx.webServer.registerUpgrade({
        path: SOCKET_PATH,
        auth: 'required',
        handler: (req, socket, head, peer) => {
          if (!peer) { socket.destroy(); return }
          this.server.handleUpgrade(req, socket, head, ws => this.open(ws, peer))
        },
      })
      return async () => {
        dispose()
        await this.dispose()
      }
    })
  }

  ensureWorker(key, options) {
    const existing = this.workers.get(key)
    if (existing) return existing.worker
    const worker = new Worker(new URL('./native-worker.js', import.meta.url), {
      workerData: {
        packageDir: options.packageDir,
        packPath: options.packPath,
        packId: options.packId,
        languages: options.languages,
        defaultLanguage: options.defaultLanguage,
      },
      name: `tinyasr-live-${options.packId}`,
    })
    const entry = { worker, options }
    this.workers.set(key, entry)
    worker.on('message', message => {
      const session = this.sessions.get(message.id)
      if (!session || session.closed || session.worker !== worker) return
      if (message.type === 'ready') {
        session.ready = true
        send(session.socket, { type: 'ready', id: message.id })
      } else if (message.type === 'events') {
        send(session.socket, { type: 'events', id: message.id, events: message.events })
      } else if (message.type === 'finished') {
        send(session.socket, { type: 'finished', id: message.id })
        session.started = false
        this.closeSession(session, 1000)
      } else if (message.type === 'cancelled') {
        send(session.socket, { type: 'cancelled', id: message.id })
      } else if (message.type === 'error') {
        send(session.socket, { type: 'error', id: message.id, message: message.message })
        this.closeSession(session, 1011)
      }
    })
    worker.on('error', error => {
      this.logger?.warn?.('TinyASR Live worker error', error)
      for (const session of [...this.sessions.values()]) {
        if (session.worker !== worker) continue
        send(session.socket, { type: 'error', id: session.id, message: error.message })
        this.closeSession(session, 1011)
      }
      if (this.workers.get(key) === entry) this.workers.delete(key)
    })
    worker.on('exit', code => {
      if (this.workers.get(key) !== entry || code === 0) return
      for (const session of [...this.sessions.values()]) {
        if (session.worker === worker) this.closeSession(session, 1011)
      }
      this.workers.delete(key)
    })
    return worker
  }

  open(socket, peer) {
    if (this.lifetime.signal.aborted) { socket.close(1001, 'Provider unloading'); return }
    const session = { id: randomUUID(), socket, peer, closed: false, started: false, ready: false, worker: undefined }
    this.sessions.set(session.id, session)
    const abort = () => this.closeSession(session, 1001)
    peer.signal.addEventListener('abort', abort, { once: true })
    session.removeAbort = () => peer.signal.removeEventListener('abort', abort)
    socket.on('close', () => this.closeSession(session, 1000))
    socket.on('error', error => {
      this.logger?.warn?.('TinyASR Live socket error', error)
      this.closeSession(session, 1011)
    })
    socket.on('message', (data, isBinary) => {
      if (session.closed) return
      try {
        if (isBinary) {
          if (!session.ready) throw new Error('Wait for the TinyASR session to become ready')
          if (data.byteLength > MAX_MESSAGE_BYTES) throw new Error('Audio frame too large')
          const samples = new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice()
          session.worker.postMessage({ type: 'audio', id: session.id, samples }, [samples.buffer])
          return
        }
        const message = JSON.parse(data.toString('utf8'))
        if (message.type === 'start') {
          if (session.started) throw new Error('TinyASR session already started')
          const options = this.options.selectSession(message.language)
          session.started = true
          session.language = options.defaultLanguage
          session.worker = this.ensureWorker(options.packId, options)
          session.worker.postMessage({ type: 'start', id: session.id, language: options.defaultLanguage })
        } else if (message.type === 'finish') {
          if (!session.ready) throw new Error('TinyASR session is not ready')
          session.worker.postMessage({ type: 'finish', id: session.id })
        } else if (message.type === 'cancel') {
          this.closeSession(session, 1000)
        } else {
          throw new Error('Unknown TinyASR Live message')
        }
      } catch (error) {
        send(socket, { type: 'error', id: session.id, message: error instanceof Error ? error.message : String(error) })
        this.closeSession(session, 1008)
      }
    })
  }

  closeSession(session, code) {
    if (session.closed) return
    session.closed = true
    this.sessions.delete(session.id)
    session.removeAbort?.()
    if (session.started && session.worker) session.worker.postMessage({ type: 'cancel', id: session.id })
    if (session.socket.readyState === WebSocket.OPEN) session.socket.close(code, 'TinyASR session closed')
  }

  async dispose() {
    if (this.lifetime.signal.aborted) return
    this.lifetime.abort()
    for (const session of [...this.sessions.values()]) this.closeSession(session, 1001)
    const workers = [...this.workers.values()]
    this.workers.clear()
    await Promise.all(workers.map(async ({ worker }) => {
      worker.postMessage({ type: 'shutdown' })
      await worker.terminate()
    }))
    for (const socket of this.server.clients) socket.terminate()
    await new Promise(resolve => this.server.close(resolve))
  }
}

export { SOCKET_PATH }
