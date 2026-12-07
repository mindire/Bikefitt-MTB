import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  SIDE_INDICES,
  CORE_KEYS,
  CONFIDENCE_THRESHOLDS,
  selectCameraSide,
  detectFacingRight,
  computeConfidenceTier,
  evaluatePhotoSanity,
  mapPoseToVeloFitLandmarks,
} from '../js/pose-postprocessor.js';

import {
  POSE_STATES,
  isValidTaskModelBytes,
  createPoseService,
} from '../js/pose-service.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const GOLDEN_PATH = path.join(__dirname, 'fixtures', 'golden_real_model_landmarks.json');
const MODEL_PATH = path.join(__dirname, '..', 'vendor', 'mediapipe', 'models', 'pose_landmarker_full.task');

const goldenData = JSON.parse(await fs.readFile(GOLDEN_PATH, 'utf8'));

/**
 * Helper to create a valid minimal synthetic MediaPipe .task ZIP buffer
 * (with MediaPipe's 2-byte alignment prefix before PK\x03\x04 and PK\x05\x06 EOCD).
 */
function makeSyntheticTaskBytes(size = 256, headerOffset = 2) {
  const bytes = new Uint8Array(size);
  // PK\x03\x04
  bytes[headerOffset] = 0x50;
  bytes[headerOffset + 1] = 0x4b;
  bytes[headerOffset + 2] = 0x03;
  bytes[headerOffset + 3] = 0x04;
  // PK\x05\x06 at length - 22
  const eocdOffset = size - 22;
  bytes[eocdOffset] = 0x50;
  bytes[eocdOffset + 1] = 0x4b;
  bytes[eocdOffset + 2] = 0x05;
  bytes[eocdOffset + 3] = 0x06;
  return bytes;
}

/**
 * Helper to build a 33-landmark array with default neutral coordinates.
 */
function makeBlankPose33() {
  return Array.from({ length: 33 }, () => ({
    x: 0.5,
    y: 0.5,
    z: 0,
    visibility: 0.1,
    presence: 0.99,
  }));
}

/**
 * Helper to build a clean side-view right-facing pose with configurable overrides.
 */
function makeSyntheticRightPose() {
  const lm = makeBlankPose33();
  const world = makeBlankPose33();

  const rightCoords = {
    wrist: { x: 0.78, y: 0.55, z: -0.22, visibility: 0.95 },
    elbow: { x: 0.68, y: 0.50, z: -0.24, visibility: 0.96 },
    shoulder: { x: 0.62, y: 0.36, z: -0.25, visibility: 0.99 },
    hip: { x: 0.44, y: 0.49, z: -0.20, visibility: 0.99 },
    knee: { x: 0.53, y: 0.68, z: -0.26, visibility: 0.98 },
    ankle: { x: 0.51, y: 0.88, z: -0.24, visibility: 0.97 },
    ear: { x: 0.68, y: 0.24, z: -0.20, visibility: 0.92 },
    heel: { x: 0.48, y: 0.91, z: -0.22, visibility: 0.92 },
    foot: { x: 0.57, y: 0.92, z: -0.22, visibility: 0.92 },
  };
  const leftCoords = {
    wrist: { x: 0.76, y: 0.54, z: 0.22, visibility: 0.35 },
    elbow: { x: 0.66, y: 0.49, z: 0.24, visibility: 0.30 },
    shoulder: { x: 0.60, y: 0.35, z: 0.25, visibility: 0.55 },
    hip: { x: 0.43, y: 0.48, z: 0.20, visibility: 0.50 },
    knee: { x: 0.50, y: 0.62, z: 0.26, visibility: 0.25 },
    ankle: { x: 0.49, y: 0.76, z: 0.24, visibility: 0.20 },
    ear: { x: 0.66, y: 0.24, z: 0.20, visibility: 0.20 },
    heel: { x: 0.46, y: 0.79, z: 0.22, visibility: 0.20 },
    foot: { x: 0.54, y: 0.80, z: 0.22, visibility: 0.20 },
  };

  lm[0] = { x: 0.73, y: 0.25, z: -0.18, visibility: 0.95, presence: 0.99 };
  for (const [k, v] of Object.entries(rightCoords)) {
    lm[SIDE_INDICES.right[k]] = { ...v, presence: 0.99 };
    world[SIDE_INDICES.right[k]] = { ...v, presence: 0.99 };
  }
  for (const [k, v] of Object.entries(leftCoords)) {
    lm[SIDE_INDICES.left[k]] = { ...v, presence: 0.999 };
    world[SIDE_INDICES.left[k]] = { ...v, presence: 0.999 };
  }
  return { landmarks: [lm], worldLandmarks: [world] };
}

/**
 * In-memory CacheStorage mock for deterministic Node unit tests.
 */
function makeMemoryCacheStorage({ throwOnPut = false, throwOnOpen = false } = {}) {
  const stores = new Map();
  return {
    stores,
    async open(name) {
      if (throwOnOpen) {
        const err = new Error('Storage access denied');
        err.name = 'SecurityError';
        throw err;
      }
      if (!stores.has(name)) stores.set(name, new Map());
      const bucket = stores.get(name);
      return {
        async match(key) {
          const entry = bucket.get(key);
          if (!entry) return undefined;
          return {
            status: 200,
            async arrayBuffer() {
              return entry.slice().buffer;
            },
          };
        },
        async put(key, response) {
          if (throwOnPut) {
            const err = new Error('Quota exceeded');
            err.name = 'QuotaExceededError';
            throw err;
          }
          const buf = await response.arrayBuffer();
          bucket.set(key, new Uint8Array(buf));
        },
        async delete(key) {
          return bucket.delete(key);
        },
      };
    },
  };
}

/**
 * Create a streaming Response-like object from chunks.
 */
function makeStreamingResponse(bytes, { chunkSize = 64, contentLength = bytes.byteLength, contentEncoding = null } = {}) {
  const headers = new Map();
  if (contentLength !== null) headers.set('Content-Length', String(contentLength));
  if (contentEncoding !== null) headers.set('Content-Encoding', contentEncoding);

  let offset = 0;
  return {
    ok: true,
    status: 200,
    headers: {
      get(name) {
        for (const [k, v] of headers.entries()) {
          if (k.toLowerCase() === name.toLowerCase()) return v;
        }
        return null;
      },
    },
    body: {
      getReader() {
        return {
          async read() {
            if (offset >= bytes.byteLength) return { done: true, value: undefined };
            const end = Math.min(bytes.byteLength, offset + chunkSize);
            const slice = bytes.slice(offset, end);
            offset = end;
            return { done: false, value: slice };
          },
        };
      },
    },
    async arrayBuffer() {
      return bytes.slice().buffer;
    },
  };
}

// ============================================================================
// PART 1: pose-postprocessor.js
// ============================================================================

test('pose-postprocessor: exports and constants match interface contract', () => {
  assert.deepEqual(CORE_KEYS, ['wrist', 'elbow', 'shoulder', 'hip', 'knee', 'ankle']);
  assert.deepEqual(CONFIDENCE_THRESHOLDS, { HIGH: 0.70, MODERATE: 0.40 });
  assert.equal(SIDE_INDICES.left.hip, 23);
  assert.equal(SIDE_INDICES.right.hip, 24);
  assert.equal(SIDE_INDICES.left.ankle, 27);
  assert.equal(SIDE_INDICES.right.ankle, 28);
  assert.equal(SIDE_INDICES.left.foot, 31);
  assert.equal(SIDE_INDICES.right.foot, 32);
});

test('pose-postprocessor: golden real-model right-facing & left-facing cyclist payloads', () => {
  const resRight = mapPoseToVeloFitLandmarks(goldenData.right, 729, 636);
  assert.equal(resRight.status, 'SNAPPED_HIGH');
  assert.equal(resRight.cameraSide, 'right');
  assert.equal(resRight.facingRight, true);
  assert.equal(resRight.isMirroredOrAmbiguous, false);
  assert.equal(resRight.validCount, 6);
  assert.deepEqual(resRight.lowConfidenceKeys, []);
  assert.ok(resRight.avgConfidence > 0.95);
  assert.ok(resRight.landmarks.hip.y < resRight.landmarks.knee.y);
  assert.ok(resRight.landmarks.knee.y < resRight.landmarks.ankle.y);

  for (const key of CORE_KEYS) {
    const pin = resRight.landmarks[key];
    assert.equal(pin.source, 'ai');
    assert.equal(pin.userAdjusted, false);
    assert.equal(pin.confidenceTier, 'high');
    assert.equal(pin.confidence, pin.visibility);
    assert.ok(pin.x >= 0.02 && pin.x <= 0.98);
    assert.ok(pin.y >= 0.02 && pin.y <= 0.98);
  }

  const resLeft = mapPoseToVeloFitLandmarks(goldenData.left, 729, 636);
  assert.equal(resLeft.status, 'SNAPPED_HIGH');
  assert.equal(resLeft.cameraSide, 'left');
  assert.equal(resLeft.facingRight, false);
  assert.equal(resLeft.isMirroredOrAmbiguous, false);
  assert.equal(resLeft.validCount, 6);
  assert.deepEqual(resLeft.lowConfidenceKeys, []);
  assert.ok(resLeft.avgConfidence > 0.95);
  assert.ok(resLeft.landmarks.hip.y < resLeft.landmarks.knee.y);
  assert.ok(resLeft.landmarks.knee.y < resLeft.landmarks.ankle.y);
});

test('pose-postprocessor: selectCameraSide ignores presence=0.99 on occluded far side and falls back safely on <29 landmarks', () => {
  const lm = makeBlankPose33();
  const world = makeBlankPose33();

  for (const key of CORE_KEYS) {
    // Left side is closer to camera and more visible
    lm[SIDE_INDICES.left[key]] = { x: 0.4, y: 0.5, z: -0.25, visibility: 0.96, presence: 0.95 };
    world[SIDE_INDICES.left[key]] = { x: 0.1, y: 0.1, z: -0.22, visibility: 0.96, presence: 0.95 };
    // Right side is occluded but has presence = 0.999
    lm[SIDE_INDICES.right[key]] = { x: 0.4, y: 0.5, z: 0.25, visibility: 0.30, presence: 0.999 };
    world[SIDE_INDICES.right[key]] = { x: 0.1, y: 0.1, z: 0.22, visibility: 0.30, presence: 0.999 };
  }

  const sideRes = selectCameraSide(lm, world);
  assert.equal(sideRes.cameraSide, 'left');
  assert.ok(sideRes.sideConfidence > 0.8);
  assert.ok(sideRes.meanVisDiff < 0);
  assert.ok(sideRes.meanZDiff < 0);

  // Safe fallback for invalid/short input
  const fallback = selectCameraSide([], null);
  assert.deepEqual(fallback, {
    cameraSide: 'right',
    sideConfidence: 0,
    meanVisDiff: 0,
    meanZDiff: 0,
  });
});

test('pose-postprocessor: detectFacingRight handles upright cyclists, mirrored selfies, and tie fallback', () => {
  // Upright cyclist: shoulder.x == hip.x (zero torso cue), foot & head point left
  const upright = makeBlankPose33();
  upright[SIDE_INDICES.left.shoulder] = { x: 0.50, y: 0.30, visibility: 0.95 };
  upright[SIDE_INDICES.left.hip] = { x: 0.502, y: 0.55, visibility: 0.95 }; // |dx| < 0.025
  upright[SIDE_INDICES.left.wrist] = { x: 0.48, y: 0.45, visibility: 0.95 }; // |dx| < 0.030
  upright[SIDE_INDICES.left.heel] = { x: 0.53, y: 0.88, visibility: 0.90 };
  upright[SIDE_INDICES.left.foot] = { x: 0.45, y: 0.89, visibility: 0.90 }; // dx = -0.08 -> -3.0
  upright[SIDE_INDICES.left.ear] = { x: 0.50, y: 0.20, visibility: 0.90 };
  upright[0] = { x: 0.46, y: 0.20, visibility: 0.90 }; // dx = -0.04 -> -2.5

  const uprightRes = detectFacingRight(upright, 'left');
  assert.equal(uprightRes.facingRight, false);
  assert.equal(uprightRes.isMirroredOrAmbiguous, false);
  assert.equal(uprightRes.vote, -5.5);

  // Mirrored selfie: cameraSide is 'left', but rider faces right
  const mirrored = makeBlankPose33();
  mirrored[SIDE_INDICES.left.heel] = { x: 0.42, y: 0.88, visibility: 0.95 };
  mirrored[SIDE_INDICES.left.foot] = { x: 0.52, y: 0.89, visibility: 0.95 };
  mirrored[SIDE_INDICES.left.ear] = { x: 0.45, y: 0.20, visibility: 0.95 };
  mirrored[0] = { x: 0.50, y: 0.20, visibility: 0.95 };

  const mirroredRes = detectFacingRight(mirrored, 'left');
  assert.equal(mirroredRes.facingRight, true);
  assert.equal(mirroredRes.isMirroredOrAmbiguous, true);

  // Tie / occluded cues: falls back to cameraSide === 'right'
  const occluded = makeBlankPose33();
  const tieRight = detectFacingRight(occluded, 'right');
  assert.equal(tieRight.facingRight, true);
  assert.equal(tieRight.vote, 0);
  const tieLeft = detectFacingRight(occluded, 'left');
  assert.equal(tieLeft.facingRight, false);
});

test('pose-postprocessor: computeConfidenceTier boundary checks', () => {
  assert.equal(computeConfidenceTier(1.0), 'high');
  assert.equal(computeConfidenceTier(0.70), 'high');
  assert.equal(computeConfidenceTier(0.6999), 'moderate');
  assert.equal(computeConfidenceTier(0.40), 'moderate');
  assert.equal(computeConfidenceTier(0.3999), 'low');
  assert.equal(computeConfidenceTier(0), 'low');
  assert.equal(computeConfidenceTier(Number.NaN), 'low');
  assert.equal(computeConfidenceTier(undefined), 'low');
});

test('pose-postprocessor: validCount=3 rejected as NO_POSE, validCount=4 accepted as SNAPPED_CHECK', () => {
  // Empty result
  const empty = mapPoseToVeloFitLandmarks({ landmarks: [] }, 800, 600);
  assert.equal(empty.status, 'NO_POSE');
  assert.equal(empty.validCount, 0);

  // Only 3 valid joints -> NO_POSE
  const threePose = makeSyntheticRightPose();
  threePose.landmarks[0][SIDE_INDICES.right.wrist].visibility = 0.15;
  threePose.landmarks[0][SIDE_INDICES.right.elbow].visibility = 0.20;
  threePose.landmarks[0][SIDE_INDICES.right.ankle].visibility = 0.35;
  const res3 = mapPoseToVeloFitLandmarks(threePose, 800, 600);
  assert.equal(res3.status, 'NO_POSE');
  assert.equal(res3.validCount, 3);
  assert.equal(res3.landmarks, undefined);

  // Exactly 4 valid joints -> SNAPPED_CHECK
  const fourPose = makeSyntheticRightPose();
  fourPose.landmarks[0][SIDE_INDICES.right.wrist].visibility = 0.20;
  fourPose.landmarks[0][SIDE_INDICES.right.elbow].visibility = 0.30;
  const res4 = mapPoseToVeloFitLandmarks(fourPose, 800, 600);
  assert.equal(res4.status, 'SNAPPED_CHECK');
  assert.equal(res4.validCount, 4);
  assert.deepEqual(res4.lowConfidenceKeys, ['wrist', 'elbow']);
  assert.equal(res4.landmarks.wrist.confidenceTier, 'low');
  assert.equal(res4.landmarks.elbow.confidenceTier, 'low');
  assert.equal(res4.landmarks.hip.confidenceTier, 'high');
});

test('pose-postprocessor: clamps OOB coordinates to [0.02, 0.98] and interpolates non-finite joints', () => {
  const pose = makeSyntheticRightPose();
  // Out-of-bounds wrist (within [-0.05, 1.05] for validCount or outside)
  pose.landmarks[0][SIDE_INDICES.right.wrist] = { x: 1.04, y: -0.03, z: -0.2, visibility: 0.90 };
  // Non-finite elbow (between wrist and shoulder) -> should linearly interpolate
  pose.landmarks[0][SIDE_INDICES.right.elbow] = { x: Number.NaN, y: Number.NaN, z: 0, visibility: 0.90 };
  // Non-finite ankle (endpoint) -> template fallback
  pose.landmarks[0][SIDE_INDICES.right.ankle] = { x: Number.POSITIVE_INFINITY, y: 0.9, z: 0, visibility: 0.90 };

  const res = mapPoseToVeloFitLandmarks(pose, 800, 600);
  assert.equal(res.status, 'SNAPPED_CHECK');
  assert.equal(res.validCount, 4);
  assert.equal(res.landmarks.wrist.x, 0.98);
  assert.equal(res.landmarks.wrist.y, 0.02);

  // Elbow interpolated midpoint between raw wrist (1.04, -0.03) and raw shoulder (0.62, 0.36) -> (0.83, 0.165)
  assert.ok(Math.abs(res.landmarks.elbow.x - 0.83) < 1e-6);
  assert.ok(Math.abs(res.landmarks.elbow.y - 0.165) < 1e-6);
  assert.equal(res.landmarks.elbow.visibility, 0);
  assert.equal(res.landmarks.elbow.confidenceTier, 'low');

  // Ankle endpoint fell back cleanly to clamped finite coordinate
  assert.ok(Number.isFinite(res.landmarks.ankle.x));
  assert.ok(res.landmarks.ankle.x >= 0.02 && res.landmarks.ankle.x <= 0.98);
  assert.equal(res.landmarks.ankle.confidenceTier, 'low');
});

test('pose-postprocessor: evaluatePhotoSanity detects CRANK_NOT_BDC, ANKLE_TILT, PARTIAL_FRAMING, TOO_FAR with unit-neutral copy', () => {
  // 1. CRANK_NOT_BDC: opposite ankle is lower (larger y) than camera ankle by > 0.06
  const crankPose = makeSyntheticRightPose().landmarks[0];
  crankPose[SIDE_INDICES.right.ankle].y = 0.72;
  crankPose[SIDE_INDICES.left.ankle] = { x: 0.49, y: 0.86, z: 0.2, visibility: 0.60 };
  const hCrank = evaluatePhotoSanity(crankPose, 'right', true, 800, 600).hints;
  assert.ok(hCrank.some((h) => h.code === 'CRANK_NOT_BDC'));

  // 2. ANKLE_TILT: steep toe-down (> 25 deg)
  const toeDownPose = makeSyntheticRightPose().landmarks[0];
  toeDownPose[SIDE_INDICES.right.heel] = { x: 0.48, y: 0.82, visibility: 0.9 };
  toeDownPose[SIDE_INDICES.right.foot] = { x: 0.55, y: 0.92, visibility: 0.9 }; // > 45 deg toe-down
  const hToe = evaluatePhotoSanity(toeDownPose, 'right', true, 800, 600).hints;
  assert.ok(hToe.some((h) => h.code === 'ANKLE_TILT'));

  // 2b. ANKLE_TILT: heel-drop (< -5 deg)
  const heelDropPose = makeSyntheticRightPose().landmarks[0];
  heelDropPose[SIDE_INDICES.right.heel] = { x: 0.48, y: 0.90, visibility: 0.9 };
  heelDropPose[SIDE_INDICES.right.foot] = { x: 0.56, y: 0.85, visibility: 0.9 }; // negative toe-down
  const hHeel = evaluatePhotoSanity(heelDropPose, 'right', true, 800, 600).hints;
  assert.ok(hHeel.some((h) => h.code === 'ANKLE_TILT'));

  // 3. PARTIAL_FRAMING + TOO_FAR
  const farClippedPose = makeSyntheticRightPose().landmarks[0];
  for (const key of CORE_KEYS) {
    farClippedPose[SIDE_INDICES.right[key]].y = 0.50 + CORE_KEYS.indexOf(key) * 0.02; // span 0.10 < 0.25
  }
  farClippedPose[SIDE_INDICES.right.wrist].x = 1.05; // clipped > 1.02
  const hFarClip = evaluatePhotoSanity(farClippedPose, 'right', true, 800, 600).hints;
  assert.ok(hFarClip.some((h) => h.code === 'PARTIAL_FRAMING'));
  assert.ok(hFarClip.some((h) => h.code === 'TOO_FAR'));

  // Unit-neutrality check: zero raw m / cm / mm in any hint message
  for (const hint of [...hCrank, ...hToe, ...hHeel, ...hFarClip]) {
    assert.doesNotMatch(hint.message, /\b\d+(\.\d+)?\s*(mm|cm|m)\b/i);
  }
});

// ============================================================================
// PART 2: pose-service.js
// ============================================================================

test('pose-service: POSE_STATES has exact 9 states and isValidTaskModelBytes validates real vendored model', async () => {
  assert.deepEqual(Object.keys(POSE_STATES), [
    'IDLE',
    'LOADING_MODEL',
    'DETECTING',
    'SNAPPED_HIGH',
    'SNAPPED_CHECK',
    'NO_POSE',
    'USER_OVERRIDDEN',
    'OFFLINE_MANUAL',
    'RUNTIME_ERROR',
  ]);

  // Verify against the REAL vendored pose_landmarker_full.task (PK\x03\x04 at offset 2!)
  const realModelBuf = await fs.readFile(MODEL_PATH);
  const realBytes = new Uint8Array(realModelBuf.buffer, realModelBuf.byteOffset, realModelBuf.byteLength);
  assert.equal(realBytes.byteLength, 9398198);
  assert.equal(realBytes[0], 0x00);
  assert.equal(realBytes[1], 0x00);
  assert.equal(realBytes[2], 0x50); // 'P'
  assert.equal(realBytes[3], 0x4b); // 'K'
  assert.equal(isValidTaskModelBytes(realBytes, 9398198), true);
  assert.equal(isValidTaskModelBytes(realBytes, 12345), false);

  // Synthetic offset-0 and offset-2 valid, corrupt/truncated invalid
  assert.equal(isValidTaskModelBytes(makeSyntheticTaskBytes(256, 0), 256), true);
  assert.equal(isValidTaskModelBytes(makeSyntheticTaskBytes(256, 2), 256), true);
  assert.equal(isValidTaskModelBytes(new Uint8Array(32)), false);
  assert.equal(isValidTaskModelBytes(new Uint8Array(256)), false);
  assert.equal(isValidTaskModelBytes('not-a-uint8array'), false);
});

test('pose-service: warmCache streams 0..100% progress, deduplicates concurrent calls, handles Cache API hit/QuotaExceeded/corrupt eviction', async () => {
  const synthBytes = makeSyntheticTaskBytes(512, 2);
  let fetchCount = 0;

  // 1. Streaming progress + concurrent deduplication + QuotaExceededError survival
  const quotaCache = makeMemoryCacheStorage({ throwOnPut: true });
  const serviceQuota = createPoseService({
    expectedModelBytes: 512,
    modelUrls: ['https://example.test/model.task'],
    cacheStorage: quotaCache,
    fetchImpl: async () => {
      fetchCount += 1;
      return makeStreamingResponse(synthBytes, { chunkSize: 128, contentLength: 512 });
    },
  });

  const p1 = [];
  const p2 = [];
  const [r1, r2] = await Promise.all([
    serviceQuota.warmCache((pct) => p1.push(pct)),
    serviceQuota.warmCache((pct) => p2.push(pct)),
  ]);
  assert.equal(fetchCount, 1, 'concurrent warmCache calls must share a single fetch');
  assert.equal(r1.byteLength, 512);
  assert.equal(r2.byteLength, 512);
  assert.equal(p1[0], 0);
  assert.equal(p1[p1.length - 1], 100);
  assert.equal(p2[p2.length - 1], 100);
  // Strictly monotonic
  for (let i = 1; i < p1.length; i += 1) {
    assert.ok(p1[i] >= p1[i - 1]);
  }
  serviceQuota.dispose();

  // 2. Compressed Content-Encoding / missing Content-Length still streams 0..100% cleanly
  const compressedProgress = [];
  const serviceComp = createPoseService({
    expectedModelBytes: 512,
    modelUrls: ['https://example.test/model.task'],
    cacheStorage: makeMemoryCacheStorage(),
    fetchImpl: async () => makeStreamingResponse(synthBytes, { chunkSize: 100, contentLength: 150, contentEncoding: 'gzip' }),
  });
  await serviceComp.warmCache((pct) => compressedProgress.push(pct));
  assert.equal(compressedProgress[0], 0);
  assert.equal(compressedProgress[compressedProgress.length - 1], 100);
  serviceComp.dispose();

  // 3. Cache API hit skips network fetch; corrupt cached entry is evicted & re-fetched
  const memCache = makeMemoryCacheStorage();
  const bucket = await memCache.open('velofit-ai-v1');
  // Seed corrupt 128-byte truncated entry
  await bucket.put('https://example.test/model.task', {
    async arrayBuffer() {
      return new Uint8Array(128).buffer;
    },
  });

  let refetchCount = 0;
  const serviceRecover = createPoseService({
    expectedModelBytes: 512,
    modelUrls: ['https://example.test/model.task'],
    cacheStorage: memCache,
    fetchImpl: async () => {
      refetchCount += 1;
      return makeStreamingResponse(synthBytes, { chunkSize: 256, contentLength: 512 });
    },
  });
  const recovered = await serviceRecover.warmCache();
  assert.equal(refetchCount, 1, 'corrupt cache entry must be evicted and re-fetched');
  assert.equal(recovered.fromCache, false);
  serviceRecover.dispose();

  // Second fresh service instance should now hit valid Cache API without fetching
  const serviceHit = createPoseService({
    expectedModelBytes: 512,
    modelUrls: ['https://example.test/model.task'],
    cacheStorage: memCache,
    fetchImpl: async () => {
      throw new Error('Should not fetch on valid cache hit');
    },
  });
  const hit = await serviceHit.warmCache();
  assert.equal(hit.fromCache, true);
  assert.equal(hit.byteLength, 512);
  serviceHit.dispose();
});

test('pose-service: Worker -> Main-Thread CPU fallback preserves non-detached modelBytes', async () => {
  const synthBytes = makeSyntheticTaskBytes(256, 2);
  const calls = [];

  const service = createPoseService({
    expectedModelBytes: 256,
    modelUrls: ['https://example.test/model.task'],
    visionBundleUrls: ['https://example.test/vision.mjs'],
    wasmBaseUrls: ['https://example.test/wasm'],
    cacheStorage: makeMemoryCacheStorage(),
    fetchImpl: async () => makeStreamingResponse(synthBytes),
    prepareImage: async () => ({ width: 729, height: 636, cleanup() {} }),
    adapterFactory: async ({ useWorker, modelBytes }) => {
      calls.push({ useWorker, byteLength: modelBytes.byteLength });
      if (useWorker) {
        // Simulate worker failure after copying/attempting init
        throw new Error('Module Worker unsupported');
      }
      // Verify modelBytes is completely intact (NOT detached!)
      assert.equal(modelBytes.byteLength, 256);
      assert.equal(isValidTaskModelBytes(modelBytes, 256), true);
      return {
        mode: 'main-thread',
        needsBitmap: false,
        async detect() {
          return goldenData.right;
        },
        dispose() {},
      };
    },
  });

  const states = [];
  const res = await service.detect({ width: 729, height: 636 }, { onStateChange: (s) => states.push(s) });
  assert.deepEqual(calls, [
    { useWorker: true, byteLength: 256 },
    { useWorker: false, byteLength: 256 },
  ]);
  assert.deepEqual(states, ['LOADING_MODEL', 'DETECTING', 'SNAPPED_HIGH']);
  assert.equal(res.status, 'SNAPPED_HIGH');
  assert.equal(res.cameraSide, 'right');
  assert.equal(res.facingRight, true);
  service.dispose();
});

test('pose-service: 0x0 image rejected as RUNTIME_ERROR without invoking adapter', async () => {
  let adapterCalled = false;
  const service = createPoseService({
    adapterFactory: async () => {
      adapterCalled = true;
      return { detect: async () => ({ landmarks: [] }) };
    },
  });

  const states = [];
  const res = await service.detect({ width: 0, height: 0 }, { onStateChange: (s) => states.push(s) });
  assert.equal(adapterCalled, false);
  assert.equal(res.status, POSE_STATES.RUNTIME_ERROR);
  assert.equal(res.code, 'INVALID_IMAGE_DIMENSIONS');
  assert.deepEqual(states, [POSE_STATES.RUNTIME_ERROR]);
  service.dispose();
});

test('pose-service: timeout transitions to RUNTIME_ERROR and cleans up timer immediately', async () => {
  const synthBytes = makeSyntheticTaskBytes(256, 2);
  let cleanedUp = false;
  const service = createPoseService({
    expectedModelBytes: 256,
    detectTimeoutMs: 40,
    modelUrls: ['https://example.test/model.task'],
    visionBundleUrls: ['https://example.test/vision.mjs'],
    wasmBaseUrls: ['https://example.test/wasm'],
    cacheStorage: makeMemoryCacheStorage(),
    fetchImpl: async () => makeStreamingResponse(synthBytes),
    prepareImage: async () => ({
      width: 640,
      height: 480,
      cleanup() {
        cleanedUp = true;
      },
    }),
    adapterFactory: async () => ({
      needsBitmap: false,
      detect() {
        // Never resolves within 40ms
        return new Promise(() => {});
      },
      dispose() {},
    }),
  });

  const res = await service.detect({ width: 640, height: 480 });
  assert.equal(res.status, POSE_STATES.RUNTIME_ERROR);
  assert.equal(res.code, 'DETECT_TIMEOUT');
  assert.equal(cleanedUp, true);
  service.dispose();
});

test('pose-service: monotonic requestId race cancellation and isUserOverridden safeguard', async () => {
  const synthBytes = makeSyntheticTaskBytes(256, 2);
  let resolveFirst;
  let callIndex = 0;

  const service = createPoseService({
    expectedModelBytes: 256,
    modelUrls: ['https://example.test/model.task'],
    visionBundleUrls: ['https://example.test/vision.mjs'],
    wasmBaseUrls: ['https://example.test/wasm'],
    cacheStorage: makeMemoryCacheStorage(),
    fetchImpl: async () => makeStreamingResponse(synthBytes),
    prepareImage: async () => ({ width: 729, height: 636, cleanup() {} }),
    adapterFactory: async () => ({
      needsBitmap: false,
      detect() {
        callIndex += 1;
        if (callIndex === 1) {
          return new Promise((resolve) => {
            resolveFirst = resolve;
          });
        }
        return Promise.resolve(goldenData.left);
      },
      dispose() {},
    }),
  });

  // Start first slow request
  const firstStates = [];
  const firstPromise = service.detect({ width: 729, height: 636 }, { onStateChange: (s) => firstStates.push(s) });

  // Wait a microtask tick for first to enter adapter.detect
  await new Promise((r) => setTimeout(r, 10));

  // Start second request which supersedes first
  const secondStates = [];
  const secondRes = await service.detect({ width: 729, height: 636 }, { onStateChange: (s) => secondStates.push(s) });
  assert.equal(secondRes.status, POSE_STATES.SNAPPED_HIGH);
  assert.equal(secondRes.cameraSide, 'left');

  // Now resolve the stale first request — must return STALE and not emit SNAPPED_HIGH
  resolveFirst(goldenData.right);
  const firstRes = await firstPromise;
  assert.equal(firstRes.stale, true);
  assert.equal(firstRes.status, 'STALE');
  assert.equal(service.getState(), POSE_STATES.SNAPPED_HIGH);

  // Test isUserOverridden safeguard (function returning true)
  const overrideStates = [];
  const overriddenRes = await service.detect(
    { width: 729, height: 636 },
    {
      onStateChange: (s) => overrideStates.push(s),
      isUserOverridden: () => true,
    }
  );
  assert.equal(overriddenRes.status, POSE_STATES.USER_OVERRIDDEN);
  assert.equal(service.getState(), POSE_STATES.USER_OVERRIDDEN);
  assert.deepEqual(overrideStates, [POSE_STATES.USER_OVERRIDDEN]);

  // Test isUserOverridden flipping to true DURING detect()
  let draggedMidFlight = false;
  const midFlightRes = await service.detect(
    { width: 729, height: 636 },
    {
      onStateChange: (s) => {
        if (s === POSE_STATES.DETECTING) draggedMidFlight = true;
      },
      isUserOverridden: () => draggedMidFlight,
    }
  );
  assert.equal(midFlightRes.status, POSE_STATES.USER_OVERRIDDEN);
  assert.equal(midFlightRes.candidateResult?.status, 'SNAPPED_HIGH');

  service.dispose();
});

test('pose-service: OFFLINE_MANUAL vs RUNTIME_ERROR classification and dispose() idempotency', async () => {
  // 1. Offline / network error -> OFFLINE_MANUAL
  const offlineService = createPoseService({
    modelUrls: ['https://example.test/model.task'],
    cacheStorage: makeMemoryCacheStorage(),
    isOnline: () => false,
    fetchImpl: async () => {
      throw new TypeError('Failed to fetch');
    },
    prepareImage: async () => ({ width: 640, height: 480, cleanup() {} }),
  });

  const offRes = await offlineService.detect({ width: 640, height: 480 });
  assert.equal(offRes.status, POSE_STATES.OFFLINE_MANUAL);
  assert.equal(offlineService.getState(), POSE_STATES.OFFLINE_MANUAL);
  offlineService.dispose();

  // 2. Corrupt zip bytes from server while online -> RUNTIME_ERROR
  const corruptService = createPoseService({
    expectedModelBytes: 256,
    modelUrls: ['https://example.test/corrupt.task'],
    cacheStorage: makeMemoryCacheStorage(),
    isOnline: () => true,
    fetchImpl: async () => makeStreamingResponse(new Uint8Array(256)), // all zeros, no ZIP headers
    prepareImage: async () => ({ width: 640, height: 480, cleanup() {} }),
  });
  const corruptRes = await corruptService.detect({ width: 640, height: 480 });
  assert.equal(corruptRes.status, POSE_STATES.RUNTIME_ERROR);
  assert.equal(corruptRes.code, 'CORRUPT_MODEL_BYTES');
  corruptService.dispose();

  // 3. dispose() idempotency
  let disposeCount = 0;
  const synthBytes = makeSyntheticTaskBytes(256, 2);
  const dispService = createPoseService({
    expectedModelBytes: 256,
    modelUrls: ['https://example.test/model.task'],
    visionBundleUrls: ['https://example.test/vision.mjs'],
    wasmBaseUrls: ['https://example.test/wasm'],
    cacheStorage: makeMemoryCacheStorage(),
    fetchImpl: async () => makeStreamingResponse(synthBytes),
    prepareImage: async () => ({ width: 729, height: 636, cleanup() {} }),
    adapterFactory: async () => ({
      needsBitmap: false,
      detect: async () => goldenData.right,
      dispose() {
        disposeCount += 1;
      },
    }),
  });

  await dispService.detect({ width: 729, height: 636 });
  assert.equal(dispService.getState(), POSE_STATES.SNAPPED_HIGH);
  dispService.dispose();
  dispService.dispose(); // idempotent second call
  assert.equal(disposeCount, 1);
  assert.equal(dispService.getState(), POSE_STATES.IDLE);
});

test('pose-service: worker adapterFactory detaching modelBytes.buffer preserves intact bytes for main-thread fallback', async () => {
  const synthBytes = makeSyntheticTaskBytes(512, 2);
  const attempts = [];
  let mainThreadByteLength = -1;
  let mainThreadBytesIntact = false;

  const service = createPoseService({
    expectedModelBytes: 512,
    modelUrls: ['https://example.test/model.task'],
    visionBundleUrls: ['https://example.test/vision.mjs'],
    wasmBaseUrls: ['https://example.test/wasm'],
    cacheStorage: makeMemoryCacheStorage(),
    fetchImpl: async () => makeStreamingResponse(synthBytes),
    prepareImage: async () => ({ width: 729, height: 636, cleanup() {} }),
    adapterFactory: async ({ useWorker, modelBytes }) => {
      attempts.push(useWorker ? 'worker' : 'main-thread');
      if (useWorker) {
        // Simulate worker postMessage transferring and detaching the ArrayBuffer before failing
        structuredClone(modelBytes.buffer, { transfer: [modelBytes.buffer] });
        assert.equal(modelBytes.byteLength, 0, 'Worker attempt buffer should be detached');
        throw new Error('Worker initialization failed after buffer transfer');
      }
      mainThreadByteLength = modelBytes.byteLength;
      mainThreadBytesIntact = isValidTaskModelBytes(modelBytes, 512);
      return {
        mode: 'main-thread',
        needsBitmap: false,
        detect: async () => goldenData.right,
        dispose() {},
      };
    },
  });

  const res = await service.detect({ width: 729, height: 636 });
  assert.deepEqual(attempts, ['worker', 'main-thread']);
  assert.equal(mainThreadByteLength, 512);
  assert.equal(mainThreadBytesIntact, true);
  assert.equal(res.status, POSE_STATES.SNAPPED_HIGH);
  assert.equal(service.getState(), POSE_STATES.SNAPPED_HIGH);

  service.dispose();
});

test('pose-service: dispose() mid-detection cancels hanging adapter timeout immediately and returns STALE', async () => {
  const synthBytes = makeSyntheticTaskBytes(256, 2);
  let onDetectStarted = null;
  const detectStarted = new Promise((resolve) => {
    onDetectStarted = resolve;
  });
  let adapterDisposeCalls = 0;

  const service = createPoseService({
    expectedModelBytes: 256,
    detectTimeoutMs: 15000,
    modelUrls: ['https://example.test/model.task'],
    visionBundleUrls: ['https://example.test/vision.mjs'],
    wasmBaseUrls: ['https://example.test/wasm'],
    cacheStorage: makeMemoryCacheStorage(),
    fetchImpl: async () => makeStreamingResponse(synthBytes),
    prepareImage: async () => ({ width: 729, height: 636, cleanup() {} }),
    adapterFactory: async () => ({
      mode: 'main-thread',
      needsBitmap: false,
      detect: () => {
        onDetectStarted();
        return new Promise(() => {}); // Non-cooperative hanging adapter
      },
      dispose() {
        adapterDisposeCalls += 1;
      },
    }),
  });

  const detectPromise = service.detect({ width: 729, height: 636 });
  await detectStarted;

  const t0 = Date.now();
  service.dispose();
  const res = await detectPromise;
  const elapsedMs = Date.now() - t0;

  assert.equal(res.status, 'STALE');
  assert.equal(res.stale, true);
  assert.equal(service.getState(), POSE_STATES.IDLE);
  assert.equal(adapterDisposeCalls, 1);
  assert.ok(elapsedMs < 200, `Expected detect() to settle immediately on dispose(), took ${elapsedMs} ms`);
});

test('pose-postprocessor: mapPoseToVeloFitLandmarks skips ANKLE_TILT when imageWidth/imageHeight are invalid (0 or NaN)', () => {
  const pose = makeSyntheticRightPose();
  // OOB steeply tilted foot landmarks that would trigger ANKLE_TILT if invalid dims were coerced to 1
  pose.landmarks[0][SIDE_INDICES.right.heel] = { x: 0.0, y: 0.5, z: -0.22, visibility: 0.95, presence: 0.99 };
  pose.landmarks[0][SIDE_INDICES.right.foot] = { x: 2.0, y: 2.0, z: -0.22, visibility: 0.95, presence: 0.99 };

  const resZero = mapPoseToVeloFitLandmarks(pose, 0, 0);
  assert.equal(resZero.hints.some((h) => h.code === 'ANKLE_TILT'), false);

  const resNaN = mapPoseToVeloFitLandmarks(pose, Number.NaN, 640);
  assert.equal(resNaN.hints.some((h) => h.code === 'ANKLE_TILT'), false);

  // Sanity control: valid dimensions DO detect ANKLE_TILT on the same tilted foot
  const resValid = mapPoseToVeloFitLandmarks(pose, 960, 640);
  assert.equal(resValid.hints.some((h) => h.code === 'ANKLE_TILT'), true);
});

test('pose-service: warmCache fetches primary Heavy URL even when fallback Full URL is already cached', async () => {
  const HEAVY_URL = 'https://example.test/pose_landmarker_heavy.task';
  const LOCAL_FULL_URL = 'https://local.test/pose_landmarker_full.task';
  const synthFull = makeSyntheticTaskBytes(256, 2);
  const synthHeavy = makeSyntheticTaskBytes(512, 2);

  const memCache = makeMemoryCacheStorage();
  const bucket = await memCache.open('velofit-ai-v1');
  await bucket.put(LOCAL_FULL_URL, {
    async arrayBuffer() {
      return synthFull.slice().buffer;
    },
  });

  const fetchedUrls = [];
  const service = createPoseService({
    expectedModelBytes: null,
    modelUrls: [HEAVY_URL, LOCAL_FULL_URL],
    cacheStorage: memCache,
    fetchImpl: async (url) => {
      fetchedUrls.push(url);
      if (url === HEAVY_URL) {
        return makeStreamingResponse(synthHeavy, { chunkSize: 256, contentLength: 512 });
      }
      throw new Error(`Unexpected fetch for ${url}`);
    },
  });

  const res = await service.warmCache();
  assert.deepEqual(fetchedUrls, [HEAVY_URL]);
  assert.equal(res.fromCache, false);
  assert.equal(res.byteLength, 512);
  assert.equal(res.url, HEAVY_URL);
  assert.deepEqual(service.getModelInfo(), {
    url: HEAVY_URL,
    byteLength: 512,
    isHeavy: true,
    fromCache: false,
    delegate: null,
  });

  const heavyCached = await bucket.match(HEAVY_URL);
  assert.ok(heavyCached, 'Heavy model should now be cached under HEAVY_URL');
  const heavyCachedBuf = new Uint8Array(await heavyCached.arrayBuffer());
  assert.equal(heavyCachedBuf.byteLength, 512);

  service.dispose();
});

test('pose-service: warmCache offline fallback to cached Full model does NOT poison Heavy cache key', async () => {
  const HEAVY_URL = 'https://example.test/pose_landmarker_heavy.task';
  const LOCAL_FULL_URL = 'https://local.test/pose_landmarker_full.task';
  const synthFull = makeSyntheticTaskBytes(256, 2);

  const memCache = makeMemoryCacheStorage();
  const bucket = await memCache.open('velofit-ai-v1');
  await bucket.put(LOCAL_FULL_URL, {
    async arrayBuffer() {
      return synthFull.slice().buffer;
    },
  });

  const service = createPoseService({
    expectedModelBytes: null,
    modelUrls: [HEAVY_URL, LOCAL_FULL_URL],
    cacheStorage: memCache,
    isOnline: () => false,
    fetchImpl: async () => {
      throw new Error('Failed to fetch (offline)');
    },
  });

  const res = await service.warmCache();
  assert.equal(res.fromCache, true);
  assert.equal(res.url, LOCAL_FULL_URL);
  assert.equal(res.byteLength, 256);
  assert.deepEqual(service.getModelInfo(), {
    url: LOCAL_FULL_URL,
    byteLength: 256,
    isHeavy: false,
    fromCache: true,
    delegate: null,
  });

  const poisonedHeavy = await bucket.match(HEAVY_URL);
  assert.equal(poisonedHeavy, undefined, 'Fallback Full model must NOT poison HEAVY_URL cache slot');

  service.dispose();
});


