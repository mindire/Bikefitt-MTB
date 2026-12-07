/**
 * VeloFit On-Device Pose Service
 *
 * Manages lazy streaming download & Cache API persistence of pose_landmarker_full.task,
 * ≤1024px image downscaling, ES Module Web Worker inference with main-thread CPU fallback,
 * monotonic requestId race-condition guarding, and a non-blocking fallback state machine.
 *
 * Node-import-safe: no unconditional top-level browser globals are accessed.
 */

import { mapPoseToVeloFitLandmarks } from './pose-postprocessor.js?v=21';

export const POSE_STATES = Object.freeze({
  IDLE: 'IDLE',
  LOADING_MODEL: 'LOADING_MODEL',
  DETECTING: 'DETECTING',
  SNAPPED_HIGH: 'SNAPPED_HIGH',
  SNAPPED_CHECK: 'SNAPPED_CHECK',
  NO_POSE: 'NO_POSE',
  USER_OVERRIDDEN: 'USER_OVERRIDDEN',
  OFFLINE_MANUAL: 'OFFLINE_MANUAL',
  RUNTIME_ERROR: 'RUNTIME_ERROR',
});

const EXPECTED_MODEL_BYTES = 9398198;
const DEFAULT_CACHE_NAME = 'velofit-ai-v1';
const DEFAULT_MAX_DIM = 1024;
const DEFAULT_DETECT_TIMEOUT_MS = 15000;

const DEFAULT_WORKER_URL = new URL('./pose.worker.mjs?v=30', import.meta.url).href;
const DEFAULT_VISION_BUNDLE_URL = new URL('../vendor/mediapipe/vision_bundle.mjs', import.meta.url).href;
const DEFAULT_WASM_BASE_URL = new URL('../vendor/mediapipe/wasm', import.meta.url).href;
const DEFAULT_MODEL_URL = new URL('../vendor/mediapipe/models/pose_landmarker_full.task', import.meta.url).href;

const CDN_VISION_BUNDLE_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.3/vision_bundle.mjs';
const CDN_WASM_BASE_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.3/wasm';
const CDN_MODEL_GCS_URL = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/latest/pose_landmarker_full.task';
const CDN_MODEL_HF_URL = 'https://huggingface.co/litert-community/MediaPipe-PoseLandmarker-Full/resolve/main/pose_landmarker_full.task';

/**
 * Validate a MediaPipe .task ZIP archive buffer.
 *
 * Note: MediaPipe's pose_landmarker_full.task prepends 2 alignment zero bytes before
 * the ZIP local file header (`00 00 50 4B 03 04`), so `PK\x03\x04` appears at offset 2
 * (or offset 0 in standard ZIPs). We scan the first 16 bytes for `PK\x03\x04` and the
 * last 64 bytes for the ZIP End-of-Central-Directory signature `PK\x05\x06`.
 *
 * @param {Uint8Array} bytes
 * @param {number} [expectedBytes]
 * @returns {boolean}
 */
export function isValidTaskModelBytes(bytes, expectedBytes) {
  if (!(bytes instanceof Uint8Array)) return false;
  const len = bytes.byteLength;
  if (len < 64) return false;
  if (Number.isFinite(expectedBytes) && expectedBytes > 0 && len !== expectedBytes) {
    return false;
  }

  // Scan first 16 bytes for ZIP Local File Header: PK\x03\x04 (0x50 0x4B 0x03 0x04)
  let hasLocalHeader = false;
  const headerScanEnd = Math.min(16, len - 3);
  for (let i = 0; i < headerScanEnd; i += 1) {
    if (
      bytes[i] === 0x50 &&
      bytes[i + 1] === 0x4b &&
      bytes[i + 2] === 0x03 &&
      bytes[i + 3] === 0x04
    ) {
      hasLocalHeader = true;
      break;
    }
  }
  if (!hasLocalHeader) return false;

  // Scan last 64 bytes for ZIP EOCD: PK\x05\x06 (0x50 0x4B 0x05 0x06)
  let hasEocd = false;
  const eocdScanStart = Math.max(0, len - 64);
  for (let i = len - 4; i >= eocdScanStart; i -= 1) {
    if (
      bytes[i] === 0x50 &&
      bytes[i + 1] === 0x4b &&
      bytes[i + 2] === 0x05 &&
      bytes[i + 3] === 0x06
    ) {
      hasEocd = true;
      break;
    }
  }
  return hasEocd;
}

function makeTaggedError(message, code, cause) {
  const err = new Error(message);
  if (code) err.code = code;
  if (cause !== undefined) err.cause = cause;
  return err;
}

function isRuntimeOnlyError(err) {
  if (!err) return false;
  const code = err.code;
  if (
    code === 'INVALID_IMAGE_DIMENSIONS' ||
    code === 'CORRUPT_MODEL_BYTES' ||
    code === 'DETECT_TIMEOUT'
  ) {
    return true;
  }
  const msg = String(err.message || err);
  return /unable to open zip archive|ret_check|wasm|out of memory|timed out|invalid image/i.test(msg);
}

function isNetworkLikeError(err) {
  if (!err) return false;
  if (err.code === 'OFFLINE_MODEL_UNAVAILABLE') return true;
  const msg = String(err.message || err);
  if (
    /failed to fetch|networkerror|network error|load failed|net::err_|offline|http \d{3}|dynamically imported module|err_internet_disconnected/i.test(
      msg
    )
  ) {
    return true;
  }
  return err.name === 'TypeError' && /fetch|import|network|load/i.test(msg);
}

async function safeCacheOpen(cacheStorage, cacheName) {
  if (!cacheStorage || typeof cacheStorage.open !== 'function') return null;
  try {
    return await cacheStorage.open(cacheName);
  } catch {
    return null;
  }
}

async function safeCacheMatch(cache, keys) {
  if (!cache || typeof cache.match !== 'function') return null;
  for (const key of keys) {
    try {
      const resp = await cache.match(key);
      if (resp) return { response: resp, key };
    } catch {
      // Ignore individual match errors
    }
  }
  return null;
}

async function safeCachePut(cache, key, bytes) {
  if (!cache || typeof cache.put !== 'function' || typeof Response !== 'function') return false;
  try {
    const owned =
      bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
        ? bytes
        : bytes.slice();
    const response = new Response(owned, {
      status: 200,
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(owned.byteLength),
      },
    });
    await cache.put(key, response);
    return true;
  } catch {
    // Non-fatal: survives QuotaExceededError / Safari Private Browsing
    return false;
  }
}

async function safeCacheDelete(cache, key) {
  if (!cache || typeof cache.delete !== 'function') return;
  try {
    await cache.delete(key);
  } catch {
    // Non-fatal
  }
}

function concatUint8Arrays(chunks, totalLength) {
  const merged = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

/**
 * Default browser image validator & ≤maxDim downscaler.
 */
async function defaultPrepareImage(imageSource, maxDim, wantBitmap) {
  if (!imageSource || typeof imageSource !== 'object') {
    throw makeTaggedError('Image source is required.', 'INVALID_IMAGE_DIMENSIONS');
  }

  const srcW = Number(imageSource.naturalWidth || imageSource.videoWidth || imageSource.width || 0);
  const srcH = Number(imageSource.naturalHeight || imageSource.videoHeight || imageSource.height || 0);
  if (!(srcW > 0 && srcH > 0)) {
    throw makeTaggedError(
      `Invalid image dimensions (${srcW}x${srcH}); width and height must be > 0.`,
      'INVALID_IMAGE_DIMENSIONS'
    );
  }

  // Zero-canvas fast path for worker inference when source is already an ImageBitmap or Canvas <= maxDim
  const isFastSource =
    (typeof globalThis.ImageBitmap === 'function' && imageSource instanceof globalThis.ImageBitmap) ||
    (typeof globalThis.HTMLCanvasElement === 'function' && imageSource instanceof globalThis.HTMLCanvasElement);
  if (wantBitmap && isFastSource && Math.max(srcW, srcH) <= maxDim && typeof globalThis.createImageBitmap === 'function') {
    const bitmap = await globalThis.createImageBitmap(imageSource);
    let bitmapTransferred = false;
    return {
      width: srcW,
      height: srcH,
      canvas: null,
      bitmap,
      markBitmapTransferred() {
        bitmapTransferred = true;
      },
      cleanup() {
        if (bitmap && !bitmapTransferred) {
          try {
            bitmap.close?.();
          } catch {
            // Ignore close errors
          }
        }
      },
    };
  }

  const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
  const width = Math.max(1, Math.round(srcW * scale));
  const height = Math.max(1, Math.round(srcH * scale));

  let canvas = null;
  if (typeof globalThis.document?.createElement === 'function') {
    canvas = globalThis.document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
  } else if (typeof globalThis.OffscreenCanvas === 'function') {
    canvas = new globalThis.OffscreenCanvas(width, height);
  } else {
    throw makeTaggedError('Canvas API unavailable in this environment.', 'RUNTIME_ERROR');
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw makeTaggedError('Unable to acquire 2D canvas context for downscaling.', 'RUNTIME_ERROR');
  }
  ctx.drawImage(imageSource, 0, 0, width, height);

  let bitmap = null;
  let bitmapTransferred = false;
  if (wantBitmap && typeof globalThis.createImageBitmap === 'function') {
    bitmap = await globalThis.createImageBitmap(canvas);
  }

  return {
    width,
    height,
    canvas,
    bitmap,
    markBitmapTransferred() {
      bitmapTransferred = true;
    },
    cleanup() {
      if (bitmap && !bitmapTransferred) {
        try {
          bitmap.close?.();
        } catch {
          // Ignore close errors
        }
      }
      if (canvas) {
        try {
          canvas.width = 0;
          canvas.height = 0;
        } catch {
          // Ignore
        }
      }
    },
  };
}

/**
 * Production ES Module Web Worker MediaPipe adapter.
 * Transfers a `.slice()` copy of `modelBytes` so the caller's buffer is never detached.
 */
async function createWorkerAdapter({ workerUrl, visionBundleUrl, wasmBaseUrl, modelBytes }) {
  if (typeof globalThis.Worker !== 'function') {
    throw new Error('Web Worker API is not available.');
  }

  const worker = new globalThis.Worker(workerUrl, { type: 'module' });
  let nextMsgId = 1;
  let terminated = false;
  const pending = new Map();

  const rejectAll = (err) => {
    for (const entry of pending.values()) {
      entry.reject(err);
    }
    pending.clear();
  };

  worker.addEventListener('message', (event) => {
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;
    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);

    if (msg.type === 'error') {
      const err = new Error(msg.message || 'Pose worker error');
      err.name = msg.name || 'Error';
      entry.reject(err);
    } else {
      entry.resolve(msg);
    }
  });

  worker.addEventListener('error', (event) => {
    const err = new Error(event?.message || 'Pose worker script error');
    rejectAll(err);
  });

  worker.addEventListener('messageerror', () => {
    rejectAll(new Error('Pose worker message deserialization error'));
  });

  const callWorker = (payload, transfer = []) => {
    if (terminated) {
      return Promise.reject(new Error('Pose worker has been disposed.'));
    }
    const id = nextMsgId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      try {
        worker.postMessage({ ...payload, id }, transfer);
      } catch (err) {
        pending.delete(id);
        reject(err);
      }
    });
  };

  let initRes = null;
  try {
    // CRITICAL: transfer a copy so caller's `modelBytes` stays intact for main-thread fallback
    const workerCopy = modelBytes.slice();
    initRes = await callWorker(
      {
        type: 'init',
        visionBundleUrl,
        wasmBaseUrl,
        modelBuffer: workerCopy.buffer,
      },
      [workerCopy.buffer]
    );
  } catch (err) {
    terminated = true;
    try {
      worker.terminate();
    } catch {
      // Ignore
    }
    throw err;
  }

  return {
    mode: 'worker',
    needsBitmap: true,
    delegate: initRes?.delegate || null,
    async detect(prepared, opts = {}) {
      let bitmap = prepared.bitmap;
      if (!bitmap) {
        if (typeof globalThis.createImageBitmap !== 'function' || !prepared.canvas) {
          throw new Error('ImageBitmap unavailable for worker pose detection.');
        }
        bitmap = await globalThis.createImageBitmap(prepared.canvas);
      } else {
        prepared.markBitmapTransferred?.();
      }
      const payload =
        opts.useVideoMode && Number.isFinite(opts.timestampMs)
          ? {
              type: 'detect',
              bitmap,
              timestampMs: opts.timestampMs,
              useVideoMode: true,
              resetVideoTrack: Boolean(opts.resetVideoTrack),
            }
          : { type: 'detect', bitmap };
      const reply = await callWorker(payload, [bitmap]);
      return reply.result;
    },
    async dispose() {
      if (terminated) return;
      let disposeTimer = null;
      try {
        await Promise.race([
          callWorker({ type: 'dispose' }),
          new Promise((resolve) => {
            disposeTimer = setTimeout(resolve, 250);
          }),
        ]);
      } catch {
        // Ignore teardown errors
      } finally {
        if (disposeTimer !== null) {
          clearTimeout(disposeTimer);
          disposeTimer = null;
        }
        terminated = true;
        rejectAll(new Error('Pose worker disposed.'));
        try {
          worker.terminate();
        } catch {
          // Ignore
        }
      }
    },
  };
}

function hasMainThreadWebGL2() {
  try {
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') return false;
    return Boolean(document.createElement('canvas').getContext('webgl2'));
  } catch {
    return false;
  }
}

/**
 * Production Main-Thread GPU/CPU fallback MediaPipe adapter (uses shared ES Module WASM).
 */
async function createMainThreadAdapter({ visionBundleUrl, wasmBaseUrl, modelBytes }) {
  const { FilesetResolver, PoseLandmarker } = await import(visionBundleUrl);
  const fileset = await FilesetResolver.forVisionTasks(wasmBaseUrl, true);
  const baseCfg = {
    runningMode: 'IMAGE',
    numPoses: 1,
    minPoseDetectionConfidence: 0.35,
    minPosePresenceConfidence: 0.35,
    minTrackingConfidence: 0.35,
    outputSegmentationMasks: false,
  };
  let landmarker = null;
  let activeDelegate = null;
  if (hasMainThreadWebGL2()) {
    try {
      landmarker = await PoseLandmarker.createFromOptions(fileset, {
        ...baseCfg,
        baseOptions: {
          modelAssetBuffer: modelBytes instanceof Uint8Array ? modelBytes.slice() : modelBytes,
          delegate: 'GPU',
        },
      });
      activeDelegate = 'GPU';
    } catch {
      landmarker = null;
      activeDelegate = null;
    }
  }
  if (!landmarker) {
    landmarker = await PoseLandmarker.createFromOptions(fileset, {
      ...baseCfg,
      baseOptions: {
        modelAssetBuffer: modelBytes instanceof Uint8Array ? modelBytes.slice() : modelBytes,
        delegate: 'CPU',
      },
    });
    activeDelegate = 'CPU';
  }
  let currentMode = 'IMAGE';
  let lastTs = -1;
  let videoClockOffsetMs = 0;

  return {
    mode: 'main-thread',
    needsBitmap: false,
    delegate: activeDelegate,
    async detect(prepared, opts = {}) {
      const input = prepared.canvas || prepared.bitmap || prepared.source;
      const wantVideo = Boolean(opts.useVideoMode) && Number.isFinite(opts.timestampMs);
      const targetMode = wantVideo ? 'VIDEO' : 'IMAGE';
      if (wantVideo && opts.resetVideoTrack) {
        videoClockOffsetMs = Math.max(videoClockOffsetMs + 5000, lastTs + 5000);
        if (currentMode === 'VIDEO' && typeof landmarker.setOptions === 'function') {
          await landmarker.setOptions({ runningMode: 'IMAGE' });
          await landmarker.setOptions({ runningMode: 'VIDEO' });
        }
      }
      if (currentMode !== targetMode && typeof landmarker.setOptions === 'function') {
        await landmarker.setOptions({ runningMode: targetMode });
        currentMode = targetMode;
        if (targetMode === 'VIDEO' && !opts.resetVideoTrack) {
          videoClockOffsetMs = Math.max(videoClockOffsetMs, lastTs + 100);
        }
      }
      let raw;
      if (currentMode === 'VIDEO' && typeof landmarker.detectForVideo === 'function') {
        const safeTs = Math.max(videoClockOffsetMs + Math.round(opts.timestampMs), lastTs + 1);
        lastTs = safeTs;
        raw = landmarker.detectForVideo(input, safeTs);
      } else {
        raw = landmarker.detect(input);
      }
      return {
        landmarks: raw?.landmarks ?? [],
        worldLandmarks: raw?.worldLandmarks ?? [],
      };
    },
    dispose() {
      try {
        landmarker.close();
      } catch {
        // Ignore close errors
      }
    },
  };
}

/**
 * Create a VeloFit Pose Service instance.
 *
 * @param {object} [options]
 */
export function createPoseService(options = {}) {
  const maxDim = Number.isFinite(options.maxDim) && options.maxDim > 0 ? options.maxDim : DEFAULT_MAX_DIM;
  const cacheName = options.cacheName || DEFAULT_CACHE_NAME;
  const detectTimeoutMs =
    Number.isFinite(options.detectTimeoutMs) && options.detectTimeoutMs > 0
      ? options.detectTimeoutMs
      : DEFAULT_DETECT_TIMEOUT_MS;
  const expectedModelBytes =
    options.expectedModelBytes === null
      ? null
      : (Number.isFinite(options.expectedModelBytes) && options.expectedModelBytes > 0
          ? options.expectedModelBytes
          : EXPECTED_MODEL_BYTES);

  const workerUrl = options.workerUrl || DEFAULT_WORKER_URL;
  const modelUrls = Array.isArray(options.modelUrls) && options.modelUrls.length > 0
    ? [...options.modelUrls]
    : [DEFAULT_MODEL_URL, CDN_MODEL_GCS_URL, CDN_MODEL_HF_URL];
  const visionBundleUrls = Array.isArray(options.visionBundleUrls) && options.visionBundleUrls.length > 0
    ? [...options.visionBundleUrls]
    : [DEFAULT_VISION_BUNDLE_URL, CDN_VISION_BUNDLE_URL];
  const wasmBaseUrls = Array.isArray(options.wasmBaseUrls) && options.wasmBaseUrls.length > 0
    ? [...options.wasmBaseUrls]
    : [DEFAULT_WASM_BASE_URL, CDN_WASM_BASE_URL];

  const preferWorker = options.preferWorker !== false;
  const adapterFactory = typeof options.adapterFactory === 'function' ? options.adapterFactory : null;
  const fetchImpl =
    typeof options.fetchImpl === 'function'
      ? options.fetchImpl
      : (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null);
  const getCacheStorage = () =>
    'cacheStorage' in options ? options.cacheStorage : globalThis.caches;
  const prepareImage =
    typeof options.prepareImage === 'function' ? options.prepareImage : defaultPrepareImage;
  const isOnline =
    typeof options.isOnline === 'function'
      ? options.isOnline
      : () => globalThis.navigator?.onLine !== false;

  let state = POSE_STATES.IDLE;
  let disposed = false;
  let currentRequestId = 0;

  let cachedModelBytes = null;
  let cachedModelUrl = null;
  let cachedModelFromCache = false;
  let cachedDelegate = null;
  let warmPromise = null;
  const progressSubscribers = new Set();
  const activeCancellers = new Set();

  let adapter = null;
  let initPromise = null;

  function setState(nextState, onStateChange, meta) {
    state = nextState;
    if (typeof onStateChange === 'function') {
      try {
        onStateChange(nextState, meta);
      } catch {
        // Never allow UI listener error to break non-blocking invariant
      }
    }
  }

  function emitProgress(pct) {
    const clamped = Math.max(0, Math.min(100, Math.round(pct)));
    for (const cb of progressSubscribers) {
      try {
        cb(clamped);
      } catch {
        // Ignore progress listener errors
      }
    }
  }

  async function warmCache(onProgress) {
    if (disposed) {
      throw makeTaggedError('Pose service has been disposed.', 'RUNTIME_ERROR');
    }

    if (cachedModelBytes) {
      if (typeof onProgress === 'function') {
        try {
          onProgress(100);
        } catch {
          // Ignore
        }
      }
      return {
        bytes: cachedModelBytes,
        byteLength: cachedModelBytes.byteLength,
        fromCache: true,
        url: cachedModelUrl || modelUrls[0],
      };
    }

    if (typeof onProgress === 'function') {
      progressSubscribers.add(onProgress);
    }

    if (warmPromise) {
      try {
        return await warmPromise;
      } finally {
        if (typeof onProgress === 'function') {
          progressSubscribers.delete(onProgress);
        }
      }
    }

    warmPromise = (async () => {
      const cache = await safeCacheOpen(getCacheStorage(), cacheName);
      const primaryCacheKey = modelUrls[0];

      // 1. Check Cache API ONLY for the primary (highest-priority) model URL first
      if (cache && primaryCacheKey) {
        const hit = await safeCacheMatch(cache, [primaryCacheKey]);
        if (hit) {
          try {
            const buf = await hit.response.arrayBuffer();
            const bytes = new Uint8Array(buf);
            if (isValidTaskModelBytes(bytes, expectedModelBytes)) {
              cachedModelBytes = bytes;
              cachedModelUrl = hit.key;
              cachedModelFromCache = true;
              emitProgress(100);
              return {
                bytes,
                byteLength: bytes.byteLength,
                fromCache: true,
                url: hit.key,
              };
            }
          } catch {
            // Fall through to evict corrupt cache entry
          }
          // Corrupt or truncated cached bytes: evict and re-fetch
          await safeCacheDelete(cache, hit.key);
        }
      }

      // 2. Walk modelUrls in priority order (network fetch or cached fallback) without poisoning primary key
      let lastErr = null;
      let sawCorrupt = false;
      let sawNetworkError = false;

      for (let idx = 0; idx < modelUrls.length; idx += 1) {
        const url = modelUrls[idx];

        // For fallback URLs (idx > 0), reuse a cached copy if present before hitting network
        if (idx > 0 && cache) {
          const fallbackHit = await safeCacheMatch(cache, [url]);
          if (fallbackHit) {
            try {
              const buf = await fallbackHit.response.arrayBuffer();
              const bytes = new Uint8Array(buf);
              if (isValidTaskModelBytes(bytes, expectedModelBytes)) {
                cachedModelBytes = bytes;
                cachedModelUrl = fallbackHit.key;
                cachedModelFromCache = true;
                emitProgress(100);
                return {
                  bytes,
                  byteLength: bytes.byteLength,
                  fromCache: true,
                  url: fallbackHit.key,
                };
              }
            } catch {
              // Evict corrupt fallback entry below
            }
            await safeCacheDelete(cache, fallbackHit.key);
          }
        }

        if (!fetchImpl) {
          sawNetworkError = true;
          lastErr = makeTaggedError('Fetch API unavailable to download pose model.', 'OFFLINE_MODEL_UNAVAILABLE');
          continue;
        }

        try {
          const res = await fetchImpl(url);
          if (!res || !res.ok) {
            sawNetworkError = true;
            lastErr = new Error(`Model fetch failed (${res ? res.status : 'no response'}) for ${url}`);
            continue;
          }

          let bytes;
          if (res.body && typeof res.body.getReader === 'function') {
            const rawCL = Number(res.headers?.get?.('Content-Length') || 0);
            const hasEncoding = Boolean(res.headers?.get?.('Content-Encoding'));
            const totalBytes =
              !hasEncoding && rawCL > 0
                ? rawCL
                : (expectedModelBytes || EXPECTED_MODEL_BYTES);

            const reader = res.body.getReader();
            const chunks = [];
            let loaded = 0;
            let lastPct = -1;

            emitProgress(0);
            lastPct = 0;

            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              if (value && value.byteLength > 0) {
                const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
                chunks.push(chunk);
                loaded += chunk.byteLength;
                const pct = Math.min(99, Math.floor((loaded / totalBytes) * 100));
                if (pct > lastPct) {
                  lastPct = pct;
                  emitProgress(pct);
                }
              }
            }
            bytes = concatUint8Arrays(chunks, loaded);
          } else {
            const buf = await res.arrayBuffer();
            bytes = new Uint8Array(buf);
          }

          if (!isValidTaskModelBytes(bytes, expectedModelBytes)) {
            sawCorrupt = true;
            lastErr = makeTaggedError(
              `Downloaded model bytes from ${url} failed ZIP integrity check (${bytes.byteLength} B).`,
              'CORRUPT_MODEL_BYTES'
            );
            continue;
          }

          if (cache) {
            await safeCachePut(cache, url, bytes);
          }

          cachedModelBytes = bytes;
          cachedModelUrl = url;
          cachedModelFromCache = false;
          emitProgress(100);
          return {
            bytes,
            byteLength: bytes.byteLength,
            fromCache: false,
            url,
          };
        } catch (err) {
          sawNetworkError = true;
          lastErr = err;
        }
      }

      if (sawCorrupt && !sawNetworkError) {
        throw lastErr;
      }
      if (sawCorrupt && isOnline()) {
        throw lastErr;
      }
      throw makeTaggedError(
        lastErr?.message || 'Unable to download pose model while offline.',
        'OFFLINE_MODEL_UNAVAILABLE',
        lastErr
      );
    })();

    try {
      return await warmPromise;
    } finally {
      warmPromise = null;
      if (typeof onProgress === 'function') {
        progressSubscribers.delete(onProgress);
      }
    }
  }

  async function initAdapterWithMode(useWorker, modelBytes) {
    const pairCount = Math.max(visionBundleUrls.length, wasmBaseUrls.length);
    let lastErr = null;

    for (let i = 0; i < pairCount; i += 1) {
      const visionBundleUrl = visionBundleUrls[Math.min(i, visionBundleUrls.length - 1)];
      const wasmBaseUrl = wasmBaseUrls[Math.min(i, wasmBaseUrls.length - 1)];
      const attemptModelBytes = modelBytes instanceof Uint8Array ? modelBytes.slice() : modelBytes;
      try {
        if (adapterFactory) {
          return await adapterFactory({
            useWorker,
            workerUrl,
            visionBundleUrl,
            wasmBaseUrl,
            modelBytes: attemptModelBytes,
          });
        }
        if (useWorker) {
          return await createWorkerAdapter({
            workerUrl,
            visionBundleUrl,
            wasmBaseUrl,
            modelBytes: attemptModelBytes,
          });
        }
        return await createMainThreadAdapter({
          visionBundleUrl,
          wasmBaseUrl,
          modelBytes: attemptModelBytes,
        });
      } catch (err) {
        lastErr = err;
      }
    }

    throw lastErr || new Error('Failed to initialize MediaPipe pose adapter.');
  }

  async function ensureAdapter(onProgress) {
    if (adapter) return adapter;
    if (initPromise) return initPromise;

    initPromise = (async () => {
      const modelResult = await warmCache(onProgress);
      const modelBytes = modelResult.bytes;

      const canTryWorker = preferWorker && (adapterFactory !== null || typeof globalThis.Worker === 'function');
      let firstErr = null;

      if (canTryWorker) {
        try {
          const workerAdapter = await initAdapterWithMode(true, modelBytes);
          if (disposed) {
            await workerAdapter?.dispose?.();
            throw makeTaggedError('Pose service disposed during initialization.', 'RUNTIME_ERROR');
          }
          adapter = workerAdapter;
          cachedDelegate = workerAdapter?.delegate || null;
          return adapter;
        } catch (err) {
          firstErr = err;
          // Fall through once to main-thread CPU fallback
        }
      }

      try {
        const mainAdapter = await initAdapterWithMode(false, modelBytes);
        if (disposed) {
          await mainAdapter?.dispose?.();
          throw makeTaggedError('Pose service disposed during initialization.', 'RUNTIME_ERROR');
        }
        adapter = mainAdapter;
        cachedDelegate = mainAdapter?.delegate || null;
        return adapter;
      } catch (secondErr) {
        const finalErr = secondErr || firstErr;
        // If a cached copy was somehow corrupt and rejected by MediaPipe, evict it for next retry
        if (cachedModelFromCache && /unable to open zip archive/i.test(String(finalErr?.message || finalErr))) {
          const cache = await safeCacheOpen(getCacheStorage(), cacheName);
          if (cache) {
            await safeCacheDelete(cache, cachedModelUrl || modelUrls[0]);
          }
          cachedModelBytes = null;
          cachedModelUrl = null;
          cachedModelFromCache = false;
        }
        throw finalErr;
      }
    })();

    try {
      return await initPromise;
    } finally {
      initPromise = null;
    }
  }

  async function runWithTimeout(promise, ms) {
    let timerId = null;
    let cancelFn = null;
    try {
      return await Promise.race([
        promise,
        new Promise((_, reject) => {
          cancelFn = () => {
            if (timerId !== null) {
              clearTimeout(timerId);
              timerId = null;
            }
            reject(makeTaggedError('Pose detection cancelled due to service disposal.', 'DISPOSED'));
          };
          if (disposed) {
            cancelFn();
            return;
          }
          activeCancellers.add(cancelFn);
          timerId = setTimeout(() => {
            timerId = null;
            reject(makeTaggedError(`Pose detection timed out after ${ms} ms.`, 'DETECT_TIMEOUT'));
          }, ms);
        }),
      ]);
    } finally {
      if (timerId !== null) {
        clearTimeout(timerId);
        timerId = null;
      }
      if (cancelFn) {
        activeCancellers.delete(cancelFn);
      }
    }
  }

  async function detect(imageSource, detectOptions = {}) {
    const { onStateChange, onProgress, isUserOverridden } = detectOptions;
    const reqId = ++currentRequestId;
    const isStale = () => disposed || reqId !== currentRequestId;
    const checkOverridden = () =>
      typeof isUserOverridden === 'function' ? Boolean(isUserOverridden()) : Boolean(isUserOverridden);

    if (disposed) {
      return { status: 'STALE', stale: true };
    }

    let prepared = null;

    try {
      // Quick upfront dimension validation before triggering a 9.4 MB model download on 0x0 images
      if (!imageSource || typeof imageSource !== 'object') {
        throw makeTaggedError('Image source is required.', 'INVALID_IMAGE_DIMENSIONS');
      }
      if (!options.prepareImage) {
        const rawW = Number(imageSource.naturalWidth || imageSource.videoWidth || imageSource.width || 0);
        const rawH = Number(imageSource.naturalHeight || imageSource.videoHeight || imageSource.height || 0);
        if (!(rawW > 0 && rawH > 0)) {
          throw makeTaggedError(
            `Invalid image dimensions (${rawW}x${rawH}); width and height must be > 0.`,
            'INVALID_IMAGE_DIMENSIONS'
          );
        }
      }

      // 1. Lazy model & runtime initialization
      if (!adapter) {
        setState(POSE_STATES.LOADING_MODEL, onStateChange, { progress: 0 });
        await ensureAdapter((pct) => {
          if (isStale()) return;
          if (typeof onProgress === 'function') {
            try {
              onProgress(pct);
            } catch {
              // Ignore
            }
          }
        });
      }

      if (isStale()) {
        return { status: 'STALE', stale: true };
      }

      if (checkOverridden()) {
        setState(POSE_STATES.USER_OVERRIDDEN, onStateChange, { candidateResult: null });
        return { status: POSE_STATES.USER_OVERRIDDEN, candidateResult: null };
      }

      // 2. Prepare (validate & downscale <= effectiveMaxDim)
      const wantBitmap = Boolean(adapter.needsBitmap);
      const effectiveMaxDim =
        Number.isFinite(detectOptions.maxDim) && detectOptions.maxDim > 0
          ? Math.min(maxDim, detectOptions.maxDim)
          : maxDim;
      prepared = await prepareImage(imageSource, effectiveMaxDim, wantBitmap);
      if (!prepared || !(prepared.width > 0 && prepared.height > 0)) {
        throw makeTaggedError('Prepared image has invalid dimensions.', 'INVALID_IMAGE_DIMENSIONS');
      }

      if (isStale()) {
        return { status: 'STALE', stale: true };
      }

      // 3. Run inference (crisp IMAGE mode by default; native VIDEO mode when useVideoMode: true)
      setState(POSE_STATES.DETECTING, onStateChange);
      const detectArgs =
        detectOptions.useVideoMode && Number.isFinite(detectOptions.timestampMs)
          ? {
              timestampMs: detectOptions.timestampMs,
              useVideoMode: true,
              resetVideoTrack: Boolean(detectOptions.resetVideoTrack),
            }
          : {};
      const rawResult = await runWithTimeout(adapter.detect(prepared, detectArgs), detectTimeoutMs);

      if (isStale()) {
        return { status: 'STALE', stale: true };
      }

      // 4. Post-process into VeloFit 6-pin format (+ optional raw 33-point pose for video side-locking & Rear-View)
      const mapped = mapPoseToVeloFitLandmarks(rawResult, prepared.width, prepared.height, {
        forceCameraSide: detectOptions.forceCameraSide,
        forceFacingRight: detectOptions.forceFacingRight,
      });
      if (detectOptions.includeRawPose) {
        mapped.rawPose = Array.isArray(rawResult?.landmarks?.[0]) ? rawResult.landmarks[0] : null;
        mapped.rawWorldPose = Array.isArray(rawResult?.worldLandmarks?.[0]) ? rawResult.worldLandmarks[0] : null;
      }

      if (checkOverridden()) {
        setState(POSE_STATES.USER_OVERRIDDEN, onStateChange, { candidateResult: mapped });
        return {
          status: POSE_STATES.USER_OVERRIDDEN,
          candidateResult: mapped,
        };
      }

      const terminalState = POSE_STATES[mapped.status] || POSE_STATES.NO_POSE;
      setState(terminalState, onStateChange, mapped);
      return mapped;
    } catch (err) {
      if (isStale()) {
        return { status: 'STALE', stale: true };
      }

      let targetState;
      if (isRuntimeOnlyError(err)) {
        targetState = POSE_STATES.RUNTIME_ERROR;
      } else if (err?.code === 'OFFLINE_MODEL_UNAVAILABLE' || !isOnline() || isNetworkLikeError(err)) {
        targetState = POSE_STATES.OFFLINE_MANUAL;
      } else {
        targetState = POSE_STATES.RUNTIME_ERROR;
      }

      const errorMessage = err?.message || String(err);
      const result = {
        status: targetState,
        error: errorMessage,
        code: err?.code || null,
      };
      setState(targetState, onStateChange, result);
      return result;
    } finally {
      try {
        prepared?.cleanup?.();
      } catch {
        // Ignore cleanup errors
      }
    }
  }

  function getState() {
    return state;
  }

  function getModelInfo() {
    return {
      url: cachedModelUrl,
      byteLength: cachedModelBytes ? cachedModelBytes.byteLength : 0,
      isHeavy: Boolean(cachedModelUrl && /heavy/i.test(cachedModelUrl)),
      fromCache: cachedModelFromCache,
      delegate: cachedDelegate,
    };
  }

  function dispose() {
    disposed = true;
    currentRequestId += 1;
    progressSubscribers.clear();
    for (const cancel of Array.from(activeCancellers)) {
      try {
        cancel();
      } catch {
        // Ignore cancellation errors
      }
    }
    activeCancellers.clear();
    const activeAdapter = adapter;
    adapter = null;
    initPromise = null;
    warmPromise = null;
    cachedModelBytes = null;
    cachedModelUrl = null;
    cachedModelFromCache = false;
    cachedDelegate = null;
    state = POSE_STATES.IDLE;
    if (activeAdapter && typeof activeAdapter.dispose === 'function') {
      try {
        const res = activeAdapter.dispose();
        if (res && typeof res.catch === 'function') {
          res.catch(() => {});
        }
      } catch {
        // Ignore
      }
    }
  }

  return {
    detect,
    getState,
    getModelInfo,
    warmCache,
    dispose,
  };
}
