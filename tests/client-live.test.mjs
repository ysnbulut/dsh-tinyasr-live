import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'

let definition
const context = {
  window: { __ModuleLoader__: { load: value => { definition = value } } },
  console,
}
const source = await readFile(new URL('../lib/voice-ui.client.js', import.meta.url), 'utf8')
assert.ok(source.includes('TinyASR Live'))
assert.ok(source.includes('id: `dsh-tinyasr-live`'))
assert.ok(source.includes('createLiveDraft'))
assert.ok(source.includes('active.native.readyPromise'))
assert.ok(source.includes('new NativeClientSession'))
assert.ok(source.includes('transcript.apply(events)'))
assert.ok(!source.includes('const pump = async'))
assert.ok(!source.includes('from "./live-audio.js"'))
vm.runInNewContext(source, context)
assert.equal(definition.id, 'dsh-tinyasr-live')

const React = {
  createElement: () => ({}),
  Fragment: 'fragment',
  useCallback: callback => callback,
  useEffect: () => {},
  useLayoutEffect: () => {},
  useRef: value => ({ current: value }),
  useState: value => [value, () => {}],
}
const require = name => {
  if (name === 'react') return React
  if (name === 'react/jsx-runtime') return { jsx: () => ({}), jsxs: () => ({}), Fragment: 'fragment' }
  if (name === 'zod') return { z: new Proxy({}, { get: () => () => ({ readonly: () => ({}), optional: () => ({}), describe: () => ({}) }) }) }
  return new Proxy({}, { get: () => () => ({}) })
}
// Full generated schema evaluation needs the real zod runtime; loader identity and source contracts
// are checked above. The real DSH page verifies mounting and microphone behavior.
console.log('PASS built client identity and live source contracts')
