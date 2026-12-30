/**
 * TinyASR recognition worker for DeepSeek Harness.
 *
 * Runs the upstream single-threaded WebAssembly build of TinyASR (SIMD; relaxed SIMD when
 * available) inside Node's worker_threads. Audio never leaves this machine.
 *
 * Source: https://github.com/dkaraush/tinyasr (GPL-3.0-or-later)
 * Model:  https://huggingface.co/TelegramMessenger/TinyASR (GPL-3.0-or-later)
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
  : ['ru', 'en'];
const languageBase = code => String(code).replaceAll('_', '-').split('-')[0];
const CANDIDATE_BASES = [...new Set(LANGUAGES.map(languageBase))];
const CANDIDATES = CANDIDATE_BASES.join(',');
const BEAM = 4;
const SAMPLE_RATE = 16000;
const MAX_DURATION_SECONDS = Number.isFinite(workerData.maxDurationSeconds) && workerData.maxDurationSeconds > 0
  ? workerData.maxDurationSeconds
  : 600;
const SAMPLE_LIMIT = Math.floor(MAX_DURATION_SECONDS * SAMPLE_RATE);
// The file API needs a little acoustic context; very short one-word commands otherwise yield an empty pass.
const MIN_TRANSCRIBE_SECONDS = 1.8;

let x;
let memory;
let vadBytes;
let asrModel = 0;
let lidModel = 0;
let loaded = false;
let decoder = new TextDecoder();

/** Map a base language returned by tinylid to the exact code accepted by this pack. */
function resolvePackLanguage(value) {
  if (!value) return null;
  const lower = String(value).toLowerCase();
  const exact = LANGUAGES.find(code => code.toLowerCase() === lower);
  if (exact) return exact;
  return LANGUAGES.find(code => languageBase(code).toLowerCase() === lower) ?? null;
}

function readGzip(path) {
  return new Uint8Array(gunzipSync(readFileSync(path)));
}

function readWasm() {
  const relaxed = readFileSync(join(RUNTIME, 'tinyasr-relaxed.wasm'));
  if (WebAssembly.validate(relaxed)) return relaxed;
  return readFileSync(join(RUNTIME, 'tinyasr.wasm'));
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
  if (!pointer) throw new Error('TinyASR: не удалось выделить память');
  new Uint8Array(memory.buffer, pointer, bytes.length).set(bytes);
  return [pointer, bytes.length];
}

function freeTiny([pointer, length]) {
  x.tinyasr_dealloc(pointer, length);
}

function putTinyString(value) {
  return putTiny(new TextEncoder().encode(`${value}\0`));
}

function newErrorBuffer() {
  const pointer = x.tinyasr_alloc(512);
  if (!pointer) throw new Error('TinyASR: не удалось выделить память для диагностики');
  new Uint8Array(memory.buffer, pointer, 1)[0] = 0;
  return pointer;
}

function takeError(pointer, length) {
  const message = readString(pointer);
  x.tinyasr_dealloc(pointer, length);
  return message;
}

function loadEngine() {
  if (loaded) return;
  const started = performance.now();
  x = new WebAssembly.Instance(new WebAssembly.Module(readWasm()), {
    env: { now: () => performance.now() / 1000 },
  }).exports;
  memory = x.memory;

  vadBytes = readGzip(join(MODELS, 'silero_vad.onnx.gz'));
  if (!PACK_PATH) throw new Error(`TinyASR: путь к языковому пакету ${PACK_ID} не задан`);
  const asrBytes = readGzip(PACK_PATH);
  const paraBytes = readGzip(join(MODELS, 'tinypar.tpar.gz'));
  const lidBytes = readGzip(join(MODELS, 'tinylid.bin.gz'));

  const vad = putTiny(vadBytes);
  const asr = putTiny(asrBytes);
  const err = newErrorBuffer();
  asrModel = x.tinyasr_load(asr[0], asr[1], vad[0], vad[1], err, 512);
  const loadError = takeError(err, 512);
  freeTiny(asr);
  freeTiny(vad);
  if (!asrModel) throw new Error(loadError || `TinyASR: не удалось загрузить языковой пакет ${PACK_ID}`);

  const para = putTiny(paraBytes);
  const perr = newErrorBuffer();
  const paraOk = x.tinyasr_set_para(asrModel, para[0], para[1], perr, 512);
  const paraError = takeError(perr, 512);
  freeTiny(para);
  if (!paraOk) throw new Error(paraError || 'TinyASR: не удалось загрузить модель пунктуации tinypar');

  const lidPtr = x.tinylid_alloc(lidBytes.length);
  if (!lidPtr) throw new Error('TinyASR: не удалось выделить память для tinylid');
  new Uint8Array(memory.buffer, lidPtr, lidBytes.length).set(lidBytes);
  lidModel = x.tinylid_load(lidPtr, lidBytes.length);
  x.tinylid_dealloc(lidPtr, lidBytes.length);
  if (!lidModel) throw new Error('TinyASR: не удалось загрузить модель определения языка tinylid');

  const lidVadPtr = x.tinylid_alloc(vadBytes.length);
  if (!lidVadPtr) throw new Error('TinyASR: не удалось выделить память для VAD');
  new Uint8Array(memory.buffer, lidVadPtr, vadBytes.length).set(vadBytes);
  const vadStatus = x.tinylid_set_vad(lidModel, lidVadPtr, vadBytes.length);
  x.tinylid_dealloc(lidVadPtr, vadBytes.length);
  if (vadStatus !== 0) throw new Error('TinyASR: tinylid отклонил модель Silero VAD');

  vadBytes = undefined;
  loaded = true;
  console.log(`tinyasr worker loaded in ${Math.round(performance.now() - started)} ms (TinyASR ${x.tinyasr_version()})`);
}

/** Decode the canonical 16 kHz mono PCM16 WAV sent by DSH into float samples. */
function decodeWave(audio) {
  const bytes = audio instanceof Uint8Array ? audio : new Uint8Array(audio);
  if (bytes.byteLength < 46) throw new Error('Аудиозапись слишком короткая');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ascii = (start, end) => {
    let value = '';
    for (let i = start; i < end; i++) value += String.fromCharCode(bytes[i]);
    return value;
  };
  if (
    ascii(0, 4) !== 'RIFF'
    || ascii(8, 12) !== 'WAVE'
    || ascii(12, 16) !== 'fmt '
    || view.getUint32(16, true) !== 16
    || view.getUint16(20, true) !== 1
    || view.getUint16(22, true) !== 1
    || view.getUint32(24, true) !== SAMPLE_RATE
    || view.getUint32(28, true) !== SAMPLE_RATE * 2
    || view.getUint16(32, true) !== 2
    || view.getUint16(34, true) !== 16
    || ascii(36, 40) !== 'data'
    || view.getUint32(4, true) !== bytes.byteLength - 8
    || view.getUint32(40, true) !== bytes.byteLength - 44
    || (bytes.byteLength - 44) % 2 !== 0
  ) {
    throw new Error('Ожидается WAV: 16 кГц, моно, PCM16');
  }
  const count = (bytes.byteLength - 44) / 2;
  if (count > SAMPLE_LIMIT) throw new Error(`Аудиозапись длиннее ${MAX_DURATION_SECONDS} секунд`);
  const samples = new Float32Array(count);
  for (let i = 0; i < count; i++) samples[i] = view.getInt16(44 + i * 2, true) / 32768;
  return samples;
}

function padShortClip(samples) {
  if (samples.length >= MIN_TRANSCRIBE_SECONDS * SAMPLE_RATE) return samples;
  const lead = Math.round(0.35 * SAMPLE_RATE);
  const tail = Math.round(0.65 * SAMPLE_RATE);
  const padded = new Float32Array(samples.length + lead + tail);
  padded.set(samples, lead);
  return padded;
}

function withPcm(samples, operation) {
  const pointer = x.tinyasr_alloc(samples.length * 4);
  if (!pointer) throw new Error('TinyASR: не удалось выделить память для аудио');
  new Float32Array(memory.buffer, pointer, samples.length).set(samples);
  try {
    return operation(pointer);
  } finally {
    x.tinyasr_dealloc(pointer, samples.length * 4);
  }
}

function detectLanguage(samples) {
  const audioPtr = x.tinylid_alloc(samples.length * 4);
  const outPtr = x.tinylid_alloc(32);
  const probPtr = x.tinylid_alloc(4);
  const candidates = putTinyString(CANDIDATES);
  try {
    if (!audioPtr || !outPtr || !probPtr) throw new Error('TinyASR: не удалось выделить память для определения языка');
    new Float32Array(memory.buffer, audioPtr, samples.length).set(samples);
    new Uint8Array(memory.buffer, outPtr, 1)[0] = 0;
    const status = x.tinylid_detect(lidModel, audioPtr, samples.length, candidates[0], outPtr, 32, probPtr);
    if (status === 1) {
      const language = readString(outPtr);
      const probability = new Float32Array(memory.buffer, probPtr, 1)[0];
      const resolved = resolvePackLanguage(language);
      if (resolved) return { language: resolved, probability };
    }
  } finally {
    if (audioPtr) x.tinylid_dealloc(audioPtr, samples.length * 4);
    if (outPtr) x.tinylid_dealloc(outPtr, 32);
    if (probPtr) x.tinylid_dealloc(probPtr, 4);
    freeTiny(candidates);
  }
  // Very short clips can fall below the VAD-based detector's speech threshold.
  // Very short clips can fall below the VAD-based detector's speech threshold.
  // Fall back to tinylid_predict on the raw clip and compare this pack's languages.
  return predictLanguage(samples);
}

function predictLanguage(samples) {
  const count = x.tinylid_num_languages(lidModel);
  const audioPtr = x.tinylid_alloc(samples.length * 4);
  const probsPtr = x.tinylid_alloc(count * 4);
  try {
    if (!audioPtr || !probsPtr) return null;
    new Float32Array(memory.buffer, audioPtr, samples.length).set(samples);
    const status = x.tinylid_predict(lidModel, audioPtr, samples.length, SAMPLE_RATE, 0, probsPtr);
    if (status !== 0) return null;
    const probabilities = new Float32Array(memory.buffer, probsPtr, count);
    const allowed = new Set(CANDIDATE_BASES.map(code => code.toLowerCase()));
    const best = new Map();
    for (let i = 0; i < count; i++) {
      const language = readString(x.tinylid_language(lidModel, i));
      const base = languageBase(language).toLowerCase();
      if (allowed.has(base)) best.set(base, Math.max(best.get(base) ?? 0, probabilities[i]));
    }
    const total = [...best.values()].reduce((sum, value) => sum + value, 0);
    if (total <= 0) return null;
    let topBase = '';
    let top = -1;
    for (const [base, value] of best) {
      if (value > top) { top = value; topBase = base; }
    }
    const language = LANGUAGES.find(code => languageBase(code).toLowerCase() === topBase) ?? null;
    return language ? { language, probability: top / total } : null;
  } finally {
    if (audioPtr) x.tinylid_dealloc(audioPtr, samples.length * 4);
    if (probsPtr) x.tinylid_dealloc(probsPtr, count * 4);
  }
}

function joinWords(words) {
  let text = '';
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    if (word.text === '\n' || word.text === '\n\n') {
      text += word.text;
      continue;
    }
    if (i > 0 && !word.join) text += ' ';
    text += word.text;
  }
  return text.replace(/^\s+|\s+$/g, '');
}

function transcribeWithLanguage(samples, language) {
  const lang = putTinyString(language);
  const err = newErrorBuffer();
  let file = 0;
  try {
    file = x.tinyasr_file_new(asrModel, lang[0], BEAM, err, 512);
    if (!file) throw new Error(readString(err) || `TinyASR: язык ${language} не поддерживается`);
    const words = [];
    const drain = () => {
      for (let result; (result = x.tinyasr_file_next(file));) {
        const pieces = JSON.parse(readString(result));
        if (Array.isArray(pieces)) words.push(...pieces);
      }
    };
    for (let offset = 0; offset < samples.length; offset += 80000) {
      const chunk = samples.subarray(offset, Math.min(offset + 80000, samples.length));
      withPcm(chunk, pointer => x.tinyasr_file_push(file, pointer, chunk.length));
      drain();
    }
    x.tinyasr_file_finish(file);
    drain();
    const actualLanguage = readString(x.tinyasr_file_lang(file));
    return { text: joinWords(words), language: actualLanguage || language };
  } finally {
    if (file) x.tinyasr_file_free(file);
    x.tinyasr_dealloc(err, 512);
    freeTiny(lang);
  }
}

function handleTranscribe(message) {
  const started = performance.now();
  loadEngine();
  const original = decodeWave(message.audio);
  const audioSeconds = original.length / SAMPLE_RATE;
  if (original.length === 0) {
    return { text: '', language: message.language === 'auto' ? LANGUAGES[0] : message.language, audioSeconds, inferenceSeconds: 0 };
  }
  const samples = padShortClip(original);
  let language = message.language === 'auto' ? null : resolvePackLanguage(message.language);
  if (message.language !== 'auto' && !language) {
    throw new Error(`TinyASR: язык ${message.language} не входит в выбранный пакет ${PACK_ID}`);
  }
  let detection = null;
  if (!language) {
    detection = detectLanguage(samples);
    if (!detection) return { text: '', language: LANGUAGES[0], audioSeconds, inferenceSeconds: (performance.now() - started) / 1000 };
    language = detection.language;
  }
  const result = transcribeWithLanguage(samples, language);
  return {
    ...result,
    ...(detection ? { detectedLanguageProbability: detection.probability } : {}),
    audioSeconds,
    inferenceSeconds: (performance.now() - started) / 1000,
  };
}

parentPort.on('message', message => {
  if (!message || typeof message !== 'object') return;
  if (message.type === 'shutdown') {
    process.exit(0);
  }
  if (message.type !== 'transcribe') return;
  try {
    const result = handleTranscribe(message);
    parentPort.postMessage({ type: 'result', id: message.id, ...result });
  } catch (error) {
    parentPort.postMessage({
      type: 'error',
      id: message.id,
      message: error instanceof Error ? error.message : String(error),
    });
  }
});

parentPort.postMessage({ type: 'boot' });
