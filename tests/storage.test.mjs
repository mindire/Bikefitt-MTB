import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import defaultStorage, {
  createStorage,
  storage,
  compressPhotoForStorage,
  DB_NAME,
  DB_VERSION,
  PREFS_KEY,
  PREFS_STORAGE_KEY,
  MEMORY_FALLBACK_KEY,
  BACKUP_APP,
  BACKUP_SCHEMA_VERSION,
  STORES,
  INDEXES,
  VALID_BIKE_TYPES,
  VALID_SESSION_TAGS,
  VALID_UNITS,
  DEFAULT_PREFERENCES,
} from '../js/storage.js';

// =============================================================================
// In-File Realistic Test Doubles (Zero External Dependencies)
// =============================================================================

function createDomStringList(namesSet) {
  return {
    get length() {
      return namesSet.size;
    },
    contains(name) {
      return namesSet.has(name);
    },
    [Symbol.iterator]() {
      return namesSet.values();
    },
  };
}

/**
 * Realistic in-memory IDBFactory implementing async microtask request/transaction
 * semantics, snapshots + rollback on abort/error, store/index creation, and fault injection.
 */
function createFakeIndexedDB(opts = {}) {
  const databases = new Map();
  let openCalls = 0;

  const config = {
    throwOnOpen: opts.throwOnOpen || null,
    failOpenAsync: opts.failOpenAsync || null,
    failUpgrade: opts.failUpgrade || null,
    blockOpen: Boolean(opts.blockOpen),
    lateSuccessDelayMs: opts.lateSuccessDelayMs || 0,
    cursorOnlyIndex: Boolean(opts.cursorOnlyIndex),
    failNextPutWith: opts.failNextPutWith || null,
    failPutAtCount: opts.failPutAtCount || 0,
    failNextTxWith: opts.failNextTxWith || null,
    putCounter: 0,
    closedHandles: 0,
    activeHandles: [],
  };

  function getOrCreateDbState(name) {
    if (!databases.has(name)) {
      databases.set(name, {
        name,
        version: 0,
        stores: new Map(), // storeName -> { keyPath, records: Map, indexes: Map<idxName, { keyPath, unique }> }
      });
    }
    return databases.get(name);
  }

  function createDbHandle(dbState) {
    let closed = false;

    const handle = {
      name: dbState.name,
      get version() {
        return dbState.version;
      },
      get objectStoreNames() {
        return createDomStringList(new Set(dbState.stores.keys()));
      },
      onversionchange: null,
      onclose: null,
      createObjectStore(storeName, storeOpts = {}) {
        if (config.failUpgrade) {
          throw config.failUpgrade;
        }
        if (dbState.stores.has(storeName)) {
          throw new DOMException(
            `Object store "${storeName}" already exists`,
            'ConstraintError'
          );
        }
        const meta = {
          name: storeName,
          keyPath: storeOpts.keyPath || 'id',
          records: new Map(),
          indexes: new Map(),
        };
        dbState.stores.set(storeName, meta);
        return createUpgradeStoreProxy(meta);
      },
      close() {
        if (!closed) {
          closed = true;
          config.closedHandles += 1;
        }
      },
      get isClosed() {
        return closed;
      },
      triggerVersionChange() {
        if (typeof handle.onversionchange === 'function') {
          handle.onversionchange({ oldVersion: dbState.version, newVersion: dbState.version + 1 });
        }
      },
      triggerClose() {
        closed = true;
        if (typeof handle.onclose === 'function') {
          handle.onclose({});
        }
      },
      transaction(storeNames, mode = 'readonly') {
        if (config.failNextTxWith) {
          const err = config.failNextTxWith;
          config.failNextTxWith = null;
          throw err;
        }
        if (closed) {
          const err = new Error('The database connection is closing.');
          err.name = 'InvalidStateError';
          throw err;
        }
        const names = Array.isArray(storeNames) ? storeNames : [storeNames];
        for (const n of names) {
          if (!dbState.stores.has(n)) {
            throw new DOMException(`Object store "${n}" not found`, 'NotFoundError');
          }
        }

        // Snapshot affected stores for atomic rollback on abort/error
        const snapshots = new Map();
        if (mode === 'readwrite') {
          for (const n of names) {
            const orig = dbState.stores.get(n).records;
            const snap = new Map();
            for (const [k, v] of orig.entries()) {
              snap.set(k, structuredClone(v));
            }
            snapshots.set(n, snap);
          }
        }

        let aborted = false;
        let finished = false;
        let pendingOps = 0;
        let finishScheduled = false;

        const tx = {
          mode,
          error: null,
          oncomplete: null,
          onerror: null,
          onabort: null,
          abort() {
            if (aborted || finished) return;
            aborted = true;
            if (mode === 'readwrite') {
              for (const [n, snap] of snapshots.entries()) {
                dbState.stores.get(n).records = snap;
              }
            }
            queueMicrotask(() => {
              if (finished) return;
              finished = true;
              if (typeof tx.onabort === 'function') {
                tx.onabort({ target: tx });
              }
            });
          },
          objectStore(storeName) {
            if (!names.includes(storeName)) {
              throw new DOMException(`Store "${storeName}" not in transaction`, 'NotFoundError');
            }
            const meta = dbState.stores.get(storeName);

            const scheduleReq = (fn) => {
              const req = {
                result: undefined,
                error: null,
                onsuccess: null,
                onerror: null,
              };
              pendingOps += 1;
              queueMicrotask(() => {
                if (aborted || finished) {
                  pendingOps -= 1;
                  return;
                }
                try {
                  req.result = fn();
                  if (typeof req.onsuccess === 'function') {
                    req.onsuccess({ target: req });
                  }
                } catch (err) {
                  req.error = err;
                  tx.error = err;
                  if (typeof req.onerror === 'function') {
                    req.onerror({ target: req });
                  }
                  aborted = true;
                  if (mode === 'readwrite') {
                    for (const [n, snap] of snapshots.entries()) {
                      dbState.stores.get(n).records = snap;
                    }
                  }
                  finished = true;
                  if (typeof tx.onerror === 'function') {
                    tx.onerror({ target: tx });
                  }
                  if (typeof tx.onabort === 'function') {
                    tx.onabort({ target: tx });
                  }
                } finally {
                  pendingOps -= 1;
                  maybeComplete();
                }
              });
              return req;
            };

            const createIndexProxy = (idxMeta) => {
              const matchRows = (query) => {
                const matched = [];
                for (const rec of meta.records.values()) {
                  if (query === undefined || rec[idxMeta.keyPath] === query) {
                    matched.push(structuredClone(rec));
                  }
                }
                return matched;
              };

              const idxProxy = {
                name: idxMeta.name,
                keyPath: idxMeta.keyPath,
                unique: idxMeta.unique,
                getAll(query) {
                  return scheduleReq(() => matchRows(query));
                },
                openCursor(query) {
                  const req = {
                    result: null,
                    error: null,
                    onsuccess: null,
                    onerror: null,
                  };
                  pendingOps += 1;
                  queueMicrotask(() => {
                    if (aborted || finished) {
                      pendingOps -= 1;
                      return;
                    }
                    const rows = matchRows(query);
                    let idx = 0;

                    const emitNext = () => {
                      if (aborted || finished) {
                        pendingOps -= 1;
                        return;
                      }
                      if (idx >= rows.length) {
                        req.result = null;
                        if (typeof req.onsuccess === 'function') {
                          req.onsuccess({ target: req });
                        }
                        pendingOps -= 1;
                        maybeComplete();
                        return;
                      }
                      const row = rows[idx];
                      idx += 1;
                      const pk = row[meta.keyPath];
                      req.result = {
                        key: row[idxMeta.keyPath],
                        primaryKey: pk,
                        value: row,
                        delete() {
                          return scheduleReq(() => {
                            if (mode !== 'readwrite') {
                              throw new DOMException('Readonly transaction', 'ReadOnlyError');
                            }
                            meta.records.delete(pk);
                            return undefined;
                          });
                        },
                        continue() {
                          queueMicrotask(emitNext);
                        },
                      };
                      if (typeof req.onsuccess === 'function') {
                        req.onsuccess({ target: req });
                      }
                    };

                    emitNext();
                  });
                  return req;
                },
              };

              if (!config.cursorOnlyIndex) {
                idxProxy.getAllKeys = (query) =>
                  scheduleReq(() => matchRows(query).map((r) => r[meta.keyPath]));
              }

              return idxProxy;
            };

            return {
              name: meta.name,
              keyPath: meta.keyPath,
              get indexNames() {
                return createDomStringList(new Set(meta.indexes.keys()));
              },
              get(key) {
                return scheduleReq(() => {
                  const found = meta.records.get(key);
                  return found !== undefined ? structuredClone(found) : undefined;
                });
              },
              getAll() {
                return scheduleReq(() =>
                  Array.from(meta.records.values()).map((r) => structuredClone(r))
                );
              },
              put(value) {
                return scheduleReq(() => {
                  if (mode !== 'readwrite') {
                    throw new DOMException('Readonly transaction', 'ReadOnlyError');
                  }
                  config.putCounter += 1;
                  if (config.failNextPutWith) {
                    if (
                      config.failPutAtCount <= 0 ||
                      config.putCounter >= config.failPutAtCount
                    ) {
                      const err = config.failNextPutWith;
                      config.failNextPutWith = null;
                      config.failPutAtCount = 0;
                      throw err;
                    }
                  }
                  const cloned = structuredClone(value);
                  const key = cloned[meta.keyPath];
                  if (key === undefined || key === null) {
                    throw new DOMException('Missing keyPath value', 'DataError');
                  }
                  meta.records.set(key, cloned);
                  return key;
                });
              },
              delete(key) {
                return scheduleReq(() => {
                  if (mode !== 'readwrite') {
                    throw new DOMException('Readonly transaction', 'ReadOnlyError');
                  }
                  meta.records.delete(key);
                  return undefined;
                });
              },
              clear() {
                return scheduleReq(() => {
                  if (mode !== 'readwrite') {
                    throw new DOMException('Readonly transaction', 'ReadOnlyError');
                  }
                  meta.records.clear();
                  return undefined;
                });
              },
              index(indexName) {
                const idxMeta = meta.indexes.get(indexName);
                if (!idxMeta) {
                  throw new DOMException(`Index "${indexName}" not found`, 'NotFoundError');
                }
                return createIndexProxy(idxMeta);
              },
            };
          },
        };

        const maybeComplete = () => {
          if (aborted || finished || pendingOps > 0 || finishScheduled) return;
          finishScheduled = true;
          queueMicrotask(() => {
            finishScheduled = false;
            if (aborted || finished || pendingOps > 0) return;
            finished = true;
            if (typeof tx.oncomplete === 'function') {
              tx.oncomplete({ target: tx });
            }
          });
        };

        // Ensure even an empty transaction settles
        queueMicrotask(() => maybeComplete());

        return tx;
      },
    };

    config.activeHandles.push(handle);
    return handle;
  }

  function createUpgradeStoreProxy(meta) {
    return {
      name: meta.name,
      keyPath: meta.keyPath,
      get indexNames() {
        return createDomStringList(new Set(meta.indexes.keys()));
      },
      createIndex(name, keyPath, indexOpts = {}) {
        if (meta.indexes.has(name)) {
          throw new DOMException(`Index "${name}" already exists`, 'ConstraintError');
        }
        meta.indexes.set(name, {
          name,
          keyPath,
          unique: Boolean(indexOpts.unique),
        });
        return meta.indexes.get(name);
      },
    };
  }

  const factory = {
    open(name, version = 1) {
      openCalls += 1;
      if (config.throwOnOpen) {
        throw config.throwOnOpen;
      }
      const req = {
        result: null,
        error: null,
        transaction: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
        onblocked: null,
      };

      const runOpen = () => {
        if (config.failOpenAsync) {
          req.error = config.failOpenAsync;
          if (typeof req.onerror === 'function') {
            req.onerror({ target: req });
          }
          return;
        }

        const dbState = getOrCreateDbState(name);
        const handle = createDbHandle(dbState);
        req.result = handle;

        if (config.blockOpen) {
          if (typeof req.onblocked === 'function') {
            req.onblocked({ oldVersion: dbState.version, newVersion: version });
          }
          if (config.lateSuccessDelayMs > 0) {
            setTimeout(() => {
              if (typeof req.onsuccess === 'function') {
                req.onsuccess({ target: req });
              }
            }, config.lateSuccessDelayMs);
          }
          return;
        }

        let upgradeAborted = false;
        if (dbState.version < version) {
          const oldVersion = dbState.version;
          dbState.version = version;
          req.transaction = {
            objectStore(storeName) {
              const meta = dbState.stores.get(storeName);
              if (!meta) {
                throw new DOMException(`Store "${storeName}" not found`, 'NotFoundError');
              }
              return createUpgradeStoreProxy(meta);
            },
            abort() {
              upgradeAborted = true;
              dbState.version = oldVersion;
            },
          };
          if (typeof req.onupgradeneeded === 'function') {
            try {
              req.onupgradeneeded({
                target: req,
                oldVersion,
                newVersion: version,
              });
            } catch (err) {
              upgradeAborted = true;
              req.error = err;
            }
          }
        }

        if (upgradeAborted) {
          req.error = req.error || new Error('Upgrade aborted');
          if (typeof req.onerror === 'function') {
            req.onerror({ target: req });
          }
          return;
        }

        if (typeof req.onsuccess === 'function') {
          req.onsuccess({ target: req });
        }
      };

      queueMicrotask(runOpen);
      return req;
    },
    // Test inspection helpers
    _meta: {
      get openCalls() {
        return openCalls;
      },
      databases,
      config,
    },
  };

  return factory;
}

function createFakeLocalStorage(opts = {}) {
  const store = new Map();
  const cfg = {
    throwOnGet: opts.throwOnGet || null,
    throwOnSet: opts.throwOnSet || null,
  };

  return {
    getItem(key) {
      if (cfg.throwOnGet) throw cfg.throwOnGet;
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, value) {
      if (cfg.throwOnSet) throw cfg.throwOnSet;
      store.set(String(key), String(value));
    },
    removeItem(key) {
      store.delete(key);
    },
    clear() {
      store.clear();
    },
    _store: store,
    _config: cfg,
  };
}

function createFakeCanvasFactory({ useConvertToBlob = false } = {}) {
  const created = [];

  function createCanvas(width, height) {
    const record = {
      width,
      height,
      drawCalls: [],
      fillCalls: [],
      encodeCalls: [],
      imageSmoothingEnabled: false,
      imageSmoothingQuality: 'low',
    };

    const ctx = {
      imageSmoothingEnabled: false,
      imageSmoothingQuality: 'low',
      fillStyle: '',
      fillRect(x, y, w, h) {
        record.fillCalls.push({ x, y, w, h, fillStyle: this.fillStyle });
      },
      drawImage(img, x, y, w, h) {
        record.imageSmoothingEnabled = this.imageSmoothingEnabled;
        record.imageSmoothingQuality = this.imageSmoothingQuality;
        record.drawCalls.push({ img, x, y, w, h });
      },
    };

    const canvas = {
      get width() {
        return record.width;
      },
      set width(v) {
        record.width = v;
      },
      get height() {
        return record.height;
      },
      set height(v) {
        record.height = v;
      },
      getContext(type) {
        return type === '2d' ? ctx : null;
      },
    };

    if (useConvertToBlob) {
      canvas.convertToBlob = async ({ type, quality }) => {
        record.encodeCalls.push({ mime: type, quality });
        const payload = new TextEncoder().encode(
          `JPEG:${record.width}x${record.height}:q=${quality}`
        );
        return {
          type,
          async arrayBuffer() {
            return payload.buffer.slice(
              payload.byteOffset,
              payload.byteOffset + payload.byteLength
            );
          },
        };
      };
    } else {
      canvas.toDataURL = (mime, quality) => {
        record.encodeCalls.push({ mime, quality });
        const b64 = Buffer.from(
          `JPEG:${record.width}x${record.height}:q=${quality}`
        ).toString('base64');
        return `data:${mime};base64,${b64}`;
      };
    }

    created.push(record);
    return canvas;
  }

  return { createCanvas, created };
}

function makeClock(startMs = Date.parse('2026-12-01T10:00:00.000Z'), stepMs = 1000) {
  let current = startMs;
  return () => {
    const val = current;
    current += stepMs;
    return val;
  };
}

const SAMPLE_JPEG_URL = `data:image/jpeg;base64,${Buffer.from('fake-jpeg-bytes').toString('base64')}`;
const SAMPLE_PNG_URL = `data:image/png;base64,${Buffer.from('fake-png-bytes').toString('base64')}`;
const SAMPLE_SAFE_SVG_URL =
  'data:image/svg+xml;charset=utf-8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2210%22%20height%3D%2210%22%3E%3Ccircle%20cx%3D%225%22%20cy%3D%225%22%20r%3D%224%22%2F%3E%3C%2Fsvg%3E';

function makeValidSessionInput(bikeId, overrides = {}) {
  return {
    bikeId,
    bikeType: 'road_endurance',
    tag: 'before',
    label: 'Initial Fit',
    inseamCm: 82.5,
    facingRight: true,
    photoWidth: 960,
    photoHeight: 640,
    thumbnailDataUrl: SAMPLE_JPEG_URL,
    compareImageDataUrl: SAMPLE_JPEG_URL,
    landmarks: {
      wrist: { x: 0.72, y: 0.41, confidence: 0.91, source: 'ai' },
      elbow: { x: 0.61, y: 0.45, confidence: 0.89, source: 'ai' },
      shoulder: { x: 0.52, y: 0.28, confidence: 0.94, source: 'ai' },
      hip: { x: 0.35, y: 0.46, confidence: 0.92, source: 'ai' },
      knee: { x: 0.44, y: 0.67, confidence: 0.95, source: 'ai' },
      ankle: { x: 0.39, y: 0.88, confidence: 0.93, source: 'ai' },
    },
    aiMeta: { cameraSide: 'right', avgConfidence: 0.92, status: 'SNAPPED_HIGH' },
    metrics: { kneeFlex: 41.2, torso: 48.0, shoulder: 95.5, elbow: 18.2, hip: 101.4 },
    statuses: {
      kneeFlex: 'borderline',
      torso: 'optimal',
      shoulder: 'adjust',
      elbow: 'optimal',
      hip: 'optimal',
    },
    fitScore: 76,
    painRisks: ['knee_front', 'neck_shoulder'],
    reportedPains: ['knee_front'],
    recommendations: [
      {
        stepNumber: 1,
        area: 'Saddle Height',
        adjMm: 8,
        preventsIds: ['knee_front'],
      },
    ],
    measurementsMm: { saddleHeight: 715, saddleSetback: 55, barDrop: -15 },
    notes: 'Slight front knee tightness on climbs',
    ...overrides,
  };
}

function createBackendStorage(backendName, extraOpts = {}) {
  const ls = extraOpts.localStorage ?? createFakeLocalStorage();
  const clock = extraOpts.now ?? makeClock();
  if (backendName === 'indexeddb') {
    const idb = extraOpts.indexedDB ?? createFakeIndexedDB();
    const s = createStorage({
      indexedDB: idb,
      localStorage: ls,
      now: clock,
      ...extraOpts,
    });
    return { s, idb, ls };
  }
  const s = createStorage({
    indexedDB: null,
    localStorage: ls,
    now: clock,
    persistMemoryFallback: false,
    ...extraOpts,
  });
  return { s, idb: null, ls };
}

// =============================================================================
// 1. Module Exports & Constants
// =============================================================================

describe('1. Module exports & zero-side-effect constants', () => {
  it('exports required API surface and frozen schema constants', () => {
    assert.equal(typeof createStorage, 'function');
    assert.equal(typeof compressPhotoForStorage, 'function');
    assert.equal(storage, defaultStorage);
    assert.equal(DB_NAME, 'velofit_db');
    assert.equal(DB_VERSION, 1);
    assert.equal(PREFS_KEY, 'velofit_prefs_v1');
    assert.equal(PREFS_STORAGE_KEY, 'velofit_prefs_v1');
    assert.equal(MEMORY_FALLBACK_KEY, 'velofit_fallback_db_v1');
    assert.equal(BACKUP_APP, 'VeloFit');
    assert.equal(BACKUP_SCHEMA_VERSION, 1);
    assert.deepEqual(STORES, { BIKES: 'bikes', SESSIONS: 'sessions' });
    assert.deepEqual(INDEXES, {
      SESSIONS_BY_BIKE: 'by_bikeId',
      SESSIONS_BY_CREATED: 'by_createdAt',
    });
    assert.deepEqual(VALID_BIKE_TYPES, [
      'road_endurance',
      'road_race',
      'mtb_xc',
      'mtb_trail',
      'indoor_trainer',
    ]);
    assert.deepEqual(VALID_SESSION_TAGS, ['before', 'after', 'check']);
    assert.deepEqual(VALID_UNITS, ['metric', 'imperial']);
    assert.deepEqual(DEFAULT_PREFERENCES, {
      schemaVersion: 1,
      units: 'metric',
      activeBikeId: null,
      inseamCm: 82,
      shoulderCm: 42,
      timerSec: 10,
      audioBeep: true,
    });
    assert.ok(Object.isFrozen(DEFAULT_PREFERENCES));
    assert.ok(Object.isFrozen(STORES));
    assert.ok(Object.isFrozen(INDEXES));
  });
});

// =============================================================================
// 2. IndexedDB Initialization, Schema & Lifecycle
// =============================================================================

describe('2. IndexedDB initialization, schema & lifecycle', () => {
  it('creates velofit_db v1 with bikes/sessions stores and required indexes', async () => {
    const idb = createFakeIndexedDB();
    const ls = createFakeLocalStorage();
    const s = createStorage({ indexedDB: idb, localStorage: ls });

    const res = await s.init();
    assert.deepEqual(res, { backend: 'indexeddb' });
    assert.equal(idb._meta.openCalls, 1);

    const dbState = idb._meta.databases.get(DB_NAME);
    assert.ok(dbState, 'velofit_db should be created');
    assert.equal(dbState.version, 1);
    assert.ok(dbState.stores.has('bikes'));
    assert.equal(dbState.stores.get('bikes').keyPath, 'id');
    assert.ok(dbState.stores.has('sessions'));
    assert.equal(dbState.stores.get('sessions').keyPath, 'id');
    assert.ok(dbState.stores.get('sessions').indexes.has('by_bikeId'));
    assert.equal(dbState.stores.get('sessions').indexes.get('by_bikeId').keyPath, 'bikeId');
    assert.ok(dbState.stores.get('sessions').indexes.has('by_createdAt'));
    assert.equal(dbState.stores.get('sessions').indexes.get('by_createdAt').keyPath, 'createdAt');
  });

  it('coalesces concurrent init() + CRUD calls into a single indexedDB.open()', async () => {
    const idb = createFakeIndexedDB();
    const ls = createFakeLocalStorage();
    const s = createStorage({ indexedDB: idb, localStorage: ls });

    const [r1, r2, bikes] = await Promise.all([s.init(), s.init(), s.listBikes()]);
    assert.deepEqual(r1, { backend: 'indexeddb' });
    assert.deepEqual(r2, { backend: 'indexeddb' });
    assert.deepEqual(bikes, []);
    assert.equal(idb._meta.openCalls, 1);

    // Subsequent init() also reuses existing handle
    const r3 = await s.init();
    assert.deepEqual(r3, { backend: 'indexeddb' });
    assert.equal(idb._meta.openCalls, 1);
  });

  it('auto-initializes on first CRUD call and persists across instance reload', async () => {
    const idb = createFakeIndexedDB();
    const ls = createFakeLocalStorage();

    const s1 = createStorage({ indexedDB: idb, localStorage: ls, now: makeClock() });
    const bike = await s1.saveBike({ name: 'Canyon Endurace', bikeType: 'road_endurance', inseamCm: 83 });
    const sess = await s1.saveSession(makeValidSessionInput(bike.id));
    s1.savePreferences({ units: 'imperial', activeBikeId: bike.id, inseamCm: 83 });
    s1.close();

    // New storage instance simulating page reload
    const s2 = createStorage({ indexedDB: idb, localStorage: ls });
    const initRes = await s2.init();
    assert.deepEqual(initRes, { backend: 'indexeddb' });

    const reloadedBikes = await s2.listBikes();
    const reloadedSessions = await s2.listSessions(bike.id);
    const reloadedPrefs = s2.getPreferences();

    assert.equal(reloadedBikes.length, 1);
    assert.equal(reloadedBikes[0].name, 'Canyon Endurace');
    assert.equal(reloadedSessions.length, 1);
    assert.equal(reloadedSessions[0].id, sess.id);
    assert.equal(reloadedPrefs.units, 'imperial');
    assert.equal(reloadedPrefs.activeBikeId, bike.id);
    assert.equal(reloadedPrefs.inseamCm, 83);
  });

  it('handles onupgradeneeded idempotently when stores/indexes already exist', async () => {
    const idb = createFakeIndexedDB();
    const ls = createFakeLocalStorage();
    const s1 = createStorage({ indexedDB: idb, localStorage: ls, dbVersion: 1 });
    await s1.init();
    s1.close();

    // Opening with higher dbVersion triggers onupgradeneeded when stores already exist
    const s2 = createStorage({ indexedDB: idb, localStorage: ls, dbVersion: 2 });
    const res = await s2.init();
    assert.deepEqual(res, { backend: 'indexeddb' });
  });

  it('closes handle on onversionchange / onclose and transparently re-opens on next op', async () => {
    const idb = createFakeIndexedDB();
    const ls = createFakeLocalStorage();
    const s = createStorage({ indexedDB: idb, localStorage: ls });

    await s.init();
    const firstHandle = idb._meta.config.activeHandles[0];
    assert.equal(firstHandle.isClosed, false);

    // Simulate another tab triggering versionchange
    firstHandle.triggerVersionChange();
    assert.equal(firstHandle.isClosed, true);

    const bike = await s.saveBike({ name: 'Reopened Bike', bikeType: 'mtb_xc' });
    assert.equal(bike.name, 'Reopened Bike');
    assert.equal(idb._meta.openCalls, 2);

    // Simulate Safari background onclose
    const secondHandle = idb._meta.config.activeHandles[1];
    secondHandle.triggerClose();

    const fetched = await s.getBike(bike.id);
    assert.equal(fetched.id, bike.id);
    assert.equal(idb._meta.openCalls, 3);
  });

  it('retries once on mid-flight InvalidStateError (closing handle)', async () => {
    const idb = createFakeIndexedDB();
    const ls = createFakeLocalStorage();
    const s = createStorage({ indexedDB: idb, localStorage: ls });

    await s.init();
    const closingErr = new Error('Database connection is closing');
    closingErr.name = 'InvalidStateError';
    idb._meta.config.failNextTxWith = closingErr;

    const bike = await s.saveBike({ name: 'Retry Bike', bikeType: 'road_race' });
    assert.equal(bike.name, 'Retry Bike');
    assert.equal(idb._meta.openCalls, 2);
  });

  it('falls back to memory when onblocked times out and closes late-arriving handle', async () => {
    const idb = createFakeIndexedDB({ blockOpen: true, lateSuccessDelayMs: 60 });
    const ls = createFakeLocalStorage();
    const s = createStorage({
      indexedDB: idb,
      localStorage: ls,
      openTimeoutMs: 25,
      persistMemoryFallback: false,
    });

    const res = await s.init();
    assert.deepEqual(res, { backend: 'memory' });

    // Wait for late onsuccess to fire and verify handle is closed to avoid leaks
    await new Promise((r) => setTimeout(r, 90));
    assert.equal(idb._meta.config.closedHandles, 1);
  });
});

// =============================================================================
// 3. Graceful IDB Fallback & Memory Mirror
// =============================================================================

describe('3. Graceful IDB fallback & memory mirror', () => {
  it('falls back to memory when indexedDB is null/undefined', async () => {
    const s = createStorage({
      indexedDB: null,
      localStorage: createFakeLocalStorage(),
      persistMemoryFallback: false,
    });
    const res = await s.init();
    assert.deepEqual(res, { backend: 'memory' });

    const b = await s.saveBike({ name: 'Fallback Bike', bikeType: 'mtb_trail' });
    assert.equal((await s.getBike(b.id)).name, 'Fallback Bike');
  });

  it('falls back to memory when indexedDB.open throws synchronously (SecurityError)', async () => {
    const secErr = new Error('Private browsing blocked');
    secErr.name = 'SecurityError';
    const idb = createFakeIndexedDB({ throwOnOpen: secErr });
    const s = createStorage({
      indexedDB: idb,
      localStorage: createFakeLocalStorage(),
      persistMemoryFallback: false,
    });

    const res = await s.init();
    assert.deepEqual(res, { backend: 'memory' });
  });

  it('falls back to memory when indexedDB.open fires async onerror', async () => {
    const idb = createFakeIndexedDB({ failOpenAsync: new Error('Open failed') });
    const s = createStorage({
      indexedDB: idb,
      localStorage: createFakeLocalStorage(),
      persistMemoryFallback: false,
    });

    const res = await s.init();
    assert.deepEqual(res, { backend: 'memory' });
  });

  it('falls back to memory when onupgradeneeded throws', async () => {
    const idb = createFakeIndexedDB({ failUpgrade: new Error('Upgrade error') });
    const s = createStorage({
      indexedDB: idb,
      localStorage: createFakeLocalStorage(),
      persistMemoryFallback: false,
    });

    const res = await s.init();
    assert.deepEqual(res, { backend: 'memory' });
  });

  it('persists memory fallback via localStorage mirror across instances while reporting backend: memory', async () => {
    const sharedLs = createFakeLocalStorage();
    const s1 = createStorage({
      indexedDB: null,
      localStorage: sharedLs,
      persistMemoryFallback: true,
    });

    assert.deepEqual(await s1.init(), { backend: 'memory' });
    const bike = await s1.saveBike({ name: 'Mirrored Gravel', bikeType: 'road_endurance' });
    const sess = await s1.saveSession(makeValidSessionInput(bike.id));

    // New instance hydrates from localStorage mirror
    const s2 = createStorage({
      indexedDB: null,
      localStorage: sharedLs,
      persistMemoryFallback: true,
    });
    assert.deepEqual(await s2.init(), { backend: 'memory' });
    const stats = await s2.getStorageStats();
    assert.equal(stats.backend, 'memory');
    assert.equal(stats.bikeCount, 1);
    assert.equal(stats.sessionCount, 1);
    assert.equal((await s2.getBike(bike.id)).name, 'Mirrored Gravel');
    assert.equal((await s2.getSession(sess.id)).id, sess.id);
  });

  it('continues cleanly in memory when localStorage throws QuotaExceededError or contains corrupt JSON', async () => {
    const ls = createFakeLocalStorage();
    ls._store.set(MEMORY_FALLBACK_KEY, '{corrupted json!!!');
    const quotaErr = new Error('Quota exceeded');
    quotaErr.name = 'QuotaExceededError';
    ls._config.throwOnSet = quotaErr;

    const s = createStorage({
      indexedDB: null,
      localStorage: ls,
      persistMemoryFallback: true,
    });

    assert.deepEqual(await s.init(), { backend: 'memory' });
    const bike = await s.saveBike({ name: 'Pure RAM Bike', bikeType: 'road_race' });
    assert.equal((await s.getBike(bike.id)).name, 'Pure RAM Bike');
  });
});

// =============================================================================
// 4. Preferences (velofit_prefs_v1) & Canonical cm
// =============================================================================

describe('4. Preferences (velofit_prefs_v1) & canonical cm', () => {
  it('returns exact default schema when empty, missing, throwing, or corrupted', () => {
    const s1 = createStorage({ indexedDB: null, localStorage: null });
    assert.deepEqual(s1.getPreferences(), DEFAULT_PREFERENCES);

    const corruptLs = createFakeLocalStorage();
    corruptLs._store.set(PREFS_KEY, 'not-valid-json{{{');
    const s2 = createStorage({ indexedDB: null, localStorage: corruptLs });
    assert.deepEqual(s2.getPreferences(), DEFAULT_PREFERENCES);

    const throwingLs = createFakeLocalStorage({
      throwOnGet: new Error('SecurityError'),
      throwOnSet: new Error('SecurityError'),
    });
    const s3 = createStorage({ indexedDB: null, localStorage: throwingLs });
    assert.deepEqual(s3.getPreferences(), DEFAULT_PREFERENCES);

    // savePreferences still updates in-memory prefsCache without throwing
    const updated = s3.savePreferences({ units: 'imperial', inseamCm: 85 });
    assert.equal(updated.units, 'imperial');
    assert.equal(updated.inseamCm, 85);
    assert.equal(s3.getPreferences().units, 'imperial');
  });

  it('persists canonical cm values across reload and sanitizes invalid/polluting fields', () => {
    const ls = createFakeLocalStorage();
    const s1 = createStorage({ indexedDB: null, localStorage: ls });

    const saved = s1.savePreferences({
      units: 'imperial',
      inseamCm: 84.5,
      shoulderCm: 43.2,
      timerSec: 15,
      audioBeep: false,
      activeBikeId: '  bike_42  ',
      extraUnknownKey: 'ignored',
    });

    assert.deepEqual(saved, {
      schemaVersion: 1,
      units: 'imperial',
      activeBikeId: 'bike_42',
      inseamCm: 84.5,
      shoulderCm: 43.2,
      timerSec: 15,
      audioBeep: false,
    });
    assert.equal('extraUnknownKey' in saved, false);

    // Invalid partial values are ignored while valid fields remain intact
    const afterInvalid = s1.savePreferences({
      units: 'furlongs',
      inseamCm: -10,
      shoulderCm: NaN,
      timerSec: 0,
      audioBeep: 'yes',
      activeBikeId: 12345,
    });
    assert.deepEqual(afterInvalid, saved);

    // Clearing activeBikeId via empty string or null works
    assert.equal(s1.savePreferences({ activeBikeId: '' }).activeBikeId, null);

    // Mutating returned object does not corrupt internal cache
    const copy = s1.getPreferences();
    copy.units = 'metric';
    copy.inseamCm = 999;
    assert.equal(s1.getPreferences().units, 'imperial');
    assert.equal(s1.getPreferences().inseamCm, 84.5);

    // Reload reads exact canonical cm values from localStorage
    const s2 = createStorage({ indexedDB: null, localStorage: ls });
    assert.equal(s2.getPreferences().units, 'imperial');
    assert.equal(s2.getPreferences().inseamCm, 84.5);
    assert.equal(s2.getPreferences().shoulderCm, 43.2);
  });
});

// =============================================================================
// 5 & 6. Bikes CRUD & Cascade Delete (Parameterized over BOTH backends)
// =============================================================================

for (const backendName of ['indexeddb', 'memory']) {
  describe(`5. Bikes CRUD (${backendName} backend)`, () => {
    it('creates, updates, retrieves, orders deterministically, and defensively clones bikes', async () => {
      const { s } = createBackendStorage(backendName);

      const input = {
        name: '  Trek Domane SL6  ',
        bikeType: 'road_endurance',
        setupSpecsMm: { saddleHeight: 720, barDrop: -25, omitted: null },
      };
      const b1 = await s.saveBike(input);
      assert.ok(b1.id.startsWith('bike_'));
      assert.equal(b1.name, 'Trek Domane SL6');
      assert.equal(b1.bikeType, 'road_endurance');
      assert.equal(b1.inseamCm, null);
      assert.equal(b1.notes, '');
      assert.deepEqual(b1.setupSpecsMm, { saddleHeight: 720, barDrop: -25 });

      // Mutating caller input or returned object must not affect stored record
      input.name = 'MUTATED';
      input.setupSpecsMm.saddleHeight = 999;
      b1.setupSpecsMm.barDrop = 500;

      const fetched = await s.getBike(b1.id);
      assert.equal(fetched.name, 'Trek Domane SL6');
      assert.deepEqual(fetched.setupSpecsMm, { saddleHeight: 720, barDrop: -25 });

      // Update preserves original createdAt and advances updatedAt
      const b1Updated = await s.saveBike({
        id: b1.id,
        name: 'Trek Domane SL6 (Updated)',
        bikeType: 'road_race',
        inseamCm: 83.5,
        notes: 'Lowered stem 10 mm',
        setupSpecsMm: { saddleHeight: 725, barDrop: 0 },
      });
      assert.equal(b1Updated.createdAt, b1.createdAt);
      assert.notEqual(b1Updated.updatedAt, b1.updatedAt);
      assert.equal(b1Updated.inseamCm, 83.5);
      assert.equal(b1Updated.setupSpecsMm.barDrop, 0);

      // Deterministic ordering: updatedAt desc -> createdAt desc -> id asc
      const sameTs = '2026-12-02T12:00:00.000Z';
      await s.saveBike({ id: 'bike_b', name: 'MTB B', bikeType: 'mtb_xc', createdAt: sameTs, updatedAt: sameTs });
      await s.saveBike({ id: 'bike_a', name: 'MTB A', bikeType: 'mtb_trail', createdAt: sameTs, updatedAt: sameTs });

      const listed = await s.listBikes();
      assert.deepEqual(
        listed.map((b) => b.id),
        ['bike_a', 'bike_b', b1.id]
      );

      // Lookup edge cases
      assert.equal(await s.getBike('nonexistent'), null);
      assert.equal(await s.getBike(''), null);
      assert.equal(await s.getBike(null), null);
    });

    it('rejects invalid bike inputs', async () => {
      const { s } = createBackendStorage(backendName);

      await assert.rejects(() => s.saveBike(null), /plain object/i);
      await assert.rejects(() => s.saveBike({ name: '   ', bikeType: 'road_endurance' }), /name/i);
      await assert.rejects(() => s.saveBike({ name: 'X', bikeType: 'gravel_invalid' }), /bikeType/i);
      await assert.rejects(() => s.saveBike({ name: 'X', bikeType: 'road_race', inseamCm: 0 }), /inseamCm/i);
      await assert.rejects(() => s.saveBike({ name: 'X', bikeType: 'road_race', inseamCm: NaN }), /inseamCm/i);
      await assert.rejects(
        () => s.saveBike({ name: 'X', bikeType: 'road_race', setupSpecsMm: { barDrop: Infinity } }),
        /setupSpecsMm/i
      );
      await assert.rejects(
        () => s.saveBike({ name: 'X', bikeType: 'road_race', createdAt: 'not-a-date' }),
        /createdAt/i
      );
    });
  });

  describe(`6. Cascade deleteBike (${backendName} backend)`, () => {
    it('deletes bike + all its sessions, leaves other bikes untouched, and cleans up activeBikeId', async () => {
      const { s } = createBackendStorage(backendName);

      const b1 = await s.saveBike({ name: 'Bike 1', bikeType: 'road_endurance' });
      const b2 = await s.saveBike({ name: 'Bike 2', bikeType: 'mtb_xc' });

      await s.saveSession(makeValidSessionInput(b1.id, { tag: 'before' }));
      await s.saveSession(makeValidSessionInput(b1.id, { tag: 'after' }));
      const b2Sess = await s.saveSession(makeValidSessionInput(b2.id, { bikeType: 'mtb_xc' }));

      s.savePreferences({ activeBikeId: b1.id });
      assert.equal(s.getPreferences().activeBikeId, b1.id);

      const delRes = await s.deleteBike(b1.id);
      assert.deepEqual(delRes, { deleted: true, deletedSessions: 2 });

      assert.equal(await s.getBike(b1.id), null);
      assert.deepEqual(await s.listSessions(b1.id), []);
      assert.equal(s.getPreferences().activeBikeId, null);

      // Bike 2 and its session remain intact
      assert.equal((await s.getBike(b2.id)).id, b2.id);
      const b2Sessions = await s.listSessions(b2.id);
      assert.equal(b2Sessions.length, 1);
      assert.equal(b2Sessions[0].id, b2Sess.id);

      // Deleting another bike does NOT clear unrelated activeBikeId
      s.savePreferences({ activeBikeId: b2.id });
      const missingRes = await s.deleteBike('bike_does_not_exist');
      assert.deepEqual(missingRes, { deleted: false, deletedSessions: 0 });
      assert.equal(s.getPreferences().activeBikeId, b2.id);

      // Invalid/empty id is safe and idempotent
      assert.deepEqual(await s.deleteBike(''), { deleted: false, deletedSessions: 0 });
      assert.deepEqual(await s.deleteBike(null), { deleted: false, deletedSessions: 0 });
    });
  });
}

describe('6b. Cascade deleteBike with cursor-only IDB index fallback', () => {
  it('cascades cleanly when index only implements openCursor (no getAllKeys)', async () => {
    const idb = createFakeIndexedDB({ cursorOnlyIndex: true });
    const s = createStorage({ indexedDB: idb, localStorage: createFakeLocalStorage() });

    const bike = await s.saveBike({ name: 'Cursor Bike', bikeType: 'road_race' });
    await s.saveSession(makeValidSessionInput(bike.id));
    await s.saveSession(makeValidSessionInput(bike.id));

    const res = await s.deleteBike(bike.id);
    assert.deepEqual(res, { deleted: true, deletedSessions: 2 });
    assert.deepEqual(await s.listSessions(bike.id), []);
  });
});

// =============================================================================
// 7. Sessions CRUD (Parameterized over BOTH backends)
// =============================================================================

for (const backendName of ['indexeddb', 'memory']) {
  describe(`7. Sessions CRUD (${backendName} backend)`, () => {
    it('creates, preserves all fields, filters by bikeId, sorts newest-first, updates, deletes, and clones defensively', async () => {
      const { s } = createBackendStorage(backendName);
      const b1 = await s.saveBike({ name: 'Road', bikeType: 'road_endurance' });
      const b2 = await s.saveBike({ name: 'MTB', bikeType: 'mtb_trail' });

      const rawInput = makeValidSessionInput(b1.id, {
        thumbnailDataUrl: SAMPLE_SAFE_SVG_URL,
        compareImageDataUrl: SAMPLE_PNG_URL,
      });
      const s1 = await s.saveSession(rawInput);
      assert.ok(s1.id.startsWith('sess_'));
      assert.equal(s1.bikeId, b1.id);
      assert.equal(s1.fitScore, 76);
      assert.equal(s1.measurementsMm.barDrop, -15);
      assert.equal(s1.thumbnailDataUrl, SAMPLE_SAFE_SVG_URL);
      assert.equal(s1.compareImageDataUrl, SAMPLE_PNG_URL);

      // Defensive cloning
      rawInput.painRisks.push('low_back');
      s1.metrics.kneeFlex = 999;
      const fetched = await s.getSession(s1.id);
      assert.deepEqual(fetched.painRisks, ['knee_front', 'neck_shoulder']);
      assert.equal(fetched.metrics.kneeFlex, 41.2);

      // Update without explicit createdAt preserves original createdAt
      const s1Updated = await s.saveSession({
        id: s1.id,
        bikeId: b1.id,
        bikeType: 'road_endurance',
        notes: 'Updated note',
      });
      assert.equal(s1Updated.createdAt, s1.createdAt);
      assert.equal(s1Updated.tag, 'check');
      assert.equal(s1Updated.notes, 'Updated note');

      // Deterministic newest-first ordering with id tie-breaker
      const tieTs = '2026-12-02T15:00:00.000Z';
      await s.saveSession({ id: 'sess_z', bikeId: b1.id, bikeType: 'road_endurance', createdAt: tieTs });
      await s.saveSession({ id: 'sess_a', bikeId: b1.id, bikeType: 'road_endurance', createdAt: tieTs });
      await s.saveSession({ id: 'sess_b2', bikeId: b2.id, bikeType: 'mtb_trail', createdAt: '2026-12-03T00:00:00.000Z' });

      const all = await s.listSessions();
      assert.deepEqual(
        all.map((x) => x.id),
        ['sess_b2', 'sess_a', 'sess_z', s1.id]
      );

      const onlyB1 = await s.listSessions(b1.id);
      assert.deepEqual(
        onlyB1.map((x) => x.id),
        ['sess_a', 'sess_z', s1.id]
      );

      // Delete session & idempotency
      assert.deepEqual(await s.deleteSession('sess_z'), { deleted: true });
      assert.deepEqual(await s.deleteSession('sess_z'), { deleted: false });
      assert.deepEqual(await s.deleteSession(''), { deleted: false });
      assert.equal(await s.getSession('sess_z'), null);
      assert.equal(await s.getSession(null), null);
    });

    it('rejects invalid session fields and unsafe photo URLs', async () => {
      const { s } = createBackendStorage(backendName);

      await assert.rejects(() => s.saveSession({ bikeType: 'road_endurance' }), /bikeId/i);
      await assert.rejects(() => s.saveSession({ bikeId: 'b1', bikeType: 'invalid' }), /bikeType/i);
      await assert.rejects(() => s.saveSession({ bikeId: 'b1', bikeType: 'road_race', tag: 'bad' }), /tag/i);
      await assert.rejects(() => s.saveSession({ bikeId: 'b1', bikeType: 'road_race', createdAt: 'nope' }), /createdAt/i);
      await assert.rejects(() => s.saveSession({ bikeId: 'b1', bikeType: 'road_race', fitScore: 105 }), /fitScore/i);
      await assert.rejects(
        () => s.saveSession({ bikeId: 'b1', bikeType: 'road_race', thumbnailDataUrl: 'javascript:alert(1)' }),
        /thumbnailDataUrl/i
      );
      await assert.rejects(
        () => s.saveSession({ bikeId: 'b1', bikeType: 'road_race', compareImageDataUrl: 'https://evil.test/a.jpg' }),
        /compareImageDataUrl/i
      );
      await assert.rejects(
        () =>
          s.saveSession({
            bikeId: 'b1',
            bikeType: 'road_race',
            thumbnailDataUrl: 'data:image/svg+xml,<svg onload=alert(1)></svg>',
          }),
        /thumbnailDataUrl/i
      );
    });
  });
}

// =============================================================================
// 8. Photo Compression (compressPhotoForStorage)
// =============================================================================

describe('8. Photo compression (compressPhotoForStorage)', () => {
  it('downscales landscape 4032x3024 -> 960x720 (q=0.78) & 320x240 (q=0.70)', async () => {
    const { createCanvas, created } = createFakeCanvasFactory();
    const s = createStorage({ indexedDB: null, localStorage: null, createCanvas });

    const result = await s.compressPhotoForStorage({ width: 4032, height: 3024 });
    assert.equal(result.photoWidth, 960);
    assert.equal(result.photoHeight, 720);
    assert.ok(result.compareImageDataUrl.startsWith('data:image/jpeg;base64,'));
    assert.ok(result.thumbnailDataUrl.startsWith('data:image/jpeg;base64,'));

    assert.equal(created.length, 2);
    assert.equal(created[0].width, 960);
    assert.equal(created[0].height, 720);
    assert.deepEqual(created[0].encodeCalls, [{ mime: 'image/jpeg', quality: 0.78 }]);
    assert.equal(created[1].width, 320);
    assert.equal(created[1].height, 240);
    assert.deepEqual(created[1].encodeCalls, [{ mime: 'image/jpeg', quality: 0.70 }]);
  });

  it('preserves portrait aspect ratio (3024x4032 -> 720x960 & 240x320) without squashing', async () => {
    const { createCanvas, created } = createFakeCanvasFactory();
    const res = await compressPhotoForStorage(
      { naturalWidth: 3024, naturalHeight: 4032, complete: true },
      { createCanvas }
    );
    assert.equal(res.photoWidth, 720);
    assert.equal(res.photoHeight, 960);
    assert.equal(created[0].width, 720);
    assert.equal(created[0].height, 960);
    assert.equal(created[1].width, 240);
    assert.equal(created[1].height, 320);
  });

  it('never upscales small (640x480) or tiny (200x150) images and clamps extreme aspect (3000x1)', async () => {
    const f1 = createFakeCanvasFactory();
    const small = await compressPhotoForStorage({ width: 640, height: 480 }, { createCanvas: f1.createCanvas });
    assert.equal(small.photoWidth, 640);
    assert.equal(small.photoHeight, 480);
    assert.equal(f1.created[1].width, 320);
    assert.equal(f1.created[1].height, 240);

    const f2 = createFakeCanvasFactory();
    const tiny = await compressPhotoForStorage({ width: 200, height: 150 }, { createCanvas: f2.createCanvas });
    assert.equal(tiny.photoWidth, 200);
    assert.equal(tiny.photoHeight, 150);
    assert.equal(f2.created[1].width, 200);
    assert.equal(f2.created[1].height, 150);

    const f3 = createFakeCanvasFactory();
    const extreme = await compressPhotoForStorage({ width: 3000, height: 1 }, { createCanvas: f3.createCanvas });
    assert.equal(extreme.photoWidth, 960);
    assert.equal(extreme.photoHeight, 1);
    assert.equal(f3.created[1].width, 320);
    assert.equal(f3.created[1].height, 1);
  });

  it('supports string URL, Blob (via loadImage), video element dimensions, and convertToBlob canvases', async () => {
    const f1 = createFakeCanvasFactory({ useConvertToBlob: true });
    const loadImage = async (src) => {
      if (typeof src === 'string') return { naturalWidth: 1920, naturalHeight: 1080, complete: true };
      return { videoWidth: 1280, videoHeight: 720 };
    };

    const r1 = await compressPhotoForStorage('data:image/png;base64,AAAA', {
      createCanvas: f1.createCanvas,
      loadImage,
    });
    assert.equal(r1.photoWidth, 960);
    assert.equal(r1.photoHeight, 540);
    assert.ok(r1.compareImageDataUrl.startsWith('data:image/jpeg;base64,'));

    const blob = new Blob(['fake'], { type: 'image/jpeg' });
    const r2 = await compressPhotoForStorage(blob, {
      createCanvas: f1.createCanvas,
      loadImage,
    });
    assert.equal(r2.photoWidth, 960);
    assert.equal(r2.photoHeight, 540);
  });

  it('rejects invalid sources, zero/negative/non-finite dimensions, incomplete images, and missing Canvas API', async () => {
    const { createCanvas } = createFakeCanvasFactory();

    await assert.rejects(() => compressPhotoForStorage(null, { createCanvas }), /Invalid image/i);
    await assert.rejects(() => compressPhotoForStorage(undefined, { createCanvas }), /Invalid image/i);
    await assert.rejects(() => compressPhotoForStorage('   ', { createCanvas }), /empty string/i);
    await assert.rejects(() => compressPhotoForStorage({ width: 0, height: 100 }, { createCanvas }), /dimensions/i);
    await assert.rejects(() => compressPhotoForStorage({ naturalWidth: 0, naturalHeight: 0 }, { createCanvas }), /dimensions/i);
    await assert.rejects(() => compressPhotoForStorage({ width: -10, height: 200 }, { createCanvas }), /dimensions/i);
    await assert.rejects(() => compressPhotoForStorage({ width: NaN, height: 100 }, { createCanvas }), /dimensions/i);
    await assert.rejects(() => compressPhotoForStorage({ width: Infinity, height: 100 }, { createCanvas }), /dimensions/i);
    await assert.rejects(
      () => compressPhotoForStorage({ complete: false, naturalWidth: 100, naturalHeight: 100 }, { createCanvas }),
      /not completely loaded/i
    );
    // In Node without document/OffscreenCanvas and without createCanvas injection
    await assert.rejects(() => compressPhotoForStorage({ width: 100, height: 100 }), /Canvas API unavailable/i);
  });
});

// =============================================================================
// 9. Storage Stats (getStorageStats)
// =============================================================================

describe('9. Storage stats (getStorageStats)', () => {
  it('computes accurate deterministic UTF-8 byte totals and monotonic counts', async () => {
    const { s } = createBackendStorage('indexeddb');

    const emptyStats = await s.getStorageStats();
    assert.equal(emptyStats.bikeCount, 0);
    assert.equal(emptyStats.sessionCount, 0);
    assert.equal(emptyStats.backend, 'indexeddb');
    assert.equal(
      emptyStats.estimatedBytes,
      new TextEncoder().encode(JSON.stringify(s.getPreferences())).byteLength
    );

    const bike = await s.saveBike({
      name: 'Vélo Équipe 🚴 35°',
      bikeType: 'road_endurance',
    });
    const afterBike = await s.getStorageStats();
    assert.equal(afterBike.bikeCount, 1);
    assert.equal(afterBike.sessionCount, 0);
    assert.ok(afterBike.estimatedBytes > emptyStats.estimatedBytes);

    const sess = await s.saveSession(makeValidSessionInput(bike.id));
    const afterSess = await s.getStorageStats();
    assert.equal(afterSess.bikeCount, 1);
    assert.equal(afterSess.sessionCount, 1);
    const expectedTotal =
      new TextEncoder().encode(JSON.stringify(s.getPreferences())).byteLength +
      new TextEncoder().encode(JSON.stringify(bike)).byteLength +
      new TextEncoder().encode(JSON.stringify(sess)).byteLength;
    assert.equal(afterSess.estimatedBytes, expectedTotal);

    await s.deleteBike(bike.id);
    const afterDel = await s.getStorageStats();
    assert.equal(afterDel.bikeCount, 0);
    assert.equal(afterDel.sessionCount, 0);
    assert.equal(afterDel.estimatedBytes, emptyStats.estimatedBytes);
  });
});

// =============================================================================
// 10. Backup Export & Import Roundtrip (BOTH backends)
// =============================================================================

for (const backendName of ['indexeddb', 'memory']) {
  describe(`10. Backup export & import roundtrip (${backendName} backend)`, () => {
    it('exports exact schema and roundtrips cleanly in replace and merge modes', async () => {
      const { s } = createBackendStorage(backendName);

      const b1 = await s.saveBike({ id: 'bike_1', name: 'Endurace', bikeType: 'road_endurance', inseamCm: 83 });
      const s1 = await s.saveSession(
        makeValidSessionInput(b1.id, { id: 'sess_1', createdAt: '2026-12-01T10:00:00.000Z' })
      );
      s.savePreferences({ units: 'imperial', activeBikeId: b1.id, inseamCm: 83 });

      const exported = await s.exportBackup();
      assert.equal(exported.schemaVersion, 1);
      assert.equal(exported.app, 'VeloFit');
      assert.ok(!Number.isNaN(Date.parse(exported.exportedAt)));
      assert.equal(exported.bikes.length, 1);
      assert.equal(exported.sessions.length, 1);
      assert.equal(exported.preferences.units, 'imperial');

      // Import JSON string into a fresh storage instance using replace mode
      const { s: target } = createBackendStorage(backendName);
      await target.saveBike({ id: 'bike_old', name: 'Old Bike', bikeType: 'mtb_xc' });
      target.savePreferences({ activeBikeId: 'bike_old' });

      const replaceRes = await target.importBackup(JSON.stringify(exported), { mode: 'replace' });
      assert.deepEqual(replaceRes, { bikesImported: 1, sessionsImported: 1 });
      assert.equal(await target.getBike('bike_old'), null);
      assert.equal((await target.getBike('bike_1')).name, 'Endurace');
      assert.equal((await target.getSession('sess_1')).fitScore, s1.fitScore);
      assert.equal(target.getPreferences().activeBikeId, 'bike_1');
      assert.equal(target.getPreferences().units, 'imperial');

      // Merge mode (default when options omitted) preserves existing bikes & accepts session targeting existing bike
      const mergePayload = {
        schemaVersion: 1,
        app: 'VeloFit',
        exportedAt: '2026-12-02T12:00:00.000Z',
        bikes: [{ id: 'bike_2', name: 'Trail MTB', bikeType: 'mtb_trail' }],
        sessions: [
          makeValidSessionInput('bike_1', {
            id: 'sess_2',
            tag: 'after',
            fitScore: 93,
            createdAt: '2026-12-02T11:00:00.000Z',
          }),
        ],
      };

      const mergeRes = await target.importBackup(mergePayload);
      assert.deepEqual(mergeRes, { bikesImported: 1, sessionsImported: 1 });
      assert.equal((await target.listBikes()).length, 2);
      assert.equal((await target.listSessions('bike_1')).length, 2);

      // Replace mode without preferences clears stale activeBikeId if removed
      const emptyReplace = {
        schemaVersion: 1,
        app: 'VeloFit',
        bikes: [{ id: 'bike_only', name: 'Only Bike', bikeType: 'road_race' }],
        sessions: [],
      };
      await target.importBackup(emptyReplace, { mode: 'replace' });
      assert.equal(target.getPreferences().activeBikeId, null);
    });
  });
}

// =============================================================================
// 11. Malformed Payloads, Orphan Sessions, QuotaExceededError & Atomic Rollback
// =============================================================================

describe('11. Malformed payloads, orphan sessions, QuotaExceededError & atomic rollback', () => {
  async function seedBaseline() {
    const idb = createFakeIndexedDB();
    const ls = createFakeLocalStorage();
    const s = createStorage({ indexedDB: idb, localStorage: ls, now: makeClock() });
    const bike = await s.saveBike({ id: 'bike_base', name: 'Baseline Bike', bikeType: 'road_endurance' });
    const sess = await s.saveSession(
      makeValidSessionInput(bike.id, { id: 'sess_base', createdAt: '2026-12-01T10:00:00.000Z' })
    );
    s.savePreferences({ units: 'metric', activeBikeId: bike.id, inseamCm: 81 });
    return { s, idb, ls, bike, sess };
  }

  async function assertBaselineIntact(s, bike, sess) {
    const bikes = await s.listBikes();
    const sessions = await s.listSessions();
    const prefs = s.getPreferences();
    assert.equal(bikes.length, 1);
    assert.equal(bikes[0].id, bike.id);
    assert.equal(bikes[0].name, 'Baseline Bike');
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].id, sess.id);
    assert.equal(prefs.activeBikeId, bike.id);
    assert.equal(prefs.inseamCm, 81);
  }

  it('rejects malformed payloads, bad modes, invalid records, and orphan sessions without mutating DB', async () => {
    const { s, bike, sess } = await seedBaseline();
    const validBase = await s.exportBackup();

    const invalidCases = [
      // Invalid modes
      [validBase, { mode: 'overwrite' }],
      [validBase, { mode: '' }],
      [validBase, { mode: null }],
      [validBase, { mode: 123 }],
      // Malformed JSON / root types
      ['{bad json', { mode: 'replace' }],
      ['   ', { mode: 'replace' }],
      [null, { mode: 'replace' }],
      [42, { mode: 'replace' }],
      [[], { mode: 'replace' }],
      // Wrong header / version / arrays
      [{ ...validBase, app: 'OtherApp' }, { mode: 'replace' }],
      [{ ...validBase, schemaVersion: 2 }, { mode: 'replace' }],
      [{ ...validBase, schemaVersion: '1' }, { mode: 'replace' }],
      [{ ...validBase, exportedAt: 'not-a-date' }, { mode: 'replace' }],
      [{ ...validBase, bikes: 'nope' }, { mode: 'replace' }],
      [{ ...validBase, sessions: null }, { mode: 'replace' }],
      // Invalid bikes & duplicate bike IDs
      [{ ...validBase, bikes: [{ id: 'b2', name: '', bikeType: 'road_race' }], sessions: [] }, { mode: 'replace' }],
      [{ ...validBase, bikes: [{ name: 'No ID', bikeType: 'road_race' }], sessions: [] }, { mode: 'replace' }],
      [
        {
          ...validBase,
          bikes: [
            { id: 'dup', name: 'A', bikeType: 'road_race' },
            { id: 'dup', name: 'B', bikeType: 'mtb_xc' },
          ],
          sessions: [],
        },
        { mode: 'replace' },
      ],
      // Invalid sessions & malicious photo URLs
      [
        {
          ...validBase,
          sessions: [{ id: 's2', bikeId: 'bike_base', bikeType: 'road_endurance' }], // missing createdAt
        },
        { mode: 'replace' },
      ],
      [
        {
          ...validBase,
          sessions: [
            makeValidSessionInput('bike_base', {
              id: 's_xss1',
              createdAt: '2026-12-01T10:00:00.000Z',
              thumbnailDataUrl: 'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
            }),
          ],
        },
        { mode: 'replace' },
      ],
      [
        {
          ...validBase,
          sessions: [
            makeValidSessionInput('bike_base', {
              id: 's_xss2',
              createdAt: '2026-12-01T10:00:00.000Z',
              compareImageDataUrl: `data:image/svg+xml;base64,${Buffer.from('<svg><script>alert(1)</script></svg>').toString('base64')}`,
            }),
          ],
        },
        { mode: 'replace' },
      ],
      [
        {
          ...validBase,
          sessions: [
            makeValidSessionInput('bike_base', { id: 'dup_s', createdAt: '2026-12-01T10:00:00.000Z' }),
            makeValidSessionInput('bike_base', { id: 'dup_s', createdAt: '2026-12-01T11:00:00.000Z' }),
          ],
        },
        { mode: 'replace' },
      ],
      // Invalid preferences in backup
      [{ ...validBase, preferences: { units: 'bad' } }, { mode: 'replace' }],
      [{ ...validBase, preferences: { inseamCm: -5 } }, { mode: 'replace' }],
      [{ ...validBase, preferences: { activeBikeId: '' } }, { mode: 'replace' }],
      // Orphan session in replace mode (references pre-existing bike_base which is NOT in backup.bikes)
      [
        {
          schemaVersion: 1,
          app: 'VeloFit',
          bikes: [{ id: 'bike_new', name: 'New', bikeType: 'mtb_xc' }],
          sessions: [makeValidSessionInput('bike_base', { id: 's_orphan', createdAt: '2026-12-01T10:00:00.000Z' })],
        },
        { mode: 'replace' },
      ],
      // Orphan session in merge mode (unknown bikeId in both DB and backup)
      [
        {
          schemaVersion: 1,
          app: 'VeloFit',
          bikes: [],
          sessions: [makeValidSessionInput('bike_ghost', { id: 's_ghost', createdAt: '2026-12-01T10:00:00.000Z' })],
        },
        { mode: 'merge' },
      ],
    ];

    for (const [payload, opts] of invalidCases) {
      await assert.rejects(() => s.importBackup(payload, opts));
      await assertBaselineIntact(s, bike, sess);
    }
  });

  it('handles runtime QuotaExceededError on open IDB with atomic rollback during saveSession and replace import', async () => {
    const { s, idb, bike, sess } = await seedBaseline();

    // 1. Runtime QuotaExceededError on saveSession
    const q1 = new Error('Disk full');
    q1.name = 'QuotaExceededError';
    idb._meta.config.failNextPutWith = q1;

    await assert.rejects(
      () => s.saveSession(makeValidSessionInput(bike.id)),
      (err) => err.name === 'QuotaExceededError' && err.code === 'QUOTA_EXCEEDED'
    );
    await assertBaselineIntact(s, bike, sess);

    // 2. Mid-transaction QuotaExceededError during replace import rolls back clear() + partial puts
    const q2 = new Error('Storage quota exceeded');
    q2.name = 'QuotaExceededError';
    idb._meta.config.putCounter = 0;
    idb._meta.config.failNextPutWith = q2;
    idb._meta.config.failPutAtCount = 2; // First bike put succeeds, second put fails!

    const replaceBackup = {
      schemaVersion: 1,
      app: 'VeloFit',
      preferences: { units: 'imperial', activeBikeId: 'bike_new1', inseamCm: 90 },
      bikes: [
        { id: 'bike_new1', name: 'New 1', bikeType: 'road_race' },
        { id: 'bike_new2', name: 'New 2', bikeType: 'mtb_xc' },
      ],
      sessions: [],
    };

    await assert.rejects(
      () => s.importBackup(replaceBackup, { mode: 'replace' }),
      (err) => err.name === 'QuotaExceededError' && err.code === 'QUOTA_EXCEEDED'
    );

    // Pre-existing bike, session, and prefs MUST be 100% preserved
    await assertBaselineIntact(s, bike, sess);
  });
});

// =============================================================================
// 12. Prototype Pollution Hardening
// =============================================================================

describe('12. Prototype pollution & structural security hardening', () => {
  it('rejects __proto__, Unicode-escaped __proto__, constructor.prototype, non-enumerable keys, accessors, non-plain protos, circular refs, and deep nesting while allowing legitimate notes', async () => {
    const { s } = createBackendStorage('indexeddb');
    const baseBike = await s.saveBike({ id: 'bike_safe', name: 'Safe Bike', bikeType: 'road_endurance' });

    // (a) Raw JSON string with top-level "__proto__"
    await assert.rejects(
      () =>
        s.importBackup(
          '{"__proto__":{"polluted":true},"app":"VeloFit","schemaVersion":1,"bikes":[],"sessions":[]}',
          { mode: 'replace' }
        ),
      /forbidden key/i
    );

    // (b) Unicode-escaped "\u005f\u005fproto\u005f\u005f" key in JSON string
    await assert.rejects(
      () =>
        s.importBackup(
          '{"\\u005f\\u005fproto\\u005f\\u005f":{"polluted":true},"app":"VeloFit","schemaVersion":1,"bikes":[],"sessions":[]}',
          { mode: 'replace' }
        ),
      /forbidden key/i
    );

    // (c) Nested constructor.prototype in bike setupSpecsMm / session metrics
    await assert.rejects(
      () =>
        s.importBackup(
          JSON.stringify({
            app: 'VeloFit',
            schemaVersion: 1,
            bikes: [
              {
                id: 'b_evil',
                name: 'Evil',
                bikeType: 'road_race',
                setupSpecsMm: JSON.parse('{"constructor":{"prototype":{"polluted":true}}}'),
              },
            ],
            sessions: [],
          }),
          { mode: 'merge' }
        ),
      /forbidden key/i
    );

    // (d) Plain object with non-enumerable __proto__ own property
    const nonEnumPayload = {
      app: 'VeloFit',
      schemaVersion: 1,
      bikes: [],
      sessions: [],
    };
    Object.defineProperty(nonEnumPayload, '__proto__', {
      value: { polluted: true },
      enumerable: false,
      configurable: true,
    });
    await assert.rejects(() => s.importBackup(nonEnumPayload, { mode: 'merge' }), /forbidden key/i);

    // (e) Non-plain prototype object & getter accessor trap
    const evilProtoObj = Object.create({ evil: 1 });
    evilProtoObj.app = 'VeloFit';
    evilProtoObj.schemaVersion = 1;
    evilProtoObj.bikes = [];
    evilProtoObj.sessions = [];
    await assert.rejects(() => s.importBackup(evilProtoObj, { mode: 'merge' }), /non-plain|plain object/i);

    const getterPayload = {
      app: 'VeloFit',
      schemaVersion: 1,
      bikes: [],
      sessions: [],
    };
    Object.defineProperty(getterPayload, 'notes', {
      get() {
        return 'trap';
      },
      enumerable: true,
    });
    await assert.rejects(() => s.importBackup(getterPayload, { mode: 'merge' }), /accessor/i);

    // (f) Circular reference
    const circBike = { id: 'b_circ', name: 'Circ', bikeType: 'mtb_xc', setupSpecsMm: {} };
    circBike.setupSpecsMm.self = circBike;
    await assert.rejects(() => s.saveBike(circBike), /circular/i);

    // (g) Excessive nesting depth (> 32)
    let deep = { leaf: 1 };
    for (let i = 0; i < 40; i += 1) {
      deep = { nested: deep };
    }
    await assert.rejects(
      () => s.saveSession(makeValidSessionInput(baseBike.id, { aiMeta: deep })),
      /depth/i
    );

    // (h) Legitimate user notes containing "prototype" and "constructor" MUST succeed (no false positive!)
    const legitBackup = JSON.stringify({
      app: 'VeloFit',
      schemaVersion: 1,
      bikes: [
        {
          id: 'bike_legit',
          name: 'Testing prototype stem',
          bikeType: 'road_race',
          notes: 'Built by local frame constructor with prototype carbon bar',
        },
      ],
      sessions: [],
    });
    const legitRes = await s.importBackup(legitBackup, { mode: 'merge' });
    assert.deepEqual(legitRes, { bikesImported: 1, sessionsImported: 0 });
    assert.equal((await s.getBike('bike_legit')).name, 'Testing prototype stem');

    // (i) Verify Object.prototype was NEVER polluted and baseline bike still intact
    assert.equal(({}).polluted, undefined);
    assert.equal(Object.prototype.polluted, undefined);
    assert.equal((await s.getBike(baseBike.id)).name, 'Safe Bike');
  });
});

// =============================================================================
// 13. Iteration 2 Regression Tests (Defects 1–6)
// =============================================================================

describe('13. Iteration 2 regression tests (races, live stats backend, replace prefs, empty JPEG, SVG XSS)', () => {
  it('Defect 1: runDbOp recovers cleanly when onversionchange clears db immediately after ensureInit resolves', async () => {
    let openCount = 0;
    let versionChangeFired = false;

    function makeHandle() {
      return {
        name: DB_NAME,
        version: DB_VERSION,
        objectStoreNames: createDomStringList(new Set([STORES.BIKES, STORES.SESSIONS])),
        onversionchange: null,
        onclose: null,
        close() {},
        transaction() {
          const tx = {
            error: null,
            oncomplete: null,
            onerror: null,
            onabort: null,
            abort() {},
            objectStore() {
              return {
                getAll() {
                  const req = { result: [], error: null, onsuccess: null, onerror: null };
                  queueMicrotask(() => {
                    if (typeof req.onsuccess === 'function') req.onsuccess({ target: req });
                    if (typeof tx.oncomplete === 'function') tx.oncomplete({ target: tx });
                  });
                  return req;
                },
              };
            },
          };
          return tx;
        },
      };
    }

    const racyIdb = {
      open() {
        openCount += 1;
        const callNum = openCount;
        const req = {
          result: null,
          error: null,
          onupgradeneeded: null,
          onsuccess: null,
          onerror: null,
          onblocked: null,
        };
        queueMicrotask(() => {
          const handle = makeHandle();
          req.result = handle;
          if (typeof req.onsuccess === 'function') req.onsuccess({ target: req });
          // Immediately fire onversionchange on the first open before
          // the microtask awaiting ensureInit() resumes in runDbOp.
          if (callNum === 1 && typeof handle.onversionchange === 'function') {
            versionChangeFired = true;
            handle.onversionchange({});
          }
        });
        return req;
      },
    };

    const ls = createFakeLocalStorage();
    const s = createStorage({ indexedDB: racyIdb, localStorage: ls, now: makeClock() });

    const bikes = await s.listBikes();
    assert.deepEqual(bikes, []);
    assert.equal(versionChangeFired, true, 'Expected onversionchange to fire right after first onsuccess');
    assert.equal(openCount, 2, 'Expected storage to reopen IDB transparently after immediate onversionchange');
  });

  it('Defect 2: concurrent InvalidStateError recovery does not close a newly reopened DB handle', async () => {
    let openCount = 0;
    let db2Closed = false;
    let db1TxCount = 0;

    function makeMockHandle(handleId) {
      const handle = {
        name: DB_NAME,
        version: DB_VERSION,
        objectStoreNames: createDomStringList(new Set([STORES.BIKES, STORES.SESSIONS])),
        onversionchange: null,
        onclose: null,
        closed: false,
        close() {
          handle.closed = true;
          if (handleId === 2) {
            db2Closed = true;
          }
        },
        transaction(storeNames, mode) {
          if (handle.closed) {
            const err = new Error('The database connection is closing.');
            err.name = 'InvalidStateError';
            throw err;
          }
          const tx = {
            error: null,
            oncomplete: null,
            onerror: null,
            onabort: null,
            abort() {
              if (typeof tx.onabort === 'function') tx.onabort({ target: tx });
            },
            objectStore() {
              return {
                getAll() {
                  const req = { result: [], error: null, onsuccess: null, onerror: null };
                  if (handleId === 1) {
                    db1TxCount += 1;
                    const delay = db1TxCount === 1 ? 0 : 25;
                    setTimeout(() => {
                      const err = new Error('The database connection is closing.');
                      err.name = 'InvalidStateError';
                      req.error = err;
                      tx.error = err;
                      if (typeof req.onerror === 'function') req.onerror({ target: req });
                      if (typeof tx.onerror === 'function') tx.onerror({ target: tx });
                    }, delay);
                  } else {
                    // db2 takes 50ms so op2's catch at t=25ms runs while op1's retry is in-flight
                    setTimeout(() => {
                      if (handle.closed) {
                        const err = new Error('The database connection is closing.');
                        err.name = 'InvalidStateError';
                        req.error = err;
                        tx.error = err;
                        if (typeof req.onerror === 'function') req.onerror({ target: req });
                        if (typeof tx.onerror === 'function') tx.onerror({ target: tx });
                        return;
                      }
                      req.result = [];
                      if (typeof req.onsuccess === 'function') req.onsuccess({ target: req });
                      if (typeof tx.oncomplete === 'function') tx.oncomplete({ target: tx });
                    }, 50);
                  }
                  return req;
                },
              };
            },
          };
          return tx;
        },
      };
      return handle;
    }

    const customIdb = {
      open() {
        openCount += 1;
        const id = openCount;
        const req = {
          result: null,
          error: null,
          onupgradeneeded: null,
          onsuccess: null,
          onerror: null,
          onblocked: null,
        };
        queueMicrotask(() => {
          req.result = makeMockHandle(id);
          if (typeof req.onsuccess === 'function') req.onsuccess({ target: req });
        });
        return req;
      },
    };

    const s = createStorage({
      indexedDB: customIdb,
      localStorage: createFakeLocalStorage(),
      now: makeClock(),
    });
    await s.init();

    const [r1, r2] = await Promise.all([s.listBikes(), s.listBikes()]);
    assert.deepEqual(r1, []);
    assert.deepEqual(r2, []);
    assert.equal(db2Closed, false, 'op2 recovery must NOT close the newly reopened db2 handle');
    assert.equal(openCount, 2, 'Should open db1 once and db2 once');
  });

  it('Defect 3: getStorageStats reports live backend when IDB closes mid-call and falls back to memory', async () => {
    const idb = createFakeIndexedDB();
    const ls = createFakeLocalStorage();
    const s = createStorage({ indexedDB: idb, localStorage: ls, now: makeClock() });

    const initRes = await s.init();
    assert.equal(initRes.backend, 'indexeddb');

    // Simulate IDB closing mid-call and failing to reopen
    const closeErr = new Error('The database connection is closing.');
    closeErr.name = 'InvalidStateError';
    idb._meta.config.failNextTxWith = closeErr;
    idb._meta.config.failOpenAsync = new Error('IDB permanently unavailable');

    const stats = await s.getStorageStats();
    assert.equal(stats.backend, 'memory');
    assert.equal((await s.init()).backend, 'memory');
  });

  it('Defect 4: importBackup(replace) clears dangling activeBikeId even when backup.preferences omits activeBikeId', async () => {
    const { s } = createBackendStorage('indexeddb');
    await s.saveBike({ id: 'bike_old', name: 'Old Bike', bikeType: 'road_race' });
    s.savePreferences({ activeBikeId: 'bike_old', units: 'metric' });

    const res = await s.importBackup(
      {
        schemaVersion: 1,
        app: 'VeloFit',
        preferences: { units: 'imperial' },
        bikes: [{ id: 'bike_new', name: 'New Bike', bikeType: 'mtb_xc' }],
        sessions: [],
      },
      { mode: 'replace' }
    );

    assert.deepEqual(res, { bikesImported: 1, sessionsImported: 0 });
    const prefs = s.getPreferences();
    assert.equal(prefs.units, 'imperial');
    assert.equal(prefs.activeBikeId, null);
  });

  it('Defect 5: compressPhotoForStorage rejects empty-payload data URLs from convertToBlob and toDataURL', async () => {
    // 1. convertToBlob returning 0-byte Blob
    const emptyBlobCanvasFactory = (w, h) => ({
      width: w,
      height: h,
      getContext() {
        return {
          imageSmoothingEnabled: false,
          imageSmoothingQuality: 'low',
          fillStyle: '',
          fillRect() {},
          drawImage() {},
        };
      },
      async convertToBlob() {
        return {
          async arrayBuffer() {
            return new ArrayBuffer(0);
          },
        };
      },
    });

    await assert.rejects(
      () =>
        compressPhotoForStorage(
          { width: 800, height: 600 },
          { createCanvas: emptyBlobCanvasFactory }
        ),
      /Failed to encode photo as JPEG data URL/
    );

    // 2. toDataURL returning empty base64 payload
    const emptyDataUrlCanvasFactory = (w, h) => ({
      width: w,
      height: h,
      getContext() {
        return {
          drawImage() {},
        };
      },
      toDataURL() {
        return 'data:image/jpeg;base64,';
      },
    });

    await assert.rejects(
      () =>
        compressPhotoForStorage(
          { width: 800, height: 600 },
          { createCanvas: emptyDataUrlCanvasFactory }
        ),
      /Failed to encode photo as JPEG data URL/
    );
  });

  it('Defect 6: rejects namespace-prefixed, entity-encoded, control-char, and nested SVG XSS vectors while allowing safe SVGs', async () => {
    const { s } = createBackendStorage('indexeddb');
    const bike = await s.saveBike({ id: 'bike_svg', name: 'SVG Test Bike', bikeType: 'road_endurance' });

    const maliciousSvgUrls = [
      // 1. Namespace-prefixed <svg:script> (plain & base64)
      'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" xmlns:svg="http://www.w3.org/2000/svg"><svg:script>alert(1)</svg:script></svg>',
      `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" xmlns:svg="http://www.w3.org/2000/svg"><svg:script>alert(1)</svg:script></svg>').toString('base64')}`,
      // 2. Namespace-prefixed <s:foreignObject> & <x:iframe>
      'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" xmlns:s="http://www.w3.org/2000/svg"><s:foreignObject><div xmlns="http://www.w3.org/1999/xhtml">x</div></s:foreignObject></svg>',
      'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" xmlns:x="http://www.w3.org/1999/xhtml"><x:iframe src="https://evil.example"/></svg>',
      // 3. XML hex & decimal character entity javascript:
      'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><a xlink:href="&#x6a;avascript:alert(1)"><rect width="10" height="10"/></a></svg>',
      'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><a xlink:href="&#106;avascript:alert(1)"><rect width="10" height="10"/></a></svg>',
      'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"><a href="java&tab;script&colon;alert(1)"><rect width="10" height="10"/></a></svg>',
      // 4. Tab/control-char obfuscated java\tscript:
      'data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20xmlns%3Axlink%3D%22http%3A%2F%2Fwww.w3.org%2F1999%2Fxlink%22%3E%3Ca%20xlink%3Ahref%3D%22java%09script%3Aalert(1)%22%3E%3Crect%20width%3D%2210%22%20height%3D%2210%22%2F%3E%3C%2Fa%3E%3C%2Fsvg%3E',
      // 5. Nested base64 SVG via <use href="data:image/svg+xml;base64,...">
      'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"><use href="data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciPjxzY3JpcHQ+YWxlcnQoMSk8L3NjcmlwdD48L3N2Zz4=#x"/></svg>',
      // 6. XML NCName namespace prefix with dot (<a.b:script> and <a.b:foreignObject>)
      'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" xmlns:a.b="http://www.w3.org/2000/svg"><a.b:script>alert(1)</a.b:script></svg>',
      'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" xmlns:a.b="http://www.w3.org/2000/svg"><a.b:foreignObject><div xmlns="http://www.w3.org/1999/xhtml">x</div></a.b:foreignObject></svg>',
      // 7. Inline XML DTD / ENTITY expansion splitting javascript: across entities
      'data:image/svg+xml,<!DOCTYPE svg [<!ENTITY a "java"><!ENTITY b "script:">]><svg xmlns="http://www.w3.org/2000/svg"><a href="&a;&b;alert(1)"><rect width="10" height="10"/></a></svg>',
      `data:image/svg+xml;base64,${Buffer.from('<!DOCTYPE svg [<!ENTITY a "java"><!ENTITY b "script:">]><svg xmlns="http://www.w3.org/2000/svg"><a href="&a;&b;alert(1)"><rect width="10" height="10"/></a></svg>').toString('base64')}`,
    ];

    for (let i = 0; i < maliciousSvgUrls.length; i += 1) {
      const badUrl = maliciousSvgUrls[i];
      await assert.rejects(
        () =>
          s.saveSession(
            makeValidSessionInput(bike.id, {
              compareImageDataUrl: badUrl,
            })
          ),
        /safe image data URL/i,
        `saveSession must reject malicious SVG vector #${i + 1}`
      );

      await assert.rejects(
        () =>
          s.importBackup(
            {
              schemaVersion: 1,
              app: 'VeloFit',
              bikes: [{ id: bike.id, name: bike.name, bikeType: bike.bikeType }],
              sessions: [
                makeValidSessionInput(bike.id, {
                  id: `sess_xss_${i}`,
                  createdAt: '2026-12-01T10:00:00.000Z',
                  thumbnailDataUrl: badUrl,
                }),
              ],
            },
            { mode: 'merge' }
          ),
        /safe image data URL/i,
        `importBackup must reject malicious SVG vector #${i + 1}`
      );
    }

    // Legitimate safe SVG data URLs (plain & base64) MUST still succeed
    const safeSvgPlain =
      'data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%20960%20640%22%3E%3Crect%20width%3D%22960%22%20height%3D%22640%22%20fill%3D%22%230f172a%22%2F%3E%3Ccircle%20cx%3D%22480%22%20cy%3D%22320%22%20r%3D%2240%22%20fill%3D%22%2338bdf8%22%2F%3E%3C%2Fsvg%3E';
    const safeSvgBase64 = `data:image/svg+xml;base64,${Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 640"><rect width="960" height="640" fill="#0f172a"/><text x="20" y="40" fill="#fff">Road Endurance Fit</text></svg>'
    ).toString('base64')}`;

    const saved = await s.saveSession(
      makeValidSessionInput(bike.id, {
        compareImageDataUrl: safeSvgBase64,
        thumbnailDataUrl: safeSvgPlain,
      })
    );
    assert.equal(saved.compareImageDataUrl, safeSvgBase64);
    assert.equal(saved.thumbnailDataUrl, safeSvgPlain);
  });
});

