/** Pinned TinyASR language-pack catalog and on-demand downloader for the DSH Host. */
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { mkdir, open, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const LANGUAGE_BASE = value => value.replaceAll('_', '-').split('-')[0];

/**
 * Read and validate the pinned language-pack catalog shipped with the plugin.
 * @param packageDir package root containing packs.json.
 */
export function loadPackCatalog(packageDir) {
  const catalog = JSON.parse(readFileSync(join(packageDir, 'packs.json'), 'utf8'));
  if (catalog?.schema !== 1 || !Array.isArray(catalog.packs) || catalog.packs.length === 0) {
    throw new Error('TinyASR: packs.json is missing or malformed');
  }
  const ids = new Set();
  for (const pack of catalog.packs) {
    if (typeof pack.id !== 'string' || !/^[a-z0-9-]+$/.test(pack.id) || ids.has(pack.id)
      || typeof pack.file !== 'string' || !pack.file.endsWith('.tzf.gz')
      || typeof pack.name !== 'string' || !Array.isArray(pack.languages) || pack.languages.length === 0
      || !Number.isSafeInteger(pack.size) || pack.size <= 0
      || typeof pack.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(pack.sha256)) {
      throw new Error(`TinyASR: invalid pack entry ${String(pack?.id)}`);
    }
    ids.add(pack.id);
  }
  if (!catalog.source?.revision || !Array.isArray(catalog.origins) || catalog.origins.length === 0) {
    throw new Error('TinyASR: packs.json source metadata is incomplete');
  }
  return catalog;
}

/** Persistent cache directory shared by all installed TinyASR editions. */
export function defaultPackDataDir(configured) {
  const chosen = typeof configured === 'string' && configured.trim() !== ''
    ? configured
    : process.env.TINYASR_PACK_CACHE_DIR;
  if (typeof chosen === 'string' && chosen.trim() !== '') return resolve(chosen);
  const home = process.env.DSH_HOME || join(homedir(), '.dsh');
  return join(home, 'cache', 'tinyasr-voice', 'packs');
}

/** Pack download URL for one configured origin. */
export function packUrl(catalog, pack, origin = catalog.origins[0]) {
  const base = origin.replace(/\/+$/, '');
  return `${base}/TelegramMessenger/TinyASR/resolve/${catalog.source.revision}/${catalog.source.path ?? 'models'}/${pack.file}`;
}

/** Absolute cached path for a pack's gzip file and its verified-checksum marker. */
export function packFilePath(catalog, pack, dataDir) {
  return join(dataDir, pack.file);
}

export function packMarkerPath(catalog, pack, dataDir) {
  return `${packFilePath(catalog, pack, dataDir)}.sha256`;
}

/**
 * Synchronous cache check used by the readiness snapshot: exact size plus the
 * marker written only after a full SHA-256 verification.
 */
export function packInstalled(catalog, pack, dataDir) {
  try {
    const file = packFilePath(catalog, pack, dataDir);
    const marker = readFileSync(packMarkerPath(catalog, pack, dataDir), 'utf8').trim();
    return statSync(file).size === pack.size && marker === pack.sha256;
  } catch {
    return false;
  }
}

/**
 * Download, verify and atomically install one language pack.
 * Tries origins in order when no explicit origin is supplied.
 * @returns absolute path to the verified cached .tzf.gz file.
 */
export async function downloadPack(catalog, pack, options) {
  const { dataDir, signal, onProgress, origin } = options;
  const origins = origin ? [origin] : [...catalog.origins];
  if (origin && !origins.includes(origin)) throw new Error(`TinyASR: unsupported download source ${origin}`);
  await mkdir(dataDir, { recursive: true });
  const finalPath = packFilePath(catalog, pack, dataDir);
  if (packInstalled(catalog, pack, dataDir)) return finalPath;

  let lastError;
  for (const source of origins) {
    signal?.throwIfAborted();
    const tempPath = `${finalPath}.download-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    let handle;
    try {
      const response = await fetch(packUrl(catalog, pack, source), {
        redirect: 'follow',
        signal,
        headers: { 'user-agent': 'dsh-tinyasr-live/1.0' },
      });
      if (!response.ok || !response.body) {
        throw new Error(`HTTP ${response.status} ${response.statusText} from ${source}`);
      }
      const total = Number(response.headers.get('content-length')) || pack.size;
      const digest = createHash('sha256');
      let completed = 0;
      handle = await open(tempPath, 'w');
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        signal?.throwIfAborted();
        const chunk = Buffer.from(value);
        await handle.write(chunk);
        digest.update(chunk);
        completed += chunk.byteLength;
        onProgress?.(completed, total);
      }
      await handle.close();
      handle = undefined;
      if (completed !== pack.size) {
        throw new Error(`size mismatch: got ${completed} bytes, expected ${pack.size}`);
      }
      const actual = digest.digest('hex');
      if (actual !== pack.sha256) {
        throw new Error(`SHA-256 mismatch: got ${actual}`);
      }
      await rename(tempPath, finalPath);
      await writeFile(packMarkerPath(catalog, pack, dataDir), `${pack.sha256}\n`, 'utf8');
      return finalPath;
    } catch (error) {
      if (handle) await handle.close().catch(() => undefined);
      await rm(tempPath, { force: true }).catch(() => undefined);
      if (signal?.aborted) throw error;
      lastError = error;
    }
  }
  throw lastError ?? new Error('TinyASR: no download source is available');
}

/** Export the base-language rule for tests and worker candidate generation. */
export function languageBase(code) {
  return LANGUAGE_BASE(code);
}

/** All language hints offered by the catalog, preserving catalog order. */
export function catalogLanguages(catalog) {
  return catalog.packs.flatMap(pack => pack.languages);
}
