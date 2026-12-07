/**
 * VeloFit Per-Bike Garage & Before/After Fit History Storage Engine (M3)
 *
 * Pure browser-standard ES module with zero external dependencies and zero
 * top-level side effects. Supports:
 *  - IndexedDB (`velofit_db` v1) with `bikes` and `sessions` object stores
 *  - Automatic graceful fallback to in-memory Maps (+ optional localStorage mirror)
 *  - Synchronous `localStorage` preferences (`velofit_prefs_v1`, canonical cm)
 *  - Aspect-preserving offscreen JPEG photo compression (`960px` + `320px`)
 *  - Deterministic UTF-8 storage usage estimation
 *  - Versioned, schema-validated, prototype-pollution-hardened JSON backups
 */

export const DB_NAME = 'velofit_db';
export const DB_VERSION = 1;
export const PREFS_KEY = 'velofit_prefs_v1';
export const PREFS_STORAGE_KEY = PREFS_KEY;
export const MEMORY_FALLBACK_KEY = 'velofit_fallback_db_v1';
export const BACKUP_APP = 'VeloFit';
export const BACKUP_SCHEMA_VERSION = 1;

export const STORES = Object.freeze({
  BIKES: 'bikes',
  SESSIONS: 'sessions',
});

export const INDEXES = Object.freeze({
  SESSIONS_BY_BIKE: 'by_bikeId',
  SESSIONS_BY_CREATED: 'by_createdAt',
});

export const VALID_BIKE_TYPES = Object.freeze([
  'road_endurance',
  'road_race',
  'mtb_xc',
  'mtb_trail',
  'indoor_trainer',
]);

export const VALID_SESSION_TAGS = Object.freeze(['before', 'after', 'check']);
export const VALID_UNITS = Object.freeze(['metric', 'imperial']);

export const DEFAULT_PREFERENCES = Object.freeze({
  schemaVersion: 1,
  units: 'metric',
  activeBikeId: null,
  inseamCm: 82,
  shoulderCm: 42,
  timerSec: 10,
  audioBeep: true,
});

const VALID_BIKE_TYPE_SET = new Set(VALID_BIKE_TYPES);
const VALID_SESSION_TAG_SET = new Set(VALID_SESSION_TAGS);
const VALID_UNIT_SET = new Set(VALID_UNITS);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const MAX_TREE_DEPTH = 32;
const MEMORY_MIRROR_MAX_BYTES = 2 * 1024 * 1024; // 2 MB cap under 5 MB LS quota
const DEFAULT_OPEN_TIMEOUT_MS = 3000;
const BLOCKED_TIMEOUT_CAP_MS = 1500;

const COMPARE_MAX_DIM = 960;
const COMPARE_QUALITY = 0.78;
const THUMB_MAX_DIM = 320;
const THUMB_QUALITY = 0.70;

const ISO_DATE_RE =
  /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})?)?$/;
const RASTER_DATA_URL_RE =
  /^data:image\/(jpeg|jpg|png|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/i;
const SVG_DATA_URL_RE =
  /^data:image\/svg\+xml(?:;charset=[^,;]+)?(;base64)?,(.*)$/is;

const DANGEROUS_SVG_PATTERNS = [
  /<(?:[^\s<>/:]+:)?(script|foreignObject|iframe|object|embed)\b/i,
  /<!(?:DOCTYPE|ENTITY)\b/i,
  /javascript\s*:/i,
  /vbscript\s*:/i,
  /\bon[a-z]+\s*=/i,
  /data\s*:\s*text\/html/i,
  /data\s*:\s*image\/svg\+xml/i,
];

const DANGEROUS_SVG_SCHEME_PATTERNS = [
  /javascript:/i,
  /vbscript:/i,
  /data:text\/html/i,
  /data:image\/svg\+xml/i,
];

const NAMED_XML_ENTITIES = Object.freeze({
  colon: ':',
  tab: '\t',
  newline: '\n',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  amp: '&',
});

let idSequence = 0;

function hasOwn(obj, key) {
  return obj != null && Object.prototype.hasOwnProperty.call(obj, key);
}

function resolveOptionOrGlobal(options, key) {
  try {
    if (options && hasOwn(options, key)) {
      return options[key];
    }
    return globalThis[key];
  } catch {
    return null;
  }
}

function hasName(list, name) {
  if (!list) return false;
  if (typeof list.contains === 'function') return list.contains(name);
  if (Array.isArray(list)) return list.includes(name);
  try {
    return Array.from(list).includes(name);
  } catch {
    return false;
  }
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Recursively audits an untrusted value tree against prototype pollution,
 * non-plain prototypes, getter/setter traps, circular references, and excessive depth.
 */
function assertSafePlainTree(root, label = 'input', maxDepth = MAX_TREE_DEPTH) {
  const ancestors = new Set();

  function walk(node, depth) {
    if (node === null || node === undefined) return;
    const type = typeof node;
    if (type === 'boolean' || type === 'number' || type === 'string') return;
    if (type !== 'object') {
      throw new Error(`Invalid ${label}: unsupported value type "${type}"`);
    }
    if (depth > maxDepth) {
      throw new Error(`Invalid ${label}: maximum nesting depth exceeded`);
    }
    if (ancestors.has(node)) {
      throw new Error(`Invalid ${label}: circular reference detected`);
    }

    ancestors.add(node);
    try {
      if (Array.isArray(node)) {
        const ownNames = Object.getOwnPropertyNames(node);
        for (const key of ownNames) {
          if (FORBIDDEN_KEYS.has(key)) {
            throw new Error(`Invalid ${label}: rejected forbidden key "${key}"`);
          }
          if (key === 'length') continue;
          const desc = Object.getOwnPropertyDescriptor(node, key);
          if (desc && (desc.get || desc.set)) {
            throw new Error(`Invalid ${label}: accessor properties are not allowed`);
          }
        }
        if (Object.getOwnPropertySymbols(node).length > 0) {
          throw new Error(`Invalid ${label}: symbol keys are not allowed`);
        }
        for (let i = 0; i < node.length; i += 1) {
          walk(node[i], depth + 1);
        }
        return;
      }

      if (!isPlainObject(node)) {
        throw new Error(`Invalid ${label}: non-plain object is not allowed`);
      }

      if (Object.getOwnPropertySymbols(node).length > 0) {
        throw new Error(`Invalid ${label}: symbol keys are not allowed`);
      }

      const ownNames = Object.getOwnPropertyNames(node);
      for (const key of ownNames) {
        if (FORBIDDEN_KEYS.has(key)) {
          throw new Error(`Invalid ${label}: rejected forbidden key "${key}"`);
        }
        const desc = Object.getOwnPropertyDescriptor(node, key);
        if (!desc) continue;
        if (desc.get || desc.set) {
          throw new Error(`Invalid ${label}: accessor property "${key}" is not allowed`);
        }
        walk(desc.value, depth + 1);
      }
    } finally {
      ancestors.delete(node);
    }
  }

  walk(root, 0);
}

/**
 * Defensive deep clone for sanitized plain JSON-compatible records.
 * Always creates fresh plain objects/arrays with zero shared references.
 */
function deepClonePlain(value) {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => deepClonePlain(item));
  }
  const out = {};
  const keys = Object.keys(value);
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    if (FORBIDDEN_KEYS.has(key)) continue;
    out[key] = deepClonePlain(value[key]);
  }
  return out;
}

function parseJsonSafe(jsonStr, label = 'JSON') {
  if (typeof jsonStr !== 'string' || jsonStr.trim().length === 0) {
    throw new Error(`Invalid ${label}: expected non-empty JSON string`);
  }
  try {
    return JSON.parse(jsonStr, (key, value) => {
      if (FORBIDDEN_KEYS.has(key)) {
        throw new Error(`Invalid ${label}: rejected forbidden key "${key}"`);
      }
      return value;
    });
  } catch (err) {
    if (err instanceof Error && err.message.includes('rejected forbidden key')) {
      throw err;
    }
    throw new Error(`Invalid ${label}: ${err?.message || 'malformed JSON'}`);
  }
}

function defaultGenerateId(prefix, nowFn) {
  const ts = nowFn();
  idSequence = (idSequence + 1) % 1679616; // 36^4
  const seqPart = idSequence.toString(36).padStart(2, '0');
  let randPart = '';
  try {
    if (typeof globalThis.crypto?.getRandomValues === 'function') {
      const bytes = new Uint8Array(4);
      globalThis.crypto.getRandomValues(bytes);
      let num = 0;
      for (let i = 0; i < bytes.length; i += 1) {
        num = num * 256 + bytes[i];
      }
      randPart = num.toString(36).slice(0, 6);
    }
  } catch {
    // Fallback below
  }
  if (!randPart) {
    randPart = Math.random().toString(36).slice(2, 8);
  }
  return `${prefix}_${ts}_${randPart}${seqPart}`;
}

function isValidIsoDate(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed.length < 10) return false;
  if (!ISO_DATE_RE.test(trimmed)) return false;
  return !Number.isNaN(Date.parse(trimmed));
}

function decodeBase64String(b64) {
  const cleaned = b64.replace(/\s+/g, '');
  if (cleaned.length === 0) return null;
  if (typeof globalThis.atob === 'function') {
    return globalThis.atob(cleaned);
  }
  // Pure-JS base64 decoder fallback if `atob` is unavailable
  const alphabet =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let output = '';
  let buffer = 0;
  let bits = 0;
  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    if (ch === '=') break;
    const idx = alphabet.indexOf(ch);
    if (idx === -1) throw new Error('Invalid base64 character');
    buffer = (buffer << 6) | idx;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      output += String.fromCharCode((buffer >> bits) & 0xff);
    }
  }
  return output;
}

function encodeBytesToBase64(uint8) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < uint8.length; i += chunkSize) {
    const slice = uint8.subarray(i, i + chunkSize);
    binary += String.fromCharCode.apply(null, slice);
  }
  if (typeof globalThis.btoa === 'function') {
    return globalThis.btoa(binary);
  }
  const alphabet =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let out = '';
  for (let i = 0; i < uint8.length; i += 3) {
    const b0 = uint8[i];
    const has1 = i + 1 < uint8.length;
    const has2 = i + 2 < uint8.length;
    const b1 = has1 ? uint8[i + 1] : 0;
    const b2 = has2 ? uint8[i + 2] : 0;
    out += alphabet[b0 >> 2];
    out += alphabet[((b0 & 3) << 4) | (b1 >> 4)];
    out += has1 ? alphabet[((b1 & 15) << 2) | (b2 >> 6)] : '=';
    out += has2 ? alphabet[b2 & 63] : '=';
  }
  return out;
}

function decodeXmlEntitiesForScan(str) {
  let current = str;
  for (let pass = 0; pass < 2; pass += 1) {
    const next = current
      .replace(/&#x([0-9a-f]+);?/gi, (_m, hex) => {
        const cp = Number.parseInt(hex, 16);
        if (!Number.isFinite(cp) || cp < 0 || cp > 0x10ffff) return '';
        return String.fromCodePoint(cp);
      })
      .replace(/&#([0-9]+);?/g, (_m, dec) => {
        const cp = Number.parseInt(dec, 10);
        if (!Number.isFinite(cp) || cp < 0 || cp > 0x10ffff) return '';
        return String.fromCodePoint(cp);
      })
      .replace(/&([a-z]+);/gi, (match, name) => {
        const lower = name.toLowerCase();
        return hasOwn(NAMED_XML_ENTITIES, lower)
          ? NAMED_XML_ENTITIES[lower]
          : match;
      });
    if (next === current) break;
    current = next;
  }
  return current;
}

function isValidPhotoDataUrl(value) {
  if (value === null || value === undefined) return true;
  if (typeof value !== 'string' || value.length === 0) return false;

  const rasterMatch = RASTER_DATA_URL_RE.exec(value);
  if (rasterMatch) {
    return rasterMatch[2].replace(/\s+/g, '').length > 0;
  }

  const svgMatch = SVG_DATA_URL_RE.exec(value);
  if (svgMatch) {
    const isBase64 = Boolean(svgMatch[1]);
    const rawPayload = svgMatch[2];
    if (!rawPayload || rawPayload.trim().length === 0) return false;

    let decoded = rawPayload;
    if (isBase64) {
      try {
        decoded = decodeBase64String(rawPayload);
      } catch {
        return false;
      }
      if (!decoded) return false;
    } else {
      try {
        decoded = decodeURIComponent(rawPayload);
      } catch {
        return false;
      }
    }

    const entityDecoded = decodeXmlEntitiesForScan(decoded);
    const compactNormalized = entityDecoded.replace(/[\x00-\x20]+/g, '');

    for (let i = 0; i < DANGEROUS_SVG_PATTERNS.length; i += 1) {
      const pattern = DANGEROUS_SVG_PATTERNS[i];
      if (
        pattern.test(rawPayload) ||
        pattern.test(decoded) ||
        pattern.test(entityDecoded)
      ) {
        return false;
      }
    }
    for (let i = 0; i < DANGEROUS_SVG_SCHEME_PATTERNS.length; i += 1) {
      if (DANGEROUS_SVG_SCHEME_PATTERNS[i].test(compactNormalized)) {
        return false;
      }
    }
    return true;
  }

  return false;
}

function utf8ByteLength(str) {
  if (typeof str !== 'string' || str.length === 0) return 0;
  if (typeof globalThis.TextEncoder === 'function') {
    return new globalThis.TextEncoder().encode(str).byteLength;
  }
  let bytes = 0;
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function isQuotaExceededError(err) {
  if (!err || typeof err !== 'object') return false;
  if (
    err.name === 'QuotaExceededError' ||
    err.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    err.code === 22 ||
    err.code === 1014 ||
    err.code === 'QUOTA_EXCEEDED'
  ) {
    return true;
  }
  if (err.cause && err.cause !== err) {
    return isQuotaExceededError(err.cause);
  }
  return false;
}

function isClosingOrInvalidStateError(err) {
  if (!err || typeof err !== 'object') return false;
  if (err.name === 'InvalidStateError') return true;
  return /closing|closed/i.test(String(err.message || ''));
}

function normalizeIdbError(err, fallbackMsg) {
  if (isQuotaExceededError(err)) {
    const quotaErr = new Error(
      'Storage quota exceeded while saving bike fit data. Export a JSON backup or delete older fit sessions to free space.'
    );
    quotaErr.name = 'QuotaExceededError';
    quotaErr.code = 'QUOTA_EXCEEDED';
    quotaErr.cause = err;
    return quotaErr;
  }
  if (err instanceof Error) return err;
  return new Error(String(err?.message || fallbackMsg));
}

function compareBikes(a, b) {
  const updDiff = Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
  if (updDiff !== 0 && !Number.isNaN(updDiff)) return updDiff;
  const crtDiff = Date.parse(b.createdAt) - Date.parse(a.createdAt);
  if (crtDiff !== 0 && !Number.isNaN(crtDiff)) return crtDiff;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

function compareSessions(a, b) {
  const crtDiff = Date.parse(b.createdAt) - Date.parse(a.createdAt);
  if (crtDiff !== 0 && !Number.isNaN(crtDiff)) return crtDiff;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

function validateNumericMap(obj, fieldName) {
  if (obj === undefined || obj === null) return {};
  if (!isPlainObject(obj)) {
    throw new Error(`Invalid ${fieldName}: expected a plain object`);
  }
  const out = {};
  const keys = Object.keys(obj);
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    if (FORBIDDEN_KEYS.has(key)) {
      throw new Error(`Invalid ${fieldName}: rejected forbidden key "${key}"`);
    }
    const val = obj[key];
    if (val === undefined || val === null) continue;
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      throw new Error(`Invalid ${fieldName}.${key}: expected a finite number`);
    }
    out[key] = val;
  }
  return out;
}

function validateStringArray(val, fieldName) {
  if (val === undefined || val === null) return [];
  if (!Array.isArray(val)) {
    throw new Error(`Invalid ${fieldName}: expected an array of strings`);
  }
  const out = [];
  for (let i = 0; i < val.length; i += 1) {
    if (typeof val[i] !== 'string') {
      throw new Error(`Invalid ${fieldName}[${i}]: expected a string`);
    }
    out.push(val[i]);
  }
  return out;
}

function validateObjectArray(val, fieldName) {
  if (val === undefined || val === null) return [];
  if (!Array.isArray(val)) {
    throw new Error(`Invalid ${fieldName}: expected an array of objects`);
  }
  const out = [];
  for (let i = 0; i < val.length; i += 1) {
    if (!isPlainObject(val[i])) {
      throw new Error(`Invalid ${fieldName}[${i}]: expected a plain object`);
    }
    out.push(deepClonePlain(val[i]));
  }
  return out;
}

function validateOptionalPlainObject(val, fieldName) {
  if (val === undefined || val === null) return null;
  if (!isPlainObject(val)) {
    throw new Error(`Invalid ${fieldName}: expected a plain object or null`);
  }
  return deepClonePlain(val);
}

/**
 * Validates and normalizes bike fields (excluding existing-record timestamp reconciliation).
 */
function parseBikeInput(bikeInput, { requireId = false, idGenFn, nowIso }) {
  if (!isPlainObject(bikeInput)) {
    throw new Error('Invalid bike: expected a plain object');
  }
  assertSafePlainTree(bikeInput, 'bike');

  let id;
  if (bikeInput.id === undefined || bikeInput.id === null) {
    if (requireId) {
      throw new Error('Invalid bike: "id" is required');
    }
    id = idGenFn('bike');
  } else if (typeof bikeInput.id === 'string' && bikeInput.id.trim().length > 0) {
    id = bikeInput.id.trim();
  } else {
    throw new Error('Invalid bike: "id" must be a non-empty string');
  }

  if (typeof bikeInput.name !== 'string' || bikeInput.name.trim().length === 0) {
    throw new Error('Invalid bike: "name" must be a non-empty string');
  }
  const name = bikeInput.name.trim();

  if (
    typeof bikeInput.bikeType !== 'string' ||
    !VALID_BIKE_TYPE_SET.has(bikeInput.bikeType)
  ) {
    throw new Error(
      `Invalid bike: "bikeType" must be one of ${VALID_BIKE_TYPES.join(', ')}`
    );
  }
  const bikeType = bikeInput.bikeType;

  let inseamCm = null;
  if (
    bikeInput.inseamCm !== undefined &&
    bikeInput.inseamCm !== null &&
    bikeInput.inseamCm !== ''
  ) {
    if (
      typeof bikeInput.inseamCm !== 'number' ||
      !Number.isFinite(bikeInput.inseamCm) ||
      bikeInput.inseamCm <= 0
    ) {
      throw new Error('Invalid bike: "inseamCm" must be a finite positive number');
    }
    inseamCm = bikeInput.inseamCm;
  }

  let notes = '';
  if (bikeInput.notes !== undefined && bikeInput.notes !== null) {
    if (typeof bikeInput.notes !== 'string') {
      throw new Error('Invalid bike: "notes" must be a string');
    }
    notes = bikeInput.notes;
  }

  const setupSpecsMm = validateNumericMap(bikeInput.setupSpecsMm, 'setupSpecsMm');

  // Optional MTB & Bike Metadata (Phase 3.1)
  const suspensionType =
    bikeInput.suspensionType === 'full_suspension' || bikeInput.suspensionType === 'hardtail'
      ? bikeInput.suspensionType
      : null;
  const rearTravelMm =
    typeof bikeInput.rearTravelMm === 'number' && Number.isFinite(bikeInput.rearTravelMm) && bikeInput.rearTravelMm > 0
      ? Math.round(bikeInput.rearTravelMm)
      : null;
  const sagPercent =
    typeof bikeInput.sagPercent === 'number' && Number.isFinite(bikeInput.sagPercent) && bikeInput.sagPercent >= 0 && bikeInput.sagPercent <= 50
      ? Math.round(bikeInput.sagPercent)
      : null;
  const crankLengthMm =
    typeof bikeInput.crankLengthMm === 'number' && Number.isFinite(bikeInput.crankLengthMm) && bikeInput.crankLengthMm >= 145 && bikeInput.crankLengthMm <= 185
      ? bikeInput.crankLengthMm
      : null;
  const barWidthMm =
    typeof bikeInput.barWidthMm === 'number' && Number.isFinite(bikeInput.barWidthMm) && bikeInput.barWidthMm >= 340 && bikeInput.barWidthMm <= 860
      ? Math.round(bikeInput.barWidthMm)
      : null;
  const dropperPost = typeof bikeInput.dropperPost === 'boolean' ? bikeInput.dropperPost : null;

  let createdAt = null;
  if (bikeInput.createdAt !== undefined && bikeInput.createdAt !== null) {
    if (!isValidIsoDate(bikeInput.createdAt)) {
      throw new Error('Invalid bike: "createdAt" must be a valid ISO date string');
    }
    createdAt = bikeInput.createdAt.trim();
  }

  let updatedAt = null;
  if (bikeInput.updatedAt !== undefined && bikeInput.updatedAt !== null) {
    if (!isValidIsoDate(bikeInput.updatedAt)) {
      throw new Error('Invalid bike: "updatedAt" must be a valid ISO date string');
    }
    updatedAt = bikeInput.updatedAt.trim();
  }

  return {
    id,
    name,
    bikeType,
    inseamCm,
    notes,
    setupSpecsMm,
    suspensionType,
    rearTravelMm,
    sagPercent,
    crankLengthMm,
    barWidthMm,
    dropperPost,
    createdAt,
    updatedAt,
    nowIso,
  };
}

/**
 * Validates and normalizes session fields.
 */
function parseSessionInput(
  sessionInput,
  { requireId = false, requireCreatedAt = false, idGenFn, nowIso }
) {
  if (!isPlainObject(sessionInput)) {
    throw new Error('Invalid session: expected a plain object');
  }
  assertSafePlainTree(sessionInput, 'session');

  let id;
  if (sessionInput.id === undefined || sessionInput.id === null) {
    if (requireId) {
      throw new Error('Invalid session: "id" is required');
    }
    id = idGenFn('sess');
  } else if (
    typeof sessionInput.id === 'string' &&
    sessionInput.id.trim().length > 0
  ) {
    id = sessionInput.id.trim();
  } else {
    throw new Error('Invalid session: "id" must be a non-empty string');
  }

  if (
    typeof sessionInput.bikeId !== 'string' ||
    sessionInput.bikeId.trim().length === 0
  ) {
    throw new Error('Invalid session: "bikeId" must be a non-empty string');
  }
  const bikeId = sessionInput.bikeId.trim();

  if (
    typeof sessionInput.bikeType !== 'string' ||
    !VALID_BIKE_TYPE_SET.has(sessionInput.bikeType)
  ) {
    throw new Error(
      `Invalid session: "bikeType" must be one of ${VALID_BIKE_TYPES.join(', ')}`
    );
  }
  const bikeType = sessionInput.bikeType;

  let tag = 'check';
  if (sessionInput.tag !== undefined && sessionInput.tag !== null) {
    if (
      typeof sessionInput.tag !== 'string' ||
      !VALID_SESSION_TAG_SET.has(sessionInput.tag)
    ) {
      throw new Error(
        `Invalid session: "tag" must be one of ${VALID_SESSION_TAGS.join(', ')}`
      );
    }
    tag = sessionInput.tag;
  }

  let createdAt = null;
  let hasExplicitCreatedAt = false;
  if (sessionInput.createdAt !== undefined && sessionInput.createdAt !== null) {
    if (!isValidIsoDate(sessionInput.createdAt)) {
      throw new Error(
        'Invalid session: "createdAt" must be a valid ISO date string'
      );
    }
    createdAt = sessionInput.createdAt.trim();
    hasExplicitCreatedAt = true;
  } else if (requireCreatedAt) {
    throw new Error('Invalid session: "createdAt" is required');
  }

  let label = '';
  if (sessionInput.label !== undefined && sessionInput.label !== null) {
    if (typeof sessionInput.label !== 'string') {
      throw new Error('Invalid session: "label" must be a string');
    }
    label = sessionInput.label;
  }

  let inseamCm = null;
  if (
    sessionInput.inseamCm !== undefined &&
    sessionInput.inseamCm !== null &&
    sessionInput.inseamCm !== ''
  ) {
    if (
      typeof sessionInput.inseamCm !== 'number' ||
      !Number.isFinite(sessionInput.inseamCm) ||
      sessionInput.inseamCm <= 0
    ) {
      throw new Error(
        'Invalid session: "inseamCm" must be a finite positive number'
      );
    }
    inseamCm = sessionInput.inseamCm;
  }

  let facingRight = true;
  if (
    sessionInput.facingRight !== undefined &&
    sessionInput.facingRight !== null
  ) {
    if (typeof sessionInput.facingRight !== 'boolean') {
      throw new Error('Invalid session: "facingRight" must be a boolean');
    }
    facingRight = sessionInput.facingRight;
  }

  let photoWidth = null;
  if (
    sessionInput.photoWidth !== undefined &&
    sessionInput.photoWidth !== null
  ) {
    if (
      typeof sessionInput.photoWidth !== 'number' ||
      !Number.isFinite(sessionInput.photoWidth) ||
      sessionInput.photoWidth < 0
    ) {
      throw new Error(
        'Invalid session: "photoWidth" must be a finite non-negative number'
      );
    }
    photoWidth = sessionInput.photoWidth;
  }

  let photoHeight = null;
  if (
    sessionInput.photoHeight !== undefined &&
    sessionInput.photoHeight !== null
  ) {
    if (
      typeof sessionInput.photoHeight !== 'number' ||
      !Number.isFinite(sessionInput.photoHeight) ||
      sessionInput.photoHeight < 0
    ) {
      throw new Error(
        'Invalid session: "photoHeight" must be a finite non-negative number'
      );
    }
    photoHeight = sessionInput.photoHeight;
  }

  let thumbnailDataUrl = null;
  if (
    sessionInput.thumbnailDataUrl !== undefined &&
    sessionInput.thumbnailDataUrl !== null
  ) {
    if (!isValidPhotoDataUrl(sessionInput.thumbnailDataUrl)) {
      throw new Error(
        'Invalid session: "thumbnailDataUrl" must be a safe image data URL'
      );
    }
    thumbnailDataUrl = sessionInput.thumbnailDataUrl;
  }

  let compareImageDataUrl = null;
  if (
    sessionInput.compareImageDataUrl !== undefined &&
    sessionInput.compareImageDataUrl !== null
  ) {
    if (!isValidPhotoDataUrl(sessionInput.compareImageDataUrl)) {
      throw new Error(
        'Invalid session: "compareImageDataUrl" must be a safe image data URL'
      );
    }
    compareImageDataUrl = sessionInput.compareImageDataUrl;
  }

  const landmarks = validateOptionalPlainObject(
    sessionInput.landmarks,
    'landmarks'
  );
  const aiMeta = validateOptionalPlainObject(sessionInput.aiMeta, 'aiMeta');
  const metrics = validateOptionalPlainObject(sessionInput.metrics, 'metrics');
  const statuses = validateOptionalPlainObject(
    sessionInput.statuses,
    'statuses'
  );

  let fitScore = null;
  if (sessionInput.fitScore !== undefined && sessionInput.fitScore !== null) {
    if (
      typeof sessionInput.fitScore !== 'number' ||
      !Number.isFinite(sessionInput.fitScore) ||
      sessionInput.fitScore < 0 ||
      sessionInput.fitScore > 100
    ) {
      throw new Error(
        'Invalid session: "fitScore" must be a finite number between 0 and 100'
      );
    }
    fitScore = sessionInput.fitScore;
  }

  const painRisks = validateStringArray(sessionInput.painRisks, 'painRisks');
  const reportedPains = validateStringArray(
    sessionInput.reportedPains,
    'reportedPains'
  );
  const recommendations = validateObjectArray(
    sessionInput.recommendations,
    'recommendations'
  );
  const measurementsMm = validateNumericMap(
    sessionInput.measurementsMm,
    'measurementsMm'
  );

  let notes = '';
  if (sessionInput.notes !== undefined && sessionInput.notes !== null) {
    if (typeof sessionInput.notes !== 'string') {
      throw new Error('Invalid session: "notes" must be a string');
    }
    notes = sessionInput.notes;
  }

  const side =
    sessionInput.side === 'left' || sessionInput.side === 'right'
      ? sessionInput.side
      : null;

  const recordBase = {
    id,
    bikeId,
    createdAt: createdAt || nowIso,
    label,
    tag,
    bikeType,
    inseamCm,
    facingRight,
    photoWidth,
    photoHeight,
    thumbnailDataUrl,
    compareImageDataUrl,
    landmarks,
    aiMeta,
    metrics,
    statuses,
    fitScore,
    painRisks,
    reportedPains,
    recommendations,
    measurementsMm,
    notes,
  };
  if (side) recordBase.side = side;

  return {
    recordBase,
    hasExplicitCreatedAt,
  };
}

/**
 * Sanitizes a preferences object (lenient merge over `base` for runtime get/save).
 */
function sanitizePreferences(raw, base = DEFAULT_PREFERENCES) {
  const next = {
    schemaVersion: 1,
    units: base.units,
    activeBikeId: base.activeBikeId,
    inseamCm: base.inseamCm,
    shoulderCm: base.shoulderCm,
    timerSec: base.timerSec,
    audioBeep: base.audioBeep,
  };

  if (!isPlainObject(raw)) {
    return next;
  }

  if (hasOwn(raw, 'units') && typeof raw.units === 'string' && VALID_UNIT_SET.has(raw.units)) {
    next.units = raw.units;
  }

  if (hasOwn(raw, 'activeBikeId')) {
    if (raw.activeBikeId === null || raw.activeBikeId === '') {
      next.activeBikeId = null;
    } else if (
      typeof raw.activeBikeId === 'string' &&
      raw.activeBikeId.trim().length > 0
    ) {
      next.activeBikeId = raw.activeBikeId.trim();
    }
  }

  if (
    hasOwn(raw, 'inseamCm') &&
    typeof raw.inseamCm === 'number' &&
    Number.isFinite(raw.inseamCm) &&
    raw.inseamCm > 0
  ) {
    next.inseamCm = raw.inseamCm;
  }

  if (
    hasOwn(raw, 'shoulderCm') &&
    typeof raw.shoulderCm === 'number' &&
    Number.isFinite(raw.shoulderCm) &&
    raw.shoulderCm > 0
  ) {
    next.shoulderCm = raw.shoulderCm;
  }

  if (
    hasOwn(raw, 'timerSec') &&
    typeof raw.timerSec === 'number' &&
    Number.isFinite(raw.timerSec) &&
    raw.timerSec > 0
  ) {
    next.timerSec = raw.timerSec;
  }

  if (hasOwn(raw, 'audioBeep') && typeof raw.audioBeep === 'boolean') {
    next.audioBeep = raw.audioBeep;
  }

  return next;
}

/**
 * Strictly validates backup `preferences` (rejects invalid types/values).
 */
function validateBackupPreferences(raw) {
  if (!isPlainObject(raw)) {
    throw new Error('Invalid backup: "preferences" must be a plain object');
  }
  const out = {};

  if (hasOwn(raw, 'schemaVersion') && raw.schemaVersion !== undefined) {
    if (raw.schemaVersion !== 1) {
      throw new Error('Invalid backup preferences: "schemaVersion" must be 1');
    }
    out.schemaVersion = 1;
  }

  if (hasOwn(raw, 'units') && raw.units !== undefined) {
    if (typeof raw.units !== 'string' || !VALID_UNIT_SET.has(raw.units)) {
      throw new Error(
        `Invalid backup preferences: "units" must be one of ${VALID_UNITS.join(', ')}`
      );
    }
    out.units = raw.units;
  }

  if (hasOwn(raw, 'activeBikeId') && raw.activeBikeId !== undefined) {
    if (raw.activeBikeId === null) {
      out.activeBikeId = null;
    } else if (
      typeof raw.activeBikeId === 'string' &&
      raw.activeBikeId.trim().length > 0
    ) {
      out.activeBikeId = raw.activeBikeId.trim();
    } else {
      throw new Error(
        'Invalid backup preferences: "activeBikeId" must be null or a non-empty string'
      );
    }
  }

  if (hasOwn(raw, 'inseamCm') && raw.inseamCm !== undefined) {
    if (
      typeof raw.inseamCm !== 'number' ||
      !Number.isFinite(raw.inseamCm) ||
      raw.inseamCm <= 0
    ) {
      throw new Error(
        'Invalid backup preferences: "inseamCm" must be a finite positive number'
      );
    }
    out.inseamCm = raw.inseamCm;
  }

  if (hasOwn(raw, 'shoulderCm') && raw.shoulderCm !== undefined) {
    if (
      typeof raw.shoulderCm !== 'number' ||
      !Number.isFinite(raw.shoulderCm) ||
      raw.shoulderCm <= 0
    ) {
      throw new Error(
        'Invalid backup preferences: "shoulderCm" must be a finite positive number'
      );
    }
    out.shoulderCm = raw.shoulderCm;
  }

  if (hasOwn(raw, 'timerSec') && raw.timerSec !== undefined) {
    if (
      typeof raw.timerSec !== 'number' ||
      !Number.isFinite(raw.timerSec) ||
      raw.timerSec <= 0
    ) {
      throw new Error(
        'Invalid backup preferences: "timerSec" must be a finite positive number'
      );
    }
    out.timerSec = raw.timerSec;
  }

  if (hasOwn(raw, 'audioBeep') && raw.audioBeep !== undefined) {
    if (typeof raw.audioBeep !== 'boolean') {
      throw new Error('Invalid backup preferences: "audioBeep" must be a boolean');
    }
    out.audioBeep = raw.audioBeep;
  }

  return out;
}

function computeScaledDimensions(srcW, srcH, maxDim) {
  const longest = Math.max(srcW, srcH);
  const scale = longest > maxDim ? maxDim / longest : 1; // Never upscale
  return {
    width: Math.max(1, Math.round(srcW * scale)),
    height: Math.max(1, Math.round(srcH * scale)),
  };
}

function loadHtmlImage(url) {
  return new Promise((resolve, reject) => {
    if (typeof globalThis.Image !== 'function') {
      reject(new Error('Image loader unavailable in this environment'));
      return;
    }
    const img = new globalThis.Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to load image source'));
    img.src = url;
  });
}

function extractImageDimensions(drawable) {
  if (!drawable || typeof drawable !== 'object') {
    throw new Error('Invalid image source or zero/non-finite dimensions');
  }
  if ('complete' in drawable && drawable.complete === false) {
    throw new Error('Image element is not completely loaded');
  }

  let width;
  let height;
  if ('naturalWidth' in drawable || 'naturalHeight' in drawable) {
    width = drawable.naturalWidth;
    height = drawable.naturalHeight;
  } else if ('videoWidth' in drawable || 'videoHeight' in drawable) {
    width = drawable.videoWidth;
    height = drawable.videoHeight;
  } else {
    width = drawable.width;
    height = drawable.height;
  }

  if (
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    throw new Error('Invalid image source or zero/non-finite dimensions');
  }

  return { width, height };
}

async function renderCanvasToJpeg(drawable, targetW, targetH, quality, createCanvasOpt) {
  let canvas;
  let isInternalHtmlCanvas = false;

  if (typeof createCanvasOpt === 'function') {
    canvas = createCanvasOpt(targetW, targetH);
    if (!canvas || typeof canvas !== 'object') {
      throw new Error('Injected createCanvas returned an invalid canvas');
    }
    if (canvas.width !== targetW) canvas.width = targetW;
    if (canvas.height !== targetH) canvas.height = targetH;
  } else if (typeof globalThis.document?.createElement === 'function') {
    canvas = globalThis.document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    isInternalHtmlCanvas = true;
  } else if (typeof globalThis.OffscreenCanvas === 'function') {
    canvas = new globalThis.OffscreenCanvas(targetW, targetH);
  } else {
    throw new Error('Canvas API unavailable for photo compression');
  }

  try {
    const ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
    if (!ctx || typeof ctx.drawImage !== 'function') {
      throw new Error('Failed to acquire 2D canvas context');
    }

    if ('imageSmoothingEnabled' in ctx) {
      ctx.imageSmoothingEnabled = true;
    }
    if ('imageSmoothingQuality' in ctx) {
      ctx.imageSmoothingQuality = 'high';
    }
    if (typeof ctx.fillRect === 'function') {
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(0, 0, targetW, targetH);
    }

    ctx.drawImage(drawable, 0, 0, targetW, targetH);

    let dataUrl;
    if (typeof canvas.toDataURL === 'function') {
      dataUrl = canvas.toDataURL('image/jpeg', quality);
    } else if (typeof canvas.convertToBlob === 'function') {
      const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
      const buffer = await blob.arrayBuffer();
      const base64 = encodeBytesToBase64(new Uint8Array(buffer));
      dataUrl = `data:image/jpeg;base64,${base64}`;
    } else {
      throw new Error('Canvas does not support JPEG encoding');
    }

    if (
      typeof dataUrl !== 'string' ||
      dataUrl === 'data:,' ||
      !dataUrl.startsWith('data:image/') ||
      !isValidPhotoDataUrl(dataUrl)
    ) {
      throw new Error('Failed to encode photo as JPEG data URL');
    }

    return dataUrl;
  } finally {
    if (isInternalHtmlCanvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
  }
}

/**
 * Aspect-preserving offscreen JPEG compression for fit history storage.
 * Generates a compare image (max 960px, q=0.78) and thumbnail (max 320px, q=0.70)
 * without ever upscaling smaller images.
 *
 * @param {HTMLImageElement|HTMLVideoElement|HTMLCanvasElement|OffscreenCanvas|ImageBitmap|Blob|string|object} imageSource
 * @param {{ createCanvas?: Function, loadImage?: Function }} [options]
 * @returns {Promise<{ compareImageDataUrl: string, thumbnailDataUrl: string, photoWidth: number, photoHeight: number }>}
 */
export async function compressPhotoForStorage(imageSource, options = {}) {
  if (imageSource === null || imageSource === undefined) {
    throw new Error('Invalid image source or zero/non-finite dimensions');
  }

  const createCanvasOpt =
    options && typeof options.createCanvas === 'function'
      ? options.createCanvas
      : undefined;
  const loadImageOpt =
    options && typeof options.loadImage === 'function'
      ? options.loadImage
      : undefined;

  let drawable = null;
  let ownedBitmap = null;
  let ownedObjectUrl = null;

  try {
    if (typeof imageSource === 'string') {
      if (imageSource.trim().length === 0) {
        throw new Error('Invalid image source: empty string');
      }
      if (loadImageOpt) {
        drawable = await loadImageOpt(imageSource);
      } else {
        drawable = await loadHtmlImage(imageSource);
      }
    } else if (
      typeof globalThis.Blob === 'function' &&
      imageSource instanceof globalThis.Blob
    ) {
      if (loadImageOpt) {
        drawable = await loadImageOpt(imageSource);
      } else if (typeof globalThis.createImageBitmap === 'function') {
        drawable = await globalThis.createImageBitmap(imageSource);
        ownedBitmap = drawable;
      } else if (
        typeof globalThis.URL?.createObjectURL === 'function' &&
        typeof globalThis.Image === 'function'
      ) {
        ownedObjectUrl = globalThis.URL.createObjectURL(imageSource);
        drawable = await loadHtmlImage(ownedObjectUrl);
      } else {
        throw new Error('Image loader unavailable for Blob input');
      }
    } else if (typeof imageSource === 'object') {
      drawable = imageSource;
    } else {
      throw new Error('Invalid image source or zero/non-finite dimensions');
    }

    const { width: srcW, height: srcH } = extractImageDimensions(drawable);
    const compareDims = computeScaledDimensions(srcW, srcH, COMPARE_MAX_DIM);
    const thumbDims = computeScaledDimensions(srcW, srcH, THUMB_MAX_DIM);

    const compareImageDataUrl = await renderCanvasToJpeg(
      drawable,
      compareDims.width,
      compareDims.height,
      COMPARE_QUALITY,
      createCanvasOpt
    );
    const thumbnailDataUrl = await renderCanvasToJpeg(
      drawable,
      thumbDims.width,
      thumbDims.height,
      THUMB_QUALITY,
      createCanvasOpt
    );

    return {
      compareImageDataUrl,
      thumbnailDataUrl,
      photoWidth: compareDims.width,
      photoHeight: compareDims.height,
    };
  } finally {
    if (ownedBitmap && typeof ownedBitmap.close === 'function') {
      try {
        ownedBitmap.close();
      } catch {
        // Ignore cleanup errors
      }
    }
    if (
      ownedObjectUrl &&
      typeof globalThis.URL?.revokeObjectURL === 'function'
    ) {
      try {
        globalThis.URL.revokeObjectURL(ownedObjectUrl);
      } catch {
        // Ignore cleanup errors
      }
    }
  }
}

/**
 * Helper to execute an IndexedDB transaction and resolve on `tx.oncomplete`.
 */
function runIdbTransaction(database, storeNames, mode, executor) {
  return new Promise((resolve, reject) => {
    let tx;
    try {
      tx = database.transaction(storeNames, mode);
    } catch (err) {
      reject(normalizeIdbError(err, 'Failed to open IndexedDB transaction'));
      return;
    }

    let settled = false;
    let result;
    let lastReqError = null;

    const finishSuccess = () => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const finishError = (err) => {
      if (settled) return;
      settled = true;
      reject(normalizeIdbError(err, 'IndexedDB transaction aborted'));
    };

    tx.oncomplete = () => finishSuccess();
    tx.onerror = () => finishError(tx.error || lastReqError);
    tx.onabort = () => finishError(tx.error || lastReqError);

    const trackRequest = (req) => {
      if (!req || typeof req !== 'object') return req;
      const prevOnError = req.onerror;
      req.onerror = (event) => {
        if (!lastReqError) {
          lastReqError = req.error || event?.target?.error || null;
        }
        if (typeof prevOnError === 'function') {
          prevOnError.call(req, event);
        }
      };
      return req;
    };

    try {
      executor(tx, {
        setResult: (val) => {
          result = val;
        },
        trackRequest,
      });
    } catch (syncErr) {
      try {
        if (typeof tx.abort === 'function') tx.abort();
      } catch {
        // Ignore abort errors
      }
      finishError(syncErr);
    }
  });
}

/**
 * Creates a VeloFit storage engine instance.
 * Supports dependency injection for deterministic testing and browser/Node portability.
 *
 * @param {object} [options]
 */
export function createStorage(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};

  const dbName =
    typeof opts.dbName === 'string' && opts.dbName.length > 0
      ? opts.dbName
      : DB_NAME;
  const dbVersion =
    typeof opts.dbVersion === 'number' &&
    Number.isInteger(opts.dbVersion) &&
    opts.dbVersion >= 1
      ? opts.dbVersion
      : DB_VERSION;
  const prefsKey =
    typeof opts.prefsKey === 'string' && opts.prefsKey.length > 0
      ? opts.prefsKey
      : PREFS_KEY;
  const persistMemoryFallback = hasOwn(opts, 'persistMemoryFallback')
    ? Boolean(opts.persistMemoryFallback)
    : true;
  const memoryFallbackKey =
    typeof opts.memoryFallbackKey === 'string' &&
    opts.memoryFallbackKey.length > 0
      ? opts.memoryFallbackKey
      : MEMORY_FALLBACK_KEY;
  const openTimeoutMs =
    hasOwn(opts, 'openTimeoutMs') &&
    typeof opts.openTimeoutMs === 'number' &&
    Number.isFinite(opts.openTimeoutMs) &&
    opts.openTimeoutMs >= 0
      ? opts.openTimeoutMs
      : DEFAULT_OPEN_TIMEOUT_MS;

  const nowFn = typeof opts.now === 'function' ? opts.now : () => Date.now();
  const idGenFn =
    typeof opts.generateId === 'function'
      ? opts.generateId
      : (prefix) => defaultGenerateId(prefix, nowFn);
  const createCanvasOpt = hasOwn(opts, 'createCanvas')
    ? opts.createCanvas
    : undefined;
  const loadImageOpt = hasOwn(opts, 'loadImage') ? opts.loadImage : undefined;

  // Internal state (lazy — zero side effects at createStorage() time)
  let db = null;
  let backend = 'memory';
  let initialized = false;
  let initPromise = null;

  let memBikes = new Map();
  let memSessions = new Map();
  let memHydrated = false;

  let prefsCache = { ...DEFAULT_PREFERENCES };

  function getLocalStorageSafe() {
    const ls = resolveOptionOrGlobal(opts, 'localStorage');
    if (
      !ls ||
      typeof ls.getItem !== 'function' ||
      typeof ls.setItem !== 'function'
    ) {
      return null;
    }
    return ls;
  }

  function hydrateMemoryMirror() {
    if (!persistMemoryFallback || memHydrated) return;
    memHydrated = true;
    const ls = getLocalStorageSafe();
    if (!ls) return;
    try {
      const raw = ls.getItem(memoryFallbackKey);
      if (!raw || typeof raw !== 'string') return;
      const parsed = parseJsonSafe(raw, 'fallback mirror');
      assertSafePlainTree(parsed, 'fallback mirror');
      if (!isPlainObject(parsed)) return;
      if (Array.isArray(parsed.bikes)) {
        for (let i = 0; i < parsed.bikes.length; i += 1) {
          const item = parsed.bikes[i];
          if (isPlainObject(item) && typeof item.id === 'string' && item.id.trim()) {
            memBikes.set(item.id.trim(), deepClonePlain(item));
          }
        }
      }
      if (Array.isArray(parsed.sessions)) {
        for (let i = 0; i < parsed.sessions.length; i += 1) {
          const item = parsed.sessions[i];
          if (isPlainObject(item) && typeof item.id === 'string' && item.id.trim()) {
            memSessions.set(item.id.trim(), deepClonePlain(item));
          }
        }
      }
    } catch {
      // Ignore corrupted mirror or SecurityError; fall back to clean memory maps
    }
  }

  function syncMemoryMirror() {
    if (!persistMemoryFallback) return;
    const ls = getLocalStorageSafe();
    if (!ls) return;
    try {
      const serialized = JSON.stringify({
        schemaVersion: 1,
        bikes: Array.from(memBikes.values()),
        sessions: Array.from(memSessions.values()),
      });
      if (utf8ByteLength(serialized) > MEMORY_MIRROR_MAX_BYTES) {
        return;
      }
      ls.setItem(memoryFallbackKey, serialized);
    } catch {
      // Swallow SecurityError / QuotaExceededError — in-memory maps remain authoritative
    }
  }

  function activateMemoryFallback() {
    db = null;
    backend = 'memory';
    initialized = true;
    hydrateMemoryMirror();
  }

  function resetIdbHandle(expectedDb) {
    if (expectedDb !== undefined && db !== expectedDb) {
      return;
    }
    const targetDb = db;
    if (targetDb) {
      try {
        if (typeof targetDb.close === 'function') targetDb.close();
      } catch {
        // Ignore close errors
      }
    }
    db = null;
    initialized = false;
    initPromise = null;
  }

  /**
   * Lazily initializes IndexedDB `velofit_db` v1 or falls back to memory.
   * Coalesces concurrent calls and never rejects on unavailable/blocked IDB.
   *
   * @returns {Promise<{ backend: 'indexeddb' | 'memory' }>}
   */
  function init() {
    if (initialized) {
      if (backend === 'memory' || (backend === 'indexeddb' && db !== null)) {
        return Promise.resolve({ backend });
      }
    }
    if (initPromise) {
      return initPromise;
    }

    const p = new Promise((resolve) => {
      const idb = resolveOptionOrGlobal(opts, 'indexedDB');
      if (!idb || typeof idb.open !== 'function') {
        activateMemoryFallback();
        resolve({ backend: 'memory' });
        return;
      }

      let settled = false;
      let timedOut = false;
      let timerId = null;
      let upgradeError = null;

      const clearTimer = () => {
        if (timerId !== null) {
          clearTimeout(timerId);
          timerId = null;
        }
      };

      const finishMemory = () => {
        if (settled) return;
        settled = true;
        clearTimer();
        activateMemoryFallback();
        resolve({ backend: 'memory' });
      };

      const scheduleTimeout = (ms) => {
        clearTimer();
        if (ms > 0) {
          timerId = setTimeout(() => {
            if (!settled) {
              timedOut = true;
              finishMemory();
            }
          }, ms);
        }
      };

      if (openTimeoutMs > 0) {
        scheduleTimeout(openTimeoutMs);
      }

      let req;
      try {
        req = idb.open(dbName, dbVersion);
      } catch {
        finishMemory();
        return;
      }

      if (!req || typeof req !== 'object') {
        finishMemory();
        return;
      }

      req.onupgradeneeded = (event) => {
        try {
          const upgradeDb = event?.target?.result || req.result;
          if (!upgradeDb) {
            throw new Error('Missing database handle in onupgradeneeded');
          }

          if (!hasName(upgradeDb.objectStoreNames, STORES.BIKES)) {
            upgradeDb.createObjectStore(STORES.BIKES, { keyPath: 'id' });
          }

          let sessionStore;
          if (!hasName(upgradeDb.objectStoreNames, STORES.SESSIONS)) {
            sessionStore = upgradeDb.createObjectStore(STORES.SESSIONS, {
              keyPath: 'id',
            });
          } else {
            const upgradeTx = event?.target?.transaction || req.transaction;
            sessionStore = upgradeTx.objectStore(STORES.SESSIONS);
          }

          if (!hasName(sessionStore.indexNames, INDEXES.SESSIONS_BY_BIKE)) {
            sessionStore.createIndex(INDEXES.SESSIONS_BY_BIKE, 'bikeId', {
              unique: false,
            });
          }
          if (!hasName(sessionStore.indexNames, INDEXES.SESSIONS_BY_CREATED)) {
            sessionStore.createIndex(INDEXES.SESSIONS_BY_CREATED, 'createdAt', {
              unique: false,
            });
          }
        } catch (err) {
          upgradeError = err;
          try {
            const upgradeTx = event?.target?.transaction || req.transaction;
            if (upgradeTx && typeof upgradeTx.abort === 'function') {
              upgradeTx.abort();
            }
          } catch {
            // Ignore abort errors
          }
        }
      };

      req.onblocked = () => {
        if (settled) return;
        if (openTimeoutMs > 0) {
          scheduleTimeout(Math.min(openTimeoutMs, BLOCKED_TIMEOUT_CAP_MS));
        }
      };

      req.onerror = () => {
        finishMemory();
      };

      req.onsuccess = () => {
        const openedDb = req.result;
        if (timedOut || settled) {
          try {
            if (openedDb && typeof openedDb.close === 'function') {
              openedDb.close();
            }
          } catch {
            // Ignore close errors
          }
          return;
        }

        if (upgradeError || !openedDb) {
          try {
            if (openedDb && typeof openedDb.close === 'function') {
              openedDb.close();
            }
          } catch {
            // Ignore close errors
          }
          finishMemory();
          return;
        }

        clearTimer();
        settled = true;

        openedDb.onversionchange = () => {
          try {
            if (typeof openedDb.close === 'function') openedDb.close();
          } catch {
            // Ignore close errors
          }
          if (db === openedDb) {
            db = null;
            initialized = false;
            initPromise = null;
          }
        };

        openedDb.onclose = () => {
          if (db === openedDb) {
            db = null;
            initialized = false;
            initPromise = null;
          }
        };

        db = openedDb;
        backend = 'indexeddb';
        initialized = true;
        resolve({ backend: 'indexeddb' });
      };
    }).finally(() => {
      if (initPromise === p) {
        initPromise = null;
      }
    });

    initPromise = p;
    return p;
  }

  async function ensureInit() {
    return init();
  }

  async function runDbOp(idbOp, memoryOp) {
    let initRes = await ensureInit();
    if (initRes.backend === 'memory') {
      return memoryOp();
    }
    let activeDb = db;
    if (!activeDb) {
      initRes = await ensureInit();
      if (initRes.backend === 'memory') {
        return memoryOp();
      }
      activeDb = db;
      if (!activeDb) {
        activateMemoryFallback();
        return memoryOp();
      }
    }
    try {
      return await idbOp(activeDb);
    } catch (err) {
      if (isClosingOrInvalidStateError(err)) {
        resetIdbHandle(activeDb);
        const next = await ensureInit();
        if (next.backend === 'memory') {
          return memoryOp();
        }
        const retryDb = db;
        if (!retryDb) {
          const second = await ensureInit();
          if (second.backend === 'memory') {
            return memoryOp();
          }
          const finalDb = db;
          if (!finalDb) {
            activateMemoryFallback();
            return memoryOp();
          }
          return await idbOp(finalDb);
        }
        return await idbOp(retryDb);
      }
      throw err;
    }
  }

  function close() {
    resetIdbHandle();
  }

  // ---------------------------------------------------------------------------
  // Preferences (`localStorage` key `velofit_prefs_v1`, canonical cm)
  // ---------------------------------------------------------------------------

  function getPreferences() {
    const ls = getLocalStorageSafe();
    if (ls) {
      try {
        const raw = ls.getItem(prefsKey);
        if (typeof raw === 'string' && raw.length > 0) {
          const parsed = parseJsonSafe(raw, 'preferences');
          if (isPlainObject(parsed)) {
            prefsCache = sanitizePreferences(parsed, DEFAULT_PREFERENCES);
            return { ...prefsCache };
          }
        }
      } catch {
        // Corrupted JSON or SecurityError — fall back cleanly to prefsCache
      }
    }
    return { ...prefsCache };
  }

  function savePreferences(partial) {
    const current = getPreferences();
    if (!isPlainObject(partial)) {
      return { ...current };
    }
    const next = sanitizePreferences(partial, current);
    prefsCache = next;

    const ls = getLocalStorageSafe();
    if (ls) {
      try {
        ls.setItem(prefsKey, JSON.stringify(next));
      } catch {
        // Swallow SecurityError / QuotaExceededError; prefsCache remains updated
      }
    }
    return { ...prefsCache };
  }

  // ---------------------------------------------------------------------------
  // Bikes CRUD
  // ---------------------------------------------------------------------------

  async function listBikes() {
    return runDbOp(
      (database) =>
        runIdbTransaction(database, [STORES.BIKES], 'readonly', (tx, ctl) => {
          const req = ctl.trackRequest(tx.objectStore(STORES.BIKES).getAll());
          req.onsuccess = () => {
            const rows = Array.isArray(req.result) ? req.result : [];
            const cloned = rows.map((r) => deepClonePlain(r)).sort(compareBikes);
            ctl.setResult(cloned);
          };
        }),
      () =>
        Array.from(memBikes.values())
          .map((r) => deepClonePlain(r))
          .sort(compareBikes)
    );
  }

  async function getBike(id) {
    if (typeof id !== 'string' || id.trim().length === 0) {
      return null;
    }
    const key = id.trim();
    return runDbOp(
      (database) =>
        runIdbTransaction(database, [STORES.BIKES], 'readonly', (tx, ctl) => {
          const req = ctl.trackRequest(tx.objectStore(STORES.BIKES).get(key));
          req.onsuccess = () => {
            ctl.setResult(req.result ? deepClonePlain(req.result) : null);
          };
        }),
      () => {
        const found = memBikes.get(key);
        return found ? deepClonePlain(found) : null;
      }
    );
  }

  async function saveBike(bikeInput) {
    const nowIso = new Date(nowFn()).toISOString();
    const parsed = parseBikeInput(bikeInput, {
      requireId: false,
      idGenFn,
      nowIso,
    });

    const buildRecord = (existing) => {
      const createdAt = existing
        ? existing.createdAt
        : parsed.createdAt || nowIso;
      const updatedAt = existing
        ? nowIso
        : parsed.updatedAt || nowIso;

      const rec = {
        id: parsed.id,
        name: parsed.name,
        bikeType: parsed.bikeType,
        inseamCm: parsed.inseamCm,
        notes: parsed.notes,
        setupSpecsMm: deepClonePlain(parsed.setupSpecsMm),
        createdAt,
        updatedAt,
      };
      if (parsed.suspensionType) rec.suspensionType = parsed.suspensionType;
      if (parsed.rearTravelMm !== null) rec.rearTravelMm = parsed.rearTravelMm;
      if (parsed.sagPercent !== null) rec.sagPercent = parsed.sagPercent;
      if (parsed.crankLengthMm !== null) rec.crankLengthMm = parsed.crankLengthMm;
      if (parsed.barWidthMm !== null) rec.barWidthMm = parsed.barWidthMm;
      if (parsed.dropperPost !== null) rec.dropperPost = parsed.dropperPost;
      return rec;
    };

    return runDbOp(
      (database) =>
        runIdbTransaction(database, [STORES.BIKES], 'readwrite', (tx, ctl) => {
          const store = tx.objectStore(STORES.BIKES);
          const getReq = ctl.trackRequest(store.get(parsed.id));
          getReq.onsuccess = () => {
            const record = buildRecord(getReq.result || null);
            ctl.setResult(deepClonePlain(record));
            ctl.trackRequest(store.put(record));
          };
        }),
      () => {
        const record = buildRecord(memBikes.get(parsed.id) || null);
        memBikes.set(record.id, deepClonePlain(record));
        syncMemoryMirror();
        return deepClonePlain(record);
      }
    );
  }

  async function deleteBike(id) {
    if (typeof id !== 'string' || id.trim().length === 0) {
      return { deleted: false, deletedSessions: 0 };
    }
    const bikeId = id.trim();

    const outcome = await runDbOp(
      (database) =>
        runIdbTransaction(
          database,
          [STORES.BIKES, STORES.SESSIONS],
          'readwrite',
          (tx, ctl) => {
            const resultObj = { deleted: false, deletedSessions: 0 };
            ctl.setResult(resultObj);

            const bikesStore = tx.objectStore(STORES.BIKES);
            const sessionsStore = tx.objectStore(STORES.SESSIONS);

            const getReq = ctl.trackRequest(bikesStore.get(bikeId));
            getReq.onsuccess = () => {
              if (getReq.result) {
                resultObj.deleted = true;
                ctl.trackRequest(bikesStore.delete(bikeId));
              }
            };

            const byBikeIdx = sessionsStore.index(INDEXES.SESSIONS_BY_BIKE);
            if (typeof byBikeIdx.getAllKeys === 'function') {
              const keysReq = ctl.trackRequest(byBikeIdx.getAllKeys(bikeId));
              keysReq.onsuccess = () => {
                const keys = Array.isArray(keysReq.result) ? keysReq.result : [];
                resultObj.deletedSessions = keys.length;
                for (let i = 0; i < keys.length; i += 1) {
                  ctl.trackRequest(sessionsStore.delete(keys[i]));
                }
              };
            } else if (typeof byBikeIdx.openCursor === 'function') {
              const cursorReq = ctl.trackRequest(byBikeIdx.openCursor(bikeId));
              cursorReq.onsuccess = () => {
                const cursor = cursorReq.result;
                if (cursor) {
                  resultObj.deletedSessions += 1;
                  ctl.trackRequest(cursor.delete());
                  cursor.continue();
                }
              };
            } else {
              const allReq = ctl.trackRequest(byBikeIdx.getAll(bikeId));
              allReq.onsuccess = () => {
                const rows = Array.isArray(allReq.result) ? allReq.result : [];
                resultObj.deletedSessions = rows.length;
                for (let i = 0; i < rows.length; i += 1) {
                  ctl.trackRequest(sessionsStore.delete(rows[i].id));
                }
              };
            }
          }
        ),
      () => {
        const existed = memBikes.delete(bikeId);
        let deletedSessions = 0;
        for (const [sessId, sess] of memSessions.entries()) {
          if (sess.bikeId === bikeId) {
            memSessions.delete(sessId);
            deletedSessions += 1;
          }
        }
        syncMemoryMirror();
        return { deleted: existed, deletedSessions };
      }
    );

    // Post-commit preference hygiene: clear activeBikeId if it pointed to deleted bike
    if (getPreferences().activeBikeId === bikeId) {
      savePreferences({ activeBikeId: null });
    }

    return outcome;
  }

  // ---------------------------------------------------------------------------
  // Sessions CRUD
  // ---------------------------------------------------------------------------

  async function listSessions(bikeId) {
    const filterByBike =
      typeof bikeId === 'string' && bikeId.trim().length > 0
        ? bikeId.trim()
        : null;

    return runDbOp(
      (database) =>
        runIdbTransaction(database, [STORES.SESSIONS], 'readonly', (tx, ctl) => {
          const store = tx.objectStore(STORES.SESSIONS);
          const req = filterByBike
            ? ctl.trackRequest(
                store.index(INDEXES.SESSIONS_BY_BIKE).getAll(filterByBike)
              )
            : ctl.trackRequest(store.getAll());
          req.onsuccess = () => {
            const rows = Array.isArray(req.result) ? req.result : [];
            const cloned = rows
              .map((r) => deepClonePlain(r))
              .sort(compareSessions);
            ctl.setResult(cloned);
          };
        }),
      () => {
        const rows = [];
        for (const sess of memSessions.values()) {
          if (!filterByBike || sess.bikeId === filterByBike) {
            rows.push(deepClonePlain(sess));
          }
        }
        return rows.sort(compareSessions);
      }
    );
  }

  async function getSession(id) {
    if (typeof id !== 'string' || id.trim().length === 0) {
      return null;
    }
    const key = id.trim();
    return runDbOp(
      (database) =>
        runIdbTransaction(database, [STORES.SESSIONS], 'readonly', (tx, ctl) => {
          const req = ctl.trackRequest(tx.objectStore(STORES.SESSIONS).get(key));
          req.onsuccess = () => {
            ctl.setResult(req.result ? deepClonePlain(req.result) : null);
          };
        }),
      () => {
        const found = memSessions.get(key);
        return found ? deepClonePlain(found) : null;
      }
    );
  }

  async function saveSession(sessionInput) {
    const nowIso = new Date(nowFn()).toISOString();
    const { recordBase, hasExplicitCreatedAt } = parseSessionInput(
      sessionInput,
      {
        requireId: false,
        requireCreatedAt: false,
        idGenFn,
        nowIso,
      }
    );

    const buildRecord = (existing) => {
      const record = deepClonePlain(recordBase);
      if (!hasExplicitCreatedAt && existing && existing.createdAt) {
        record.createdAt = existing.createdAt;
      }
      return record;
    };

    return runDbOp(
      (database) =>
        runIdbTransaction(
          database,
          [STORES.SESSIONS],
          'readwrite',
          (tx, ctl) => {
            const store = tx.objectStore(STORES.SESSIONS);
            const getReq = ctl.trackRequest(store.get(recordBase.id));
            getReq.onsuccess = () => {
              const record = buildRecord(getReq.result || null);
              ctl.setResult(deepClonePlain(record));
              ctl.trackRequest(store.put(record));
            };
          }
        ),
      () => {
        const record = buildRecord(memSessions.get(recordBase.id) || null);
        memSessions.set(record.id, deepClonePlain(record));
        syncMemoryMirror();
        return deepClonePlain(record);
      }
    );
  }

  async function deleteSession(id) {
    if (typeof id !== 'string' || id.trim().length === 0) {
      return { deleted: false };
    }
    const key = id.trim();

    return runDbOp(
      (database) =>
        runIdbTransaction(
          database,
          [STORES.SESSIONS],
          'readwrite',
          (tx, ctl) => {
            const resultObj = { deleted: false };
            ctl.setResult(resultObj);
            const store = tx.objectStore(STORES.SESSIONS);
            const getReq = ctl.trackRequest(store.get(key));
            getReq.onsuccess = () => {
              if (getReq.result) {
                resultObj.deleted = true;
                ctl.trackRequest(store.delete(key));
              }
            };
          }
        ),
      () => {
        const existed = memSessions.delete(key);
        syncMemoryMirror();
        return { deleted: existed };
      }
    );
  }

  // ---------------------------------------------------------------------------
  // Storage Stats
  // ---------------------------------------------------------------------------

  async function getStorageStats() {
    await ensureInit();
    const bikes = await listBikes();
    const sessions = await listSessions();
    const prefs = getPreferences();

    let estimatedBytes = utf8ByteLength(JSON.stringify(prefs));
    for (let i = 0; i < bikes.length; i += 1) {
      estimatedBytes += utf8ByteLength(JSON.stringify(bikes[i]));
    }
    for (let i = 0; i < sessions.length; i += 1) {
      estimatedBytes += utf8ByteLength(JSON.stringify(sessions[i]));
    }

    return {
      bikeCount: bikes.length,
      sessionCount: sessions.length,
      estimatedBytes,
      backend,
    };
  }

  // ---------------------------------------------------------------------------
  // Versioned JSON Backup Export & Import
  // ---------------------------------------------------------------------------

  async function exportBackup() {
    await ensureInit();
    const bikes = await listBikes();
    const sessions = await listSessions();
    const preferences = getPreferences();

    return {
      schemaVersion: BACKUP_SCHEMA_VERSION,
      app: BACKUP_APP,
      exportedAt: new Date(nowFn()).toISOString(),
      preferences,
      bikes,
      sessions,
    };
  }

  async function importBackup(payload, importOptions = {}) {
    // Phase 1: Validate options & mode strictly before touching anything
    if (importOptions !== undefined && importOptions !== null) {
      if (!isPlainObject(importOptions)) {
        throw new Error('Invalid import options: expected a plain object');
      }
      assertSafePlainTree(importOptions, 'import options');
    }
    const mode =
      importOptions && hasOwn(importOptions, 'mode')
        ? importOptions.mode
        : 'merge';
    if (mode !== 'merge' && mode !== 'replace') {
      throw new Error(
        `Invalid import mode "${String(mode)}": expected "merge" or "replace"`
      );
    }

    // Phase 2: Parse JSON (if string) + recursive prototype-pollution & tree audit
    let rawData;
    if (typeof payload === 'string') {
      rawData = parseJsonSafe(payload, 'backup JSON');
    } else if (isPlainObject(payload)) {
      rawData = payload;
    } else {
      throw new Error(
        'Invalid backup payload: expected a JSON string or plain object'
      );
    }

    assertSafePlainTree(rawData, 'backup');

    if (!isPlainObject(rawData)) {
      throw new Error('Invalid backup payload: root must be a plain object');
    }

    // Phase 3: Strict pre-mutation schema validation
    if (rawData.app !== BACKUP_APP) {
      throw new Error(
        `Invalid backup: expected app "${BACKUP_APP}", got "${String(rawData.app)}"`
      );
    }
    if (rawData.schemaVersion !== BACKUP_SCHEMA_VERSION) {
      throw new Error(
        `Invalid backup: unsupported schemaVersion "${String(rawData.schemaVersion)}" (expected ${BACKUP_SCHEMA_VERSION})`
      );
    }
    if (rawData.exportedAt !== undefined && rawData.exportedAt !== null) {
      if (!isValidIsoDate(rawData.exportedAt)) {
        throw new Error(
          'Invalid backup: "exportedAt" must be a valid ISO date string'
        );
      }
    }
    if (!Array.isArray(rawData.bikes)) {
      throw new Error('Invalid backup: "bikes" must be an array');
    }
    if (!Array.isArray(rawData.sessions)) {
      throw new Error('Invalid backup: "sessions" must be an array');
    }

    const nowIso = new Date(nowFn()).toISOString();

    const validatedBikes = [];
    const seenBikeIds = new Set();
    for (let i = 0; i < rawData.bikes.length; i += 1) {
      const parsedBike = parseBikeInput(rawData.bikes[i], {
        requireId: true,
        idGenFn,
        nowIso,
      });
      if (seenBikeIds.has(parsedBike.id)) {
        throw new Error(
          `Invalid backup: duplicate bike id "${parsedBike.id}"`
        );
      }
      seenBikeIds.add(parsedBike.id);
      validatedBikes.push({
        id: parsedBike.id,
        name: parsedBike.name,
        bikeType: parsedBike.bikeType,
        inseamCm: parsedBike.inseamCm,
        notes: parsedBike.notes,
        setupSpecsMm: deepClonePlain(parsedBike.setupSpecsMm),
        createdAt: parsedBike.createdAt || nowIso,
        updatedAt: parsedBike.updatedAt || parsedBike.createdAt || nowIso,
      });
    }

    const validatedSessions = [];
    const seenSessionIds = new Set();
    for (let i = 0; i < rawData.sessions.length; i += 1) {
      const { recordBase } = parseSessionInput(rawData.sessions[i], {
        requireId: true,
        requireCreatedAt: true,
        idGenFn,
        nowIso,
      });
      if (seenSessionIds.has(recordBase.id)) {
        throw new Error(
          `Invalid backup: duplicate session id "${recordBase.id}"`
        );
      }
      seenSessionIds.add(recordBase.id);
      validatedSessions.push(deepClonePlain(recordBase));
    }

    let validatedPrefs = null;
    if (rawData.preferences !== undefined && rawData.preferences !== null) {
      validatedPrefs = validateBackupPreferences(rawData.preferences);
    }

    // Phase 4: Pre-mutation orphan-session referential integrity check
    await ensureInit();
    let validBikeIds;
    if (mode === 'replace') {
      validBikeIds = new Set(validatedBikes.map((b) => b.id));
    } else {
      const existingBikes = await listBikes();
      validBikeIds = new Set([
        ...existingBikes.map((b) => b.id),
        ...validatedBikes.map((b) => b.id),
      ]);
    }

    for (let i = 0; i < validatedSessions.length; i += 1) {
      const sess = validatedSessions[i];
      if (!validBikeIds.has(sess.bikeId)) {
        throw new Error(
          `Invalid backup: orphan session "${sess.id}" references unknown bikeId "${sess.bikeId}"`
        );
      }
    }

    // Phase 5: Atomic single-transaction persistence
    await runDbOp(
      (database) =>
        runIdbTransaction(
          database,
          [STORES.BIKES, STORES.SESSIONS],
          'readwrite',
          (tx, ctl) => {
            const bikesStore = tx.objectStore(STORES.BIKES);
            const sessionsStore = tx.objectStore(STORES.SESSIONS);

            if (mode === 'replace') {
              ctl.trackRequest(bikesStore.clear());
              ctl.trackRequest(sessionsStore.clear());
            }

            for (let i = 0; i < validatedBikes.length; i += 1) {
              ctl.trackRequest(bikesStore.put(deepClonePlain(validatedBikes[i])));
            }
            for (let i = 0; i < validatedSessions.length; i += 1) {
              ctl.trackRequest(
                sessionsStore.put(deepClonePlain(validatedSessions[i]))
              );
            }
          }
        ),
      () => {
        const nextBikes =
          mode === 'replace' ? new Map() : new Map(memBikes.entries());
        const nextSessions =
          mode === 'replace' ? new Map() : new Map(memSessions.entries());

        for (let i = 0; i < validatedBikes.length; i += 1) {
          const b = validatedBikes[i];
          nextBikes.set(b.id, deepClonePlain(b));
        }
        for (let i = 0; i < validatedSessions.length; i += 1) {
          const s = validatedSessions[i];
          nextSessions.set(s.id, deepClonePlain(s));
        }

        memBikes = nextBikes;
        memSessions = nextSessions;
        syncMemoryMirror();
      }
    );

    // Post-commit preferences reconciliation
    if (validatedPrefs !== null) {
      const prefsToSave = { ...validatedPrefs };
      if (
        prefsToSave.activeBikeId &&
        !validBikeIds.has(prefsToSave.activeBikeId)
      ) {
        prefsToSave.activeBikeId = null;
      }
      savePreferences(prefsToSave);
    }
    if (mode === 'replace') {
      const currentActive = getPreferences().activeBikeId;
      if (currentActive && !validBikeIds.has(currentActive)) {
        savePreferences({ activeBikeId: null });
      }
    }

    return {
      bikesImported: validatedBikes.length,
      sessionsImported: validatedSessions.length,
    };
  }

  function instanceCompressPhoto(imageSource, callOpts = {}) {
    const merged = {
      ...(createCanvasOpt ? { createCanvas: createCanvasOpt } : {}),
      ...(loadImageOpt ? { loadImage: loadImageOpt } : {}),
      ...(callOpts && typeof callOpts === 'object' ? callOpts : {}),
    };
    return compressPhotoForStorage(imageSource, merged);
  }

  return {
    init,
    close,
    getPreferences,
    savePreferences,
    listBikes,
    getBike,
    saveBike,
    deleteBike,
    listSessions,
    getSession,
    saveSession,
    deleteSession,
    compressPhotoForStorage: instanceCompressPhoto,
    getStorageStats,
    exportBackup,
    importBackup,
  };
}

export const storage = createStorage();
export default storage;
