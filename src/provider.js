/**
 * Host half of the TinyASR Live dictation bundle for DeepSeek Harness.
 *
 * Registers a host-local speech-to-text provider backed by the upstream TinyASR
 * WebAssembly runtime. Language packs from the pinned catalog are downloaded on
 * demand, verified by SHA-256 and cached outside the installed package.
 *
 * Copyright (C) 2026 TinyASR voice-input bundle contributors.
 * Modifications for TinyASR Live copyright (C) 2026 Yasin Bulut.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
import { existsSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { NativeTinyASRHost } from './native-host.js';
import {
  catalogLanguages,
  defaultPackDataDir,
  downloadPack,
  languageBase,
  loadPackCatalog,
  packFilePath,
  packInstalled,
} from './packs.js';

export const name = 'tinyasr-live';
export const inject = ['speechToText', 'webServer', 'connection'];

// src/provider.js sits one directory below the package root; root index.js re-exports it.
const PACKAGE_DIR = dirname(dirname(fileURLToPath(import.meta.url)));
const PROVIDER_ID = 'tinyasr-live-local';
const DEFAULT_PACK_ID = 'tr-az';
const REQUIRED_ASSETS = Object.freeze([
  'models/silero_vad.onnx.gz',
  'models/tinypar.tpar.gz',
  'models/tinylid.bin.gz',
  'runtime/tinyasr-relaxed.wasm',
  'runtime/tinyasr.wasm',
]);
const DEFAULT_IDLE_TIMEOUT_MS = 5 * 60 * 1000;
const DEFAULT_MAX_PENDING = 4;
const DEFAULT_MAX_DURATION_SECONDS = 600;
const DOWNLOAD_STEP_KINDS = ['check', 'model', 'verify', 'load'];

function assertAssets(root) {
  const missing = [];
  for (const relative of REQUIRED_ASSETS) {
    const path = join(root, relative);
    try {
      if (!existsSync(path) || statSync(path).size === 0) missing.push(relative);
    } catch {
      missing.push(relative);
    }
  }
  if (missing.length > 0) {
    throw new Error(`TinyASR: отсутствуют общие файлы моделей или среды: ${missing.join(', ')}`);
  }
}

function cancellationError(signal, fallback) {
  return signal.reason instanceof Error ? signal.reason : new Error(fallback);
}

function steps(statuses) {
  return DOWNLOAD_STEP_KINDS.map(kind => ({ kind, status: statuses[kind] ?? 'pending' }));
}

function readySteps() {
  return steps({ check: 'complete', model: 'complete', verify: 'complete' });
}

function unpreparedSteps() {
  return steps({ check: 'complete' });
}

/**
 * Own one lazily started WebAssembly worker per active language pack, one inference at a time.
 * Cancellation terminates the synchronous WASM worker; idle time releases it.
 */
export class TinyASREngine {
  constructor(options) {
    this.packageDir = options.packageDir;
    this.idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
    this.maxPending = options.maxPending ?? DEFAULT_MAX_PENDING;
    this.maxDurationSeconds = options.maxDurationSeconds ?? DEFAULT_MAX_DURATION_SECONDS;
    if (!Number.isFinite(this.maxDurationSeconds) || this.maxDurationSeconds <= 0) {
      throw new Error('TinyASR: maxDurationSeconds должен быть положительным числом');
    }
    this.logger = options.logger;
    this.lifetime = new AbortController();
    this.worker = undefined;
    this.workerPackId = undefined;
    this.workerPackPath = undefined;
    this.pending = new Map();
    this.pendingCount = 0;
    this.sequence = 0;
    this.tail = Promise.resolve();
    this.idleTimer = undefined;
  }

  /** Admit one complete WAV recording with the language pack it must use. */
  transcribe(input, signal) {
    const combined = AbortSignal.any([signal, this.lifetime.signal]);
    combined.throwIfAborted();
    if (!input.packPath || !input.packId || !Array.isArray(input.languages) || input.languages.length === 0) {
      throw new Error('TinyASR: языковой пакет для распознавания не выбран');
    }
    const language = input.language;
    if (language !== 'auto' && !input.languages.some(code => code.toLowerCase() === String(language).toLowerCase())) {
      throw new Error(`TinyASR: неподдерживаемый язык ${String(language)} для пакета ${input.packId}`);
    }
    const job = {
      audio: Uint8Array.from(input.audio),
      language,
      packPath: input.packPath,
      packId: input.packId,
      languages: [...input.languages],
      candidates: [...new Set(input.languages.map(languageBase))].join(','),
    };
    return this.enqueue(async () => await this.execute(job, combined), combined);
  }

  enqueue(run, signal) {
    signal.throwIfAborted();
    if (this.pendingCount >= this.maxPending) throw new Error('TinyASR: очередь распознавания переполнена');
    this.pendingCount++;
    if (this.idleTimer !== undefined) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
    const job = this.tail.then(async () => {
      signal.throwIfAborted();
      return await run();
    });
    this.tail = job.then(() => undefined, () => undefined).finally(() => {
      this.pendingCount--;
      if (this.pendingCount === 0 && !this.lifetime.signal.aborted && this.idleTimeoutMs > 0) {
        this.idleTimer = setTimeout(() => {
          this.idleTimer = undefined;
          void this.stop().catch(error => this.logger?.warn?.('TinyASR idle cleanup failed', error));
        }, this.idleTimeoutMs);
      }
    });
    return job;
  }

  ensureWorker(job) {
    if (this.worker && this.workerPackId === job.packId && this.workerPackPath === job.packPath) return this.worker;
    this.lifetime.signal.throwIfAborted();
    const worker = new Worker(new URL('./worker.js', import.meta.url), {
      workerData: {
        packageDir: this.packageDir,
        maxDurationSeconds: this.maxDurationSeconds,
        packPath: job.packPath,
        packId: job.packId,
        languages: job.languages,
        candidates: job.candidates,
      },
      name: 'tinyasr-live',
    });
    this.worker = worker;
    this.workerPackId = job.packId;
    this.workerPackPath = job.packPath;
    worker.on('message', message => this.onMessage(worker, message));
    worker.on('error', error => this.onWorkerFailure(worker, error));
    worker.on('exit', code => {
      if (this.worker !== worker) return;
      this.onWorkerFailure(worker, new Error(`TinyASR: рабочий процесс завершился с кодом ${code}`));
    });
    return worker;
  }

  onMessage(worker, message) {
    if (!message || message.type !== 'result' && message.type !== 'error') return;
    const pending = this.pending.get(message.id);
    if (!pending || pending.worker !== worker) return;
    this.pending.delete(message.id);
    if (message.type === 'error') {
      pending.reject(new Error(message.message || 'TinyASR: ошибка распознавания'));
      return;
    }
    pending.resolve({
      text: message.text,
      audioSeconds: message.audioSeconds,
      inferenceSeconds: message.inferenceSeconds,
    });
  }

  onWorkerFailure(worker, error) {
    if (this.worker === worker) {
      this.worker = undefined;
      this.workerPackId = undefined;
      this.workerPackPath = undefined;
    }
    for (const [id, pending] of this.pending) {
      if (pending.worker !== worker) continue;
      this.pending.delete(id);
      pending.reject(error);
    }
  }

  async execute(job, signal) {
    if (this.worker && (this.workerPackId !== job.packId || this.workerPackPath !== job.packPath)) {
      await this.stop();
    }
    signal.throwIfAborted();
    const worker = this.ensureWorker(job);
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const entry = { worker, resolve: undefined, reject: undefined };
      const finishResolve = value => {
        if (this.pending.get(id) === entry) this.pending.delete(id);
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      };
      const finishReject = error => {
        if (this.pending.get(id) === entry) this.pending.delete(id);
        signal.removeEventListener('abort', onAbort);
        reject(error);
      };
      const onAbort = () => {
        const reason = cancellationError(signal, 'TinyASR: распознавание отменено');
        if (this.pending.get(id) === entry) this.pending.delete(id);
        if (this.worker === worker) {
          this.worker = undefined;
          this.workerPackId = undefined;
          this.workerPackPath = undefined;
        }
        signal.removeEventListener('abort', onAbort);
        void worker.terminate().catch(() => undefined).finally(() => reject(reason));
      };
      entry.resolve = finishResolve;
      entry.reject = finishReject;
      this.pending.set(id, entry);
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
      try {
        const audio = job.audio;
        worker.postMessage({ type: 'transcribe', id, audio, language: job.language }, [audio.buffer]);
      } catch (error) {
        finishReject(error);
      }
    });
  }

  async stop() {
    if (this.idleTimer !== undefined) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
    const worker = this.worker;
    if (!worker) return;
    this.worker = undefined;
    this.workerPackId = undefined;
    this.workerPackPath = undefined;
    await worker.terminate();
  }

  async dispose() {
    if (!this.lifetime.signal.aborted) this.lifetime.abort(new Error('TinyASR: провайдер выгружен'));
    await this.tail;
    await this.stop();
  }
}

/**
 * Language-pack preparation state, on-demand downloader and per-request pack selection.
 * It reads the current speech language from DSH so choosing a language in the plugin
 * card selects the pack that must be present before recording.
 */
export class PackRuntime {
  constructor({ ctx, config, catalog, engine }) {
    this.ctx = ctx;
    this.config = config;
    this.catalog = catalog;
    this.engine = engine;
    this.dataDir = defaultPackDataDir(config.dataDir);
    this.packsById = new Map(catalog.packs.map(pack => [pack.id, pack]));
    this.packsByLanguage = new Map();
    const languages = [];
    for (const pack of catalog.packs) {
      for (const code of pack.languages) {
        const key = code.toLowerCase();
        // A few upstream packs overlap (for example the dedicated bn pack vs the grouped Indic pack).
        // Keep the first mapping for automatic selection; an active overlapping pack still wins below.
        if (!this.packsByLanguage.has(key)) {
          this.packsByLanguage.set(key, pack);
          languages.push(code);
        }
      }
    }
    this.defaultPackId = config.defaultPack || DEFAULT_PACK_ID;
    if (!this.packsById.has(this.defaultPackId)) {
      throw new Error(`TinyASR: неизвестный языковой пакет ${this.defaultPackId}`);
    }
    this.activePackId = this.defaultPackId;
    this.languages = Object.freeze(['auto', ...languages]);
    this.downloadSources = [...new Set(config.modelOrigins ?? catalog.origins)];
    for (const origin of this.downloadSources) new URL(origin);
    this.listeners = new Set();
    this.task = undefined;
    this.lastResult = undefined;
  }

  currentLanguage() {
    try {
      const value = this.ctx.speechToText?.config?.language?.get?.();
      return typeof value === 'string' && value !== '' ? value : 'auto';
    } catch {
      return 'auto';
    }
  }

  desiredPack() {
    const language = this.currentLanguage();
    if (language !== 'auto') {
      const active = this.packsById.get(this.activePackId);
      if (active?.languages.some(code => code.toLowerCase() === language.toLowerCase())) {
        if (packInstalled(this.catalog, active, this.dataDir)) return active;
      }
      const mapped = this.packsByLanguage.get(language.toLowerCase());
      if (mapped) {
        if (packInstalled(this.catalog, mapped, this.dataDir)) this.activePackId = mapped.id;
        return mapped;
      }
    }
    return this.packsById.get(this.activePackId) ?? this.packsById.get(this.defaultPackId);
  }

  snapshot() {
    const pack = this.desiredPack();
    if (this.task) return this.task.state;
    if (this.lastResult && this.lastResult.packId === pack.id) return this.lastResult.state;
    const installed = packInstalled(this.catalog, pack, this.dataDir);
    return installed
      ? { phase: 'standby', step: 'load', steps: readySteps() }
      : { phase: 'unprepared', steps: unpreparedSteps() };
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  notify() {
    for (const listener of this.listeners) listener();
  }

  setTaskState(task, state) {
    if (this.task !== task) return;
    task.state = state;
    this.notify();
  }

  prepare(options = {}) {
    const pack = this.desiredPack();
    if (packInstalled(this.catalog, pack, this.dataDir)) {
      this.activePackId = pack.id;
      this.lastResult = undefined;
      this.notify();
      return;
    }
    if (this.task) {
      if (this.task.packId !== pack.id) throw new Error('TinyASR: сначала отмените загрузку другого языкового пакета');
      return;
    }
    const source = options.downloadSource;
    if (source !== undefined && !this.downloadSources.includes(source)) {
      throw new Error('TinyASR: источник загрузки недоступен');
    }
    const abort = new AbortController();
    const task = {
      packId: pack.id,
      abort,
      state: { phase: 'checking', step: 'check', startedAt: Date.now(), steps: unpreparedSteps() },
      settled: undefined,
    };
    this.task = task;
    this.lastResult = undefined;
    this.notify();
    task.settled = this.runDownload(task, pack, source);
  }

  async runDownload(task, pack, source) {
    let lastProgressAt = 0;
    try {
      await downloadPack(this.catalog, pack, {
        dataDir: this.dataDir,
        signal: task.abort.signal,
        origin: source,
        onProgress: (completedBytes, totalBytes) => {
          const now = Date.now();
          if (now - lastProgressAt < 80 && completedBytes < totalBytes) return;
          lastProgressAt = now;
          this.setTaskState(task, {
            phase: 'downloading',
            resource: pack.file,
            completedBytes,
            totalBytes,
            step: 'model',
            steps: steps({ check: 'complete', model: 'running' }),
          });
        },
      });
      task.abort.signal.throwIfAborted();
      this.activePackId = pack.id;
      this.lastResult = { packId: pack.id, state: { phase: 'standby', step: 'load', steps: readySteps() } };
      this.task = undefined;
      this.notify();
    } catch (error) {
      if (task.abort.signal.aborted) {
        this.lastResult = { packId: pack.id, state: { phase: 'cancelled', steps: unpreparedSteps() } };
      } else {
        this.lastResult = {
          packId: pack.id,
          state: { phase: 'failed', message: error instanceof Error ? error.message : String(error), steps: unpreparedSteps() },
        };
      }
      this.task = undefined;
      this.notify();
    }
  }

  async cancel() {
    const task = this.task;
    if (!task) return;
    task.abort.abort(new Error('TinyASR: загрузка языкового пакета отменена'));
    await task.settled;
  }

  autoDownload() {
    if (this.config.autoDownload === false) return;
    const pack = this.desiredPack();
    if (!packInstalled(this.catalog, pack, this.dataDir)) this.prepare();
  }

  async transcribe(input, signal) {
    const pack = input.language === 'auto'
      ? this.desiredPack()
      : this.packsByLanguage.get(String(input.language).toLowerCase());
    if (!pack) throw new Error(`TinyASR: язык ${String(input.language)} не поддерживается`);
    if (input.language !== 'auto' && !pack.languages.some(code => code.toLowerCase() === String(input.language).toLowerCase())) {
      throw new Error(`TinyASR: язык ${String(input.language)} не входит в пакет ${pack.id}`);
    }
    if (!packInstalled(this.catalog, pack, this.dataDir)) {
      throw new Error(`TinyASR: языковой пакет «${pack.name}» не установлен. Выберите язык в карточке плагина и нажмите «Скачать и подготовить».`);
    }
    const language = input.language === 'auto'
      ? 'auto'
      : pack.languages.find(code => code.toLowerCase() === String(input.language).toLowerCase());
    this.activePackId = pack.id;
    return await this.engine.transcribe({
      audio: input.audio,
      language,
      packPath: packFilePath(this.catalog, pack, this.dataDir),
      packId: pack.id,
      languages: pack.languages,
    }, signal);
  }

  async dispose() {
    if (this.task) await this.cancel();
    this.listeners.clear();
  }
}

/**
 * Register the TinyASR provider with DSH's speech-to-text service.
 * @param ctx Host plugin context with the injected speechToText service.
 * @param config Provider, duration and language-pack configuration.
 */
export function apply(ctx, config = {}) {
  assertAssets(PACKAGE_DIR);
  const catalog = loadPackCatalog(PACKAGE_DIR);
  const providerId = config.providerId || PROVIDER_ID;
  if (config.maxDurationSeconds !== undefined
    && (!Number.isFinite(config.maxDurationSeconds) || config.maxDurationSeconds <= 0)) {
    throw new Error('TinyASR: maxDurationSeconds должен быть положительным числом');
  }
  const engine = new TinyASREngine({
    packageDir: PACKAGE_DIR,
    idleTimeoutMs: config.idleTimeoutMs,
    maxPending: config.maxPending,
    maxDurationSeconds: config.maxDurationSeconds,
    logger: ctx.logger,
  });
  const runtime = new PackRuntime({ ctx, config, catalog, engine });
  const nativeHost = new NativeTinyASRHost({
    logger: ctx.logger,
    selectSession: requested => {
      const selected = requested || runtime.currentLanguage();
      const language = selected === 'auto' ? undefined : selected;
      const pack = language === undefined
        ? runtime.desiredPack()
        : runtime.packsByLanguage.get(String(language).toLowerCase());
      if (!pack) throw new Error(`TinyASR: language ${String(language)} is not supported`);
      const defaultLanguage = language === undefined
        ? pack.languages[0]
        : pack.languages.find(code => code.toLowerCase() === String(language).toLowerCase());
      if (!defaultLanguage) throw new Error(`TinyASR: language ${String(language)} is not in pack ${pack.id}`);
      if (!packInstalled(catalog, pack, runtime.dataDir)) {
        throw new Error(`TinyASR: language pack ${pack.id} is not installed`);
      }
      return {
        packageDir: PACKAGE_DIR,
        packPath: packFilePath(catalog, pack, runtime.dataDir),
        packId: pack.id,
        languages: pack.languages,
        defaultLanguage,
      };
    },
  });
  nativeHost.register(ctx);
  const preparation = {
    snapshot: () => runtime.snapshot(),
    subscribe: listener => runtime.subscribe(listener),
    prepare: options => runtime.prepare(options),
    cancel: () => runtime.cancel(),
  };
  ctx.effect(() => {
    const unregister = ctx.speechToText.register({
      info: {
        id: providerId,
        name: 'TinyASR Live (local)',
        location: 'host-local',
        languages: runtime.languages,
        downloadSources: runtime.downloadSources,
        setupEstimate: {
          recommendedDiskBytes: 55_000_000,
          expectedMemoryBytes: 60_000_000,
          minimumMinutes: 1,
          maximumMinutes: 10,
        },
      },
      preparation,
      transcribe: async (input, signal) => await runtime.transcribe(input, signal),
    });
    runtime.autoDownload();
    return async () => {
      const removing = unregister();
      await runtime.dispose();
      await engine.dispose();
      await removing;
    };
  });
}
