import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import WebSocket, { WebSocketServer } from 'ws'
import { NativeClientSession } from '../src/native-client.js'
import { NativeTranscript } from '../src/native-session.js'

const http = createServer()
const wss = new WebSocketServer({ noServer: true })
const sessions = new Map()
wss.on('connection', socket => {
  const id = 'test-session'
  sessions.set(id, socket)
  socket.on('message', (data, isBinary) => {
    if (isBinary) {
      socket.send(JSON.stringify({ type: 'events', id, events: [{ type: 'partial', open: [{ text: 'merhaba', join: false }], tail: [] }] }))
      return
    }
    const message = JSON.parse(data.toString())
    if (message.type === 'start') socket.send(JSON.stringify({ type: 'ready', id }))
    if (message.type === 'finish') {
      socket.send(JSON.stringify({ type: 'events', id, events: [{ type: 'replace', words: [{ text: 'Merhaba.', join: false }] }] }))
      socket.send(JSON.stringify({ type: 'finished', id }))
    }
  })
})
http.on('upgrade', (req, socket, head) => wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req)))
await new Promise(resolve => http.listen(0, '127.0.0.1', resolve))
const { port } = http.address()
const connection = { openWebSocket: () => new WebSocket(`ws://127.0.0.1:${port}/api/tinyasr-live`) }
const transcript = new NativeTranscript('tr')
let finished
const done = Promise.withResolvers()
const client = new NativeClientSession(connection, {
  language: 'tr',
  onEvents: events => transcript.apply(events),
  onFinished: () => { finished = transcript.text(); done.resolve() },
  onError: error => done.reject(error),
  onClose: () => {},
})
await client.readyPromise
client.send(Float32Array.from([0, 0.25, -0.25]))
await new Promise(resolve => setTimeout(resolve, 30))
assert.equal(transcript.text(), 'merhaba')
client.finish()
await done.promise
assert.equal(finished, 'Merhaba.')
client.close()
await new Promise(resolve => wss.close(resolve))
await new Promise(resolve => http.close(resolve))
console.log('PASS native socket: ready, binary PCM, partial events, finish/replace, cleanup')
