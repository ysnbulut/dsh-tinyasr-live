/**
 * Native TinyASR v10 streaming worker. One model load, one session per ID.
 * Audio is 16 kHz mono: Float32Array samples or raw little-endian PCM16 bytes.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { gunzipSync } from 'node:zlib';

const root = workerData.packageDir;
const MODELS = join(root, 'models');
const RUNTIME = join(root, 'runtime');
const PACK_PATH = workerData.packPath;
const PACK_ID = workerData.packId || 'language pack';
const LANGUAGES = Array.isArray(workerData.languages) && workerData.languages.length > 0
  ? workerData.languages
  : ['tr', 'az'];
const configuredDefault = workerData.defaultLanguage || (PACK_ID === 'tr-az' ? 'tr' : LANGUAGES[0]);
const DEFAULT_LANGUAGE = LANGUAGES.find(code => code.toLowerCase() === String(configuredDefault).toLowerCase())
  ?? LANGUAGES[0];

let x;
let memory;
let asrModel = 0;
let loaded = false;
let disposed = false;
const decoder = new TextDecoder();
const encoder = new TextEncoder();
const sessions = new Map();

function readGzip(path) {
  return new Uint8Array(gunzipSync(readFileSync(path)));
}

function readWasm() {
  const relaxed = readFileSync(join(RUNTIME, 'tinyasr-relaxed.wasm'));
  return WebAssembly.validate(relaxed) ? relaxed : readFileSync(join(RUNTIME, 'tinyasr.wasm'));
}

function readString(pointer) {
  if (!pointer) return '';
  const bytes = new Uint8Array(memory.buffer);
  let end = pointer;
  while (end < bytes.length && bytes[end] !== 0) end++;
  return decoder.decode(bytes.subarray(pointer, end));
}

function putTiny(bytes) {
  const pointer = x.tinyasr_alloc(bytes.length);
  if (!pointer) throw new Error('TinyASR: allocation failed');
  new Uint8Array(memory.buffer, pointer, bytes.length).set(bytes);
  return [pointer, bytes.length];
}

function freeTiny([pointer, length]) {
  x.tinyasr_dealloc(pointer, length);
}

function putTinyString(value) {
  return putTiny(encoder.encode(`${value}\0`));
}

function newErrorBuffer() {
  const pointer = x.tinyasr_alloc(512);
  if (!pointer) throw new Error('TinyASR: error-buffer allocation failed');
  new Uint8Array(memory.buffer, pointer, 1)[0] = 0;
  return pointer;
}

function loadEngine() {
  if (loaded) return;
  if (!PACK_PATH) throw new Error(`TinyASR: no path configured for pack ${PACK_ID}`);
  x = new WebAssembly.Instance(new WebAssembly.Module(readWasm()), {
    env: { now: () => performance.now() / 1000 },
  }).exports;
  memory = x.memory;
  if (x.tinyasr_version() !== 10) throw new Error(`TinyASR: API v10 required, got ${x.tinyasr_version()}`);

  try {
    const vad = putTiny(readGzip(join(MODELS, 'silero_vad.onnx.gz')));
    const asr = putTiny(readGzip(PACK_PATH));
    const err = newErrorBuffer();
    try {
      asrModel = x.tinyasr_load(asr[0], asr[1], vad[0], vad[1], err, 512);
      const message = readString(err);
      if (!asrModel) throw new Error(message || `TinyASR: could not load pack ${PACK_ID}`);
    } finally {
      x.tinyasr_dealloc(err, 512);
      freeTiny(asr);
      freeTiny(vad);
    }

    const para = putTiny(readGzip(join(MODELS, 'tinypar.tpar.gz')));
    const paraErr = newErrorBuffer();
    try {
      const ok = x.tinyasr_set_para(asrModel, para[0], para[1], paraErr, 512);
      const message = readString(paraErr);
      if (!ok) throw new Error(message || 'TinyASR: could not load tinypar');
    } finally {
      x.tinyasr_dealloc(paraErr, 512);
      freeTiny(para);
    }
    loaded = true;
  } catch (error) {
    if (asrModel) x.tinyasr_free(asrModel);
    asrModel = 0;
    throw error;
  }
}

function withPcm(samples, operation) {
  if (samples.length === 0) return operation(0);
  const bytes = samples.length * 4;
  const pointer = x.tinyasr_alloc(bytes);
  if (!pointer) throw new Error('TinyASR: audio allocation failed');
  new Float32Array(memory.buffer, pointer, samples.length).set(samples);
  try {
    return operation(pointer);
  } finally {
    x.tinyasr_dealloc(pointer, bytes);
  }
}

function pcm16Samples(value) {
  const bytes = value instanceof ArrayBuffer
    ? new Uint8Array(value)
    : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (bytes.byteLength % 2 !== 0) throw new Error('TinyASR: PCM16 audio has an odd byte length');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const samples = new Float32Array(bytes.byteLength / 2);
  for (let index = 0; index < samples.length; index++) {
    samples[index] = view.getInt16(index * 2, true) / 32768;
  }
  return samples;
}

function audioSamples(value) {
  if (value instanceof Float32Array) return value;
  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return pcm16Samples(value);
  throw new Error('TinyASR: audio samples must be Float32Array or PCM16 bytes');
}

function resolveLanguage(requested) {
  if (requested === 'auto' || requested === undefined || requested === null || requested === '') {
    return DEFAULT_LANGUAGE;
  }
  const language = LANGUAGES.find(code => code.toLowerCase() === String(requested).toLowerCase());
  if (!language) throw new Error(`TinyASR: language ${String(requested)} is not in pack ${PACK_ID}`);
  return language;
}

function postEvents(id, pointer) {
  const events = JSON.parse(readString(pointer) || '[]');
  if (!Array.isArray(events)) throw new Error('TinyASR: session returned a non-array event response');
  parentPort.postMessage({ type: 'events', id, events });
}

function startSession(message) {
  loadEngine();
  if (sessions.has(message.id)) throw new Error(`TinyASR: session ${String(message.id)} is already active`);
  const language = resolveLanguage(message.language);
  const lang = putTinyString(language);
  const err = newErrorBuffer();
  try {
    const session = x.tinyasr_session_new(asrModel, lang[0], x.tinyasr_clock(), 1, 0, err, 512);
    if (!session) throw new Error(readString(err) || `TinyASR: could not start language ${language}`);
    sessions.set(message.id, session);
  } finally {
    x.tinyasr_dealloc(err, 512);
    freeTiny(lang);
  }
  parentPort.postMessage({ type: 'ready', id: message.id });
}

function getSession(id) {
  const session = sessions.get(id);
  if (!session) throw new Error(`TinyASR: session ${String(id)} is not active`);
  return session;
}

function finishSession(id) {
  const session = getSession(id);
  sessions.delete(id);
  try {
    postEvents(id, x.tinyasr_session_finish(session));
    parentPort.postMessage({ type: 'finished', id });
  } finally {
    x.tinyasr_session_free(session);
  }
}

function cancelSession(id) {
  const session = sessions.get(id);
  if (session) {
    sessions.delete(id);
    x.tinyasr_session_free(session);
  }
  parentPort.postMessage({ type: 'cancelled', id });
}

function dispose() {
  if (disposed) return;
  disposed = true;
  if (x) {
    for (const session of sessions.values()) x.tinyasr_session_free(session);
    if (asrModel) x.tinyasr_free(asrModel);
  }
  sessions.clear();
  asrModel = 0;
  loaded = false;
}

parentPort.on('message', message => {
  if (!message || typeof message !== 'object' || disposed) return;
  if (message.type === 'shutdown' || message.type === 'dispose') {
    dispose();
    process.exit(0);
  }
  try {
    if (message.type === 'start') startSession(message);
    else if (message.type === 'audio') {
      const session = getSession(message.id);
      const samples = audioSamples(message.samples);
      postEvents(message.id, withPcm(samples, pointer => x.tinyasr_session_push(session, pointer, samples.length)));
    } else if (message.type === 'finish') finishSession(message.id);
    else if (message.type === 'cancel') cancelSession(message.id);
  } catch (error) {
    parentPort.postMessage({
      type: 'error',
      id: message.id,
      message: error instanceof Error ? error.message : String(error),
    });
  }
});

parentPort.postMessage({ type: 'boot' });
