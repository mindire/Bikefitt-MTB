import test from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzeCapturedFrames,
  applySoftCyclingPhysics,
  fitCrankCircle,
  refineYellowTapeMarkers,
  solveViterbiLegTrack
} from '../js/video-analyzer.js';
import { computeFitConfidence, mergeBikeCalibration } from '../js/biomechanics.js';

function makeMockCanvas(width, height, drawFn) {
  const buf = new Uint8ClampedArray(width * height * 4);
  const fillPixel = (x, y, r, g, b) => {
    const ix = Math.round(x);
    const iy = Math.round(y);
    if (ix < 0 || ix >= width || iy < 0 || iy >= height) return;
    const idx = (iy * width + ix) * 4;
    buf[idx] = r;
    buf[idx + 1] = g;
    buf[idx + 2] = b;
    buf[idx + 3] = 255;
  };
  const fillRect = (x, y, w, h, r, g, b) => {
    for (let py = y; py < y + h; py++) {
      for (let px = x; px < x + w; px++) {
        fillPixel(px, py, r, g, b);
      }
    }
  };
  drawFn({ fillRect, fillPixel, buf });

  return {
    width,
    height,
    getContext() {
      return {
        getImageData(sx, sy, sw, sh) {
          const out = new Uint8ClampedArray(sw * sh * 4);
          for (let py = 0; py < sh; py++) {
            for (let px = 0; px < sw; px++) {
              const gx = Math.max(0, Math.min(width - 1, sx + px));
              const gy = Math.max(0, Math.min(height - 1, sy + py));
              const sIdx = (gy * width + gx) * 4;
              const dIdx = (py * sw + px) * 4;
              out[dIdx] = buf[sIdx];
              out[dIdx + 1] = buf[sIdx + 1];
              out[dIdx + 2] = buf[sIdx + 2];
              out[dIdx + 3] = buf[sIdx + 3];
            }
          }
          return { data: out };
        }
      };
    }
  };
}

test('fitCrankCircle recovers exact center & radius with radial outlier rejection', () => {
  const cxTrue = 310;
  const cyTrue = 278;
  const rTrue = 68;
  const pts = [];
  for (let i = 0; i < 210; i++) {
    const th = (i / 210) * Math.PI * 6;
    const jitter = ((i % 5) - 2) * 0.45;
    let rad = rTrue + jitter;
    if (i === 25 || i === 80 || i === 130 || i === 180) rad += 44; // radial outliers
    pts.push({ x: cxTrue + Math.cos(th) * rad, y: cyTrue + Math.sin(th) * rad });
  }

  const circle = fitCrankCircle(pts);
  assert.ok(circle, 'fitCrankCircle should return a fitted circle');
  assert.ok(Math.abs(circle.cx - cxTrue) < 2.0, `cx mismatch: ${circle.cx}`);
  assert.ok(Math.abs(circle.cy - cyTrue) < 2.0, `cy mismatch: ${circle.cy}`);
  assert.ok(Math.abs(circle.r - rTrue) < 2.0, `r mismatch: ${circle.r}`);
  assert.ok(circle.inlierRatio >= 0.95, `inlierRatio too low: ${circle.inlierRatio}`);

  // Degenerate stationary/collinear inputs should return null
  assert.equal(fitCrankCircle([{ x: 100, y: 100 }, { x: 101, y: 100 }]), null);
  const collinear = Array.from({ length: 12 }, (_, i) => ({ x: 100 + i * 10, y: 200 }));
  assert.equal(fitCrankCircle(collinear), null);
});

test('solveViterbiLegTrack repairs 6 consecutive swapped leg frames cleanly', () => {
  const n = 36;
  const rawDetections = [];
  const trueKnees = [];
  const trueAnkles = [];

  for (let i = 0; i < n; i++) {
    const phase = (i / n) * Math.PI * 2;
    const oppPhase = phase + Math.PI;

    const rHip = { x: 0.42, y: 0.40, visibility: 0.95 };
    const lHip = { x: 0.41, y: 0.40, visibility: 0.85 };
    const rKnee = { x: 0.50 + 0.06 * Math.cos(phase), y: 0.56 + 0.05 * Math.sin(phase), visibility: 0.9 };
    const lKnee = { x: 0.50 + 0.06 * Math.cos(oppPhase), y: 0.56 + 0.05 * Math.sin(oppPhase), visibility: 0.8 };
    const rAnkle = { x: 0.47 + 0.09 * Math.cos(phase), y: 0.75 + 0.11 * Math.sin(phase), visibility: 0.9 };
    const lAnkle = { x: 0.47 + 0.09 * Math.cos(oppPhase), y: 0.75 + 0.11 * Math.sin(oppPhase), visibility: 0.8 };
    const rHeel = { x: rAnkle.x - 0.02, y: rAnkle.y + 0.01, visibility: 0.85 };
    const lHeel = { x: lAnkle.x - 0.02, y: lAnkle.y + 0.01, visibility: 0.8 };
    const rFoot = { x: rAnkle.x + 0.05, y: rAnkle.y + 0.01, visibility: 0.85 };
    const lFoot = { x: lAnkle.x + 0.05, y: lAnkle.y + 0.01, visibility: 0.8 };

    trueKnees.push(rKnee);
    trueAnkles.push(rAnkle);

    const rawPose = new Array(33).fill(null).map(() => ({ x: 0.5, y: 0.5, visibility: 0.5 }));
    rawPose[23] = lHip;
    rawPose[24] = rHip;
    const swapped = i >= 12 && i <= 17; // 6 consecutive frames swapped left<->right
    rawPose[25] = swapped ? rKnee : lKnee;
    rawPose[26] = swapped ? lKnee : rKnee;
    rawPose[27] = swapped ? rAnkle : lAnkle;
    rawPose[28] = swapped ? lAnkle : rAnkle;
    rawPose[29] = swapped ? rHeel : lHeel;
    rawPose[30] = swapped ? lHeel : rHeel;
    rawPose[31] = swapped ? rFoot : lFoot;
    rawPose[32] = swapped ? lFoot : rFoot;

    rawDetections.push({
      _rawPose: rawPose,
      landmarks: { hip: rHip, knee: rawPose[26], ankle: rawPose[28] },
      extraLandmarks: { heel: rawPose[30], foot: rawPose[32] }
    });
  }

  const out = solveViterbiLegTrack(rawDetections, 'right', 640, 480);
  assert.equal(out.swapsFixed, 6, `Expected 6 consecutive swapped frames fixed, got ${out.swapsFixed}`);
  for (let i = 12; i <= 17; i++) {
    assert.ok(out.resolved[i].swappedKnee, `Frame ${i} knee should be flagged swapped`);
    assert.ok(out.resolved[i].swappedAnkle, `Frame ${i} ankle should be flagged swapped`);
    assert.ok(Math.hypot(out.resolved[i].ankle.x - trueAnkles[i].x, out.resolved[i].ankle.y - trueAnkles[i].y) < 0.005);
    assert.ok(Math.hypot(out.resolved[i].knee.x - trueKnees[i].x, out.resolved[i].knee.y - trueKnees[i].y) < 0.005);
  }
});

test('applySoftCyclingPhysics fixes ankle orbit & knee bone spikes while preserving hip bounce', () => {
  const frames = [];
  const hipYs = [];
  const L1 = 135; // constant thigh px
  const L2 = 135; // constant shin px
  const W = 640;
  const H = 480;
  for (let i = 0; i < 40; i++) {
    const phase = (i / 40) * Math.PI * 4;
    const hipY = 0.28 + Math.sin(phase) * 0.015; // real vertical hip bounce (~1.5% height)
    hipYs.push(hipY);
    const hip = { x: 0.40, y: hipY, label: 'Hip' };
    const ankle = { x: 0.46 + 0.095 * Math.cos(phase), y: 0.72 + 0.13 * Math.sin(phase), label: 'Ankle' };
    // Exact 2-bone IK knee forward (+x)
    const hx = hip.x * W;
    const hy = hip.y * H;
    const ax = ankle.x * W;
    const ay = ankle.y * H;
    const dx = ax - hx;
    const dy = ay - hy;
    const d = Math.min(L1 + L2 - 2, Math.hypot(dx, dy));
    const midX = hx + dx * 0.5;
    const midY = hy + dy * 0.5;
    const perpX = dy / Math.max(1, d);
    const perpY = -dx / Math.max(1, d);
    const hProj = Math.sqrt(Math.max(1, L1 * L1 - (d * 0.5) * (d * 0.5)));
    const knee = { x: (midX + perpX * hProj) / W, y: (midY + perpY * hProj) / H, label: 'Knee' };
    frames.push({ landmarks: { hip, knee, ankle } });
  }

  const cleanAnkle12 = { ...frames[12].landmarks.ankle };
  const cleanKnee22 = { ...frames[22].landmarks.knee };
  // Inject radial ankle glitch & knee bone spike
  frames[12].landmarks.ankle = { ...cleanAnkle12, x: clampTest(cleanAnkle12.x + 0.22), y: clampTest(cleanAnkle12.y - 0.18) };
  frames[22].landmarks.knee = { ...cleanKnee22, x: clampTest(cleanKnee22.x + 0.24), y: clampTest(cleanKnee22.y - 0.20) };

  const res = applySoftCyclingPhysics(frames, W, H);
  assert.ok(res.crankCircle, 'Should produce fitted crankCircle');
  assert.ok(res.ankleOutliersFixed >= 1, 'Should repair radial ankle glitch');
  assert.ok(res.kneeOutliersFixed >= 1, 'Should repair knee bone spike');
  assert.ok(res.glitchesFixed >= 2);
  assert.ok(Math.hypot(frames[12].landmarks.ankle.x - cleanAnkle12.x, frames[12].landmarks.ankle.y - cleanAnkle12.y) < 0.03);
  assert.ok(Math.hypot(frames[22].landmarks.knee.x - cleanKnee22.x, frames[22].landmarks.knee.y - cleanKnee22.y) < 0.03);

  // Verify real hip bounce was untouched
  for (let i = 0; i < 40; i++) {
    assert.equal(frames[i].landmarks.hip.y, hipYs[i], `Hip bounce at frame ${i} must remain untouched`);
  }
});

function clampTest(v) {
  return Math.max(0.02, Math.min(0.98, v));
}

test('refineYellowTapeMarkers locks indoor yellow tape dot and rejects beige wall & large yellow stripe', () => {
  const w = 320;
  const h = 240;
  // Hip dot at (96, 90), Knee large stripe across ROI at (160, 130), Ankle dot shifted +5px right at (150, 190)
  const canvas = makeMockCanvas(w, h, ({ fillRect }) => {
    // Paint entire backdrop warm beige drywall (R=210, G=190, B=155 -> low chroma & saturation)
    fillRect(0, 0, w, h, 210, 190, 155);
    // Compact indoor warm-LED yellow dot near Hip (10x10 px around x=100, y=94)
    fillRect(96, 90, 9, 9, 195, 172, 44);
    // Elongated wall tape/trim stripe right through Knee ROI (x=140..179 -> 38x5 px, >68% of ROI & >2.5x elongated)
    fillRect(142, 128, 36, 5, 240, 226, 42);
    // Compact indoor yellow dot near Ankle (8x8 px centered at 151, 189)
    fillRect(147, 185, 8, 8, 220, 200, 38);
  });

  const landmarks = {
    hip: { x: 96 / w, y: 90 / h, source: 'ai', confidence: 0.9 },
    knee: { x: 160 / w, y: 130 / h, source: 'ai', confidence: 0.9 },
    ankle: { x: 146 / w, y: 189 / h, source: 'ai', confidence: 0.9 },
    shoulder: { x: 0.55, y: 0.2, source: 'ai', confidence: 0.9 },
    elbow: { x: 0.6, y: 0.3, source: 'ai', confidence: 0.9 },
    wrist: { x: 0.65, y: 0.35, source: 'ai', confidence: 0.9 }
  };

  const refined = refineYellowTapeMarkers(landmarks, canvas, null);
  assert.equal(refined.hip.tapeLocked, true, 'Hip compact indoor yellow dot should lock');
  assert.ok(Math.abs(refined.hip.x * w - 100) < 1.5, 'Hip x should snap to compact dot centroid (~100px)');
  assert.equal(Boolean(refined.knee.tapeLocked), false, 'Elongated yellow stripe should be rejected by BFS filter');
  assert.equal(refined.ankle.tapeLocked, true, 'Ankle compact indoor yellow dot should lock');
  assert.ok(refined.ankle.x > landmarks.ankle.x, 'Ankle should snap right toward yellow dot center');

  // Verify pure beige wall frame does NOT lock any joint
  const beigeCanvas = makeMockCanvas(w, h, ({ fillRect }) => fillRect(0, 0, w, h, 210, 190, 155));
  const noLock = refineYellowTapeMarkers(landmarks, beigeCanvas, null);
  assert.equal(Boolean(noLock.hip.tapeLocked), false);
  assert.equal(Boolean(noLock.ankle.tapeLocked), false);
});

test('analyzeCapturedFrames supports AbortSignal cancellation cleanly', async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () =>
      analyzeCapturedFrames([{ image: {}, timeSec: 0 }], 640, 480, { detect: async () => ({}) }, {
        signal: controller.signal
      }),
    (err) => err?.name === 'AbortError'
  );

  // Mid-stream cancellation after 2 detect calls
  const midCtrl = new AbortController();
  let calls = 0;
  const mockPose = {
    async detect() {
      calls += 1;
      if (calls === 2) midCtrl.abort();
      return { status: 'NO_POSE' };
    }
  };
  const fakeFrames = Array.from({ length: 10 }, (_, i) => ({ image: {}, timeSec: i / 30 }));
  await assert.rejects(
    () => analyzeCapturedFrames(fakeFrames, 640, 480, mockPose, { signal: midCtrl.signal }),
    (err) => err?.name === 'AbortError'
  );
  assert.equal(calls, 2);
});

test('mergeBikeCalibration & computeFitConfidence enforce auto_crank composition and bonus rules', () => {
  const levelCal = {
    mode: 'level',
    scaleMode: null,
    mmPerPx: null,
    tiltRad: 0.04,
    tiltDeg: 2.3,
    hasAutoLevel: true
  };
  const autoCrank = {
    mode: 'auto_crank',
    scaleMode: 'auto_crank',
    referenceMm: 172.5,
    mmPerPx: 2.45
  };

  // Level + auto_crank compose cleanly
  const composed = mergeBikeCalibration(levelCal, autoCrank);
  assert.equal(composed.mode, 'auto_crank+level');
  assert.equal(composed.scaleMode, 'auto_crank');
  assert.equal(composed.mmPerPx, 2.45);
  assert.equal(composed.hasAutoLevel, true);

  // Manual rim replaces auto_crank while preserving level
  const manualRim = {
    mode: 'rim',
    scaleMode: 'rim',
    referenceMm: 622,
    mmPerPx: 2.52,
    p1: { x: 0.2, y: 0.6 },
    p2: { x: 0.4, y: 0.6 },
    hasAutoLevel: false
  };
  const replaced = mergeBikeCalibration(composed, manualRim);
  assert.equal(replaced.mode, 'rim+level');
  assert.equal(replaced.scaleMode, 'rim');
  assert.equal(replaced.mmPerPx, 2.52);
  assert.equal(replaced.hasAutoLevel, true);

  // Auto-crank must NOT overwrite an existing manual calibration
  assert.equal(mergeBikeCalibration(replaced, autoCrank), replaced);

  // computeFitConfidence must NOT award +10 manual calibration bonus for auto_crank
  const confAuto = computeFitConfidence({
    isDynamic: true,
    strokeCount: 6,
    peakExtSdDeg: 1.4,
    calibration: composed
  });
  assert.equal(
    confAuto.factors.some((f) => f.key === 'not_calibrated'),
    true,
    'auto_crank should not award manual calibration bonus'
  );

  const confManual = computeFitConfidence({
    isDynamic: true,
    strokeCount: 6,
    peakExtSdDeg: 1.4,
    calibration: replaced
  });
  assert.equal(
    confManual.factors.some((f) => f.key === 'calibrated' && f.pts === 10),
    true,
    'manual rim should award +10 calibration bonus'
  );
});
