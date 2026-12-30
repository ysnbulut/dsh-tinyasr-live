import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import WebSocket from 'ws'
import { NativeClientSession } from '../src/native-client.js'
import { NativeTinyASRHost } from '../src/native-host.js'
import { loadPackCatalog, packFilePath } from '../src/packs.js'

const packageDir = dirname(dirname(fileURLToPath(import.meta.url)))
const catalog = loadPackCatalog(packageDir)
const pack = catalog.packs.find(item => item.id === 'tr-az')
const packPath = packFilePath(catalog, pack, join(process.env.TINYASR_PACK_CACHE_DIR || join(homedir(), '.dsh', 'cache', 'tinyasr-voice', 'packs')))
if (!existsSync(packPath)) {
  console.log('SKIP native host: download the tr-az pack before running this integration test')
  process.exit(0)
}
const host = new NativeTinyASRHost({
  selectSession: () => ({ packageDir, packPath, packId: pack.id, languages: pack.languages, defaultLanguage: 'tr' }),
})
let upgrade
const ctx = {
  webServer: { registerUpgrade: route => { upgrade = route.handler; return () => {} } },
  effect: callback => { callback() },
}
host.register(ctx)
const http = createServer()
http.on('upgrade', (req, socket, head) => upgrade(req, socket, head, {
  signal: new AbortController().signal,
}))
await new Promise(resolve => http.listen(0, '127.0.0.1', resolve))
const connection = { openWebSocket: () => new WebSocket(`ws://127.0.0.1:${http.address().port}/api/tinyasr-live`) }
const events = []
const finished = Promise.withResolvers()
const failed = Promise.withResolvers()
const client = new NativeClientSession(connection, {
  language: 'tr',
  onEvents: batch => events.push(...batch),
  onFinished: () => finished.resolve(),
  onError: error => failed.reject(error),
})
const timeout = setTimeout(() => failed.reject(new Error('Native host integration timed out')), 120000)
try {
  await client.readyPromise
  assert.equal(client.ready, true, 'ready must follow native session creation')
  client.send(new Float32Array(1600))
  assert.equal(client.finish(), true)
  await Promise.race([finished.promise, failed.promise])
  assert.ok(events.every(event => typeof event.type === 'string'))
  console.log(`PASS native host: real tr-az WASM session, PCM16 push, ${events.length} events, finish`)
} finally {
  clearTimeout(timeout)
  client.close()
  await host.dispose()
  await new Promise(resolve => http.close(resolve))
}
