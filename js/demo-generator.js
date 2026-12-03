/**
 * VeloFit v2.0 — Calibrated Demo Rider & Sample Before/After Generator
 *
 * Works identically in Browser (Canvas 2D JPEG data URL) and headless Node
 * (self-contained SVG base64 data URL fallback).
 */

import { LANDMARK_META } from './kb.js';
import {
  computeMetrics,
  computeFitScore,
  generateRecommendations,
  extractPainRisks,
  mirrorLandmarks
} from './biomechanics.js';

const DEMO_WIDTH = 960;
const DEMO_HEIGHT = 640;

const PRESETS = {
  road: {
    bikeType: 'road_endurance',
    label: 'Road Endurance — Low Saddle & Long Reach',
    isMtb: false,
    coords: {
      wrist:    { x: 0.6579, y: 0.3622 },
      elbow:    { x: 0.5668, y: 0.3178 },
      shoulder: { x: 0.4808, y: 0.2241 },
      hip:      { x: 0.3763, y: 0.3983 },
      knee:     { x: 0.4590, y: 0.5630 },
      ankle:    { x: 0.4500, y: 0.7563 }
    }
  },
  mtb: {
    bikeType: 'mtb_trail',
    label: 'MTB Trail — High Saddle & Locked Elbows',
    isMtb: true,
    coords: {
      wrist:    { x: 0.5794, y: 0.4077 },
      elbow:    { x: 0.5000, y: 0.3274 },
      shoulder: { x: 0.4236, y: 0.2167 },
      hip:      { x: 0.3318, y: 0.4063 },
      knee:     { x: 0.4164, y: 0.5688 },
      ankle:    { x: 0.4563, y: 0.7531 }
    }
  },
  road_optimal: {
    bikeType: 'road_endurance',
    label: 'Road Endurance — Dialed Optimal Fit',
    isMtb: false,
    coords: {
      wrist:    { x: 0.6184, y: 0.3924 },
      elbow:    { x: 0.5316, y: 0.3317 },
      shoulder: { x: 0.4564, y: 0.2190 },
      hip:      { x: 0.3560, y: 0.3985 },
      knee:     { x: 0.4387, y: 0.5632 },
      ankle:    { x: 0.4500, y: 0.7563 }
    }
  }
};

function resolvePresetKey(type) {
  if (type === 'mtb' || type === 'mtb_trail' || type === 'mtb_xc') return 'mtb';
  if (type === 'road_optimal') return 'road_optimal';
  return 'road';
}

function cloneLandmarks(coords, source = 'demo') {
  const out = {};
  for (const [key, pt] of Object.entries(coords)) {
    out[key] = {
      x: pt.x,
      y: pt.y,
      label: LANDMARK_META[key]?.label || key,
      source,
      confidence: 1.0
    };
  }
  return out;
}

function toBase64Utf8(str) {
  if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
    return Buffer.from(str, 'utf8').toString('base64');
  }
  if (typeof btoa === 'function') {
    return btoa(unescape(encodeURIComponent(str)));
  }
  return '';
}

function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderSvgDataUrl(preset, landmarks) {
  const px = (k) => ({
    x: Math.round(landmarks[k].x * DEMO_WIDTH),
    y: Math.round(landmarks[k].y * DEMO_HEIGHT)
  });

  const W = px('wrist');
  const E = px('elbow');
  const S = px('shoulder');
  const H = px('hip');
  const K = px('knee');
  const A = px('ankle');

  const bb = { x: 435, y: 430 };
  const seatTop = { x: H.x + 8, y: H.y + 24 };
  const headTop = { x: preset.isMtb ? 620 : 635, y: preset.isMtb ? 245 : 255 };
  const headX = S.x + 36;
  const headY = S.y - 34;
  const tireWidth = preset.isMtb ? 16 : 10;
  const accent = preset.isMtb ? '#22c55e' : '#38bdf8';

  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${DEMO_WIDTH} ${DEMO_HEIGHT}" width="${DEMO_WIDTH}" height="${DEMO_HEIGHT}">`,
    '<defs><linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">',
    '<stop offset="0%" stop-color="#1e293b"/><stop offset="100%" stop-color="#0f172a"/>',
    '</linearGradient></defs>',
    `<rect width="${DEMO_WIDTH}" height="${DEMO_HEIGHT}" fill="url(#bg)"/>`,
    '<line x1="60" y1="535" x2="900" y2="535" stroke="#334155" stroke-width="3"/>',
    // Wheels
    `<circle cx="255" cy="430" r="105" fill="none" stroke="#475569" stroke-width="${tireWidth}"/>`,
    '<circle cx="255" cy="430" r="95" fill="none" stroke="#94a3b8" stroke-width="3"/>',
    '<circle cx="255" cy="430" r="10" fill="#cbd5e1"/>',
    `<circle cx="705" cy="430" r="105" fill="none" stroke="#475569" stroke-width="${tireWidth}"/>`,
    '<circle cx="705" cy="430" r="95" fill="none" stroke="#94a3b8" stroke-width="3"/>',
    '<circle cx="705" cy="430" r="10" fill="#cbd5e1"/>',
    // Frame
    `<g stroke="${accent}" stroke-width="7" stroke-linecap="round" stroke-linejoin="round" fill="none">`,
    `<line x1="255" y1="430" x2="${bb.x}" y2="${bb.y}"/>`,
    `<line x1="255" y1="430" x2="${seatTop.x}" y2="${seatTop.y}"/>`,
    `<line x1="${bb.x}" y1="${bb.y}" x2="${seatTop.x}" y2="${seatTop.y}"/>`,
    `<line x1="${seatTop.x}" y1="${seatTop.y}" x2="${headTop.x}" y2="${headTop.y}"/>`,
    `<line x1="${bb.x}" y1="${bb.y}" x2="${headTop.x}" y2="${headTop.y}"/>`,
    `<line x1="${headTop.x}" y1="${headTop.y}" x2="705" y2="430"/>`,
    '</g>',
    // Crank & saddle & cockpit
    `<line x1="${bb.x}" y1="${bb.y}" x2="${A.x}" y2="${A.y}" stroke="#cbd5e1" stroke-width="6" stroke-linecap="round"/>`,
    `<line x1="${H.x - 24}" y1="${H.y + 18}" x2="${H.x + 28}" y2="${H.y + 18}" stroke="#e2e8f0" stroke-width="8" stroke-linecap="round"/>`,
    `<line x1="${headTop.x}" y1="${headTop.y}" x2="${W.x}" y2="${W.y}" stroke="#cbd5e1" stroke-width="6" stroke-linecap="round"/>`,
    // Rider silhouette
    '<g stroke="#e2e8f0" stroke-width="18" stroke-linecap="round" stroke-linejoin="round" fill="none">',
    `<polyline points="${H.x},${H.y} ${K.x},${K.y} ${A.x},${A.y}"/>`,
    `<line x1="${H.x}" y1="${H.y}" x2="${S.x}" y2="${S.y}"/>`,
    `<polyline points="${S.x},${S.y} ${E.x},${E.y} ${W.x},${W.y}"/>`,
    '</g>',
    // Shoe & helmet
    `<line x1="${A.x - 10}" y1="${A.y + 12}" x2="${A.x + 34}" y2="${A.y + 18}" stroke="#38bdf8" stroke-width="10" stroke-linecap="round"/>`,
    `<circle cx="${headX}" cy="${headY}" r="26" fill="#e2e8f0"/>`,
    `<path d="M ${headX - 28} ${headY - 4} Q ${headX} ${headY - 38} ${headX + 32} ${headY - 2}" fill="${accent}"/>`,
    // Studio badge
    '<rect x="24" y="24" width="380" height="36" rx="10" fill="#0f172a" fill-opacity="0.78" stroke="#334155"/>',
    `<text x="40" y="47" fill="#f8fafc" font-family="system-ui,sans-serif" font-size="15" font-weight="600">Demo Rider · ${escapeXml(preset.label)}</text>`,
    '</svg>'
  ].join('');

  return `data:image/svg+xml;base64,${toBase64Utf8(svg)}`;
}

function renderCanvasDataUrl(preset, landmarks) {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    return null;
  }

  let canvas;
  let ctx;
  try {
    canvas = document.createElement('canvas');
    canvas.width = DEMO_WIDTH;
    canvas.height = DEMO_HEIGHT;
    ctx = canvas.getContext('2d');
  } catch {
    return null;
  }

  if (!ctx) return null;

  const px = (k) => ({
    x: landmarks[k].x * DEMO_WIDTH,
    y: landmarks[k].y * DEMO_HEIGHT
  });

  const W = px('wrist');
  const E = px('elbow');
  const S = px('shoulder');
  const H = px('hip');
  const K = px('knee');
  const A = px('ankle');

  const bb = { x: 435, y: 430 };
  const seatTop = { x: H.x + 8, y: H.y + 24 };
  const headTop = { x: preset.isMtb ? 620 : 635, y: preset.isMtb ? 245 : 255 };
  const accent = preset.isMtb ? '#22c55e' : '#38bdf8';

  // Studio gradient backdrop
  const grad = ctx.createLinearGradient(0, 0, 0, DEMO_HEIGHT);
  grad.addColorStop(0, '#1e293b');
  grad.addColorStop(1, '#0f172a');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, DEMO_WIDTH, DEMO_HEIGHT);

  // Floor line
  ctx.strokeStyle = '#334155';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(60, 535);
  ctx.lineTo(900, 535);
  ctx.stroke();

  // Wheels
  const drawWheel = (cx, cy) => {
    ctx.beginPath();
    ctx.arc(cx, cy, 105, 0, Math.PI * 2);
    ctx.strokeStyle = '#475569';
    ctx.lineWidth = preset.isMtb ? 16 : 10;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx, cy, 95, 0, Math.PI * 2);
    ctx.strokeStyle = '#94a3b8';
    ctx.lineWidth = 3;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx, cy, 10, 0, Math.PI * 2);
    ctx.fillStyle = '#cbd5e1';
    ctx.fill();
  };
  drawWheel(255, 430);
  drawWheel(705, 430);

  // Bike frame
  ctx.strokeStyle = accent;
  ctx.lineWidth = 7;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(255, 430);
  ctx.lineTo(bb.x, bb.y);
  ctx.lineTo(seatTop.x, seatTop.y);
  ctx.lineTo(255, 430);
  ctx.moveTo(seatTop.x, seatTop.y);
  ctx.lineTo(headTop.x, headTop.y);
  ctx.lineTo(bb.x, bb.y);
  ctx.moveTo(headTop.x, headTop.y);
  ctx.lineTo(705, 430);
  ctx.stroke();

  // Crank, saddle, stem/bars
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(bb.x, bb.y);
  ctx.lineTo(A.x, A.y);
  ctx.moveTo(headTop.x, headTop.y);
  ctx.lineTo(W.x, W.y);
  ctx.stroke();

  ctx.strokeStyle = '#e2e8f0';
  ctx.lineWidth = 8;
  ctx.beginPath();
  ctx.moveTo(H.x - 24, H.y + 18);
  ctx.lineTo(H.x + 28, H.y + 18);
  ctx.stroke();

  // Rider limbs & torso
  ctx.strokeStyle = '#e2e8f0';
  ctx.lineWidth = 18;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(H.x, H.y);
  ctx.lineTo(K.x, K.y);
  ctx.lineTo(A.x, A.y);
  ctx.moveTo(H.x, H.y);
  ctx.lineTo(S.x, S.y);
  ctx.lineTo(E.x, E.y);
  ctx.lineTo(W.x, W.y);
  ctx.stroke();

  // Shoe
  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 10;
  ctx.beginPath();
  ctx.moveTo(A.x - 10, A.y + 12);
  ctx.lineTo(A.x + 34, A.y + 18);
  ctx.stroke();

  // Head & helmet
  const headX = S.x + 36;
  const headY = S.y - 34;
  ctx.beginPath();
  ctx.arc(headX, headY, 26, 0, Math.PI * 2);
  ctx.fillStyle = '#e2e8f0';
  ctx.fill();

  ctx.beginPath();
  ctx.arc(headX, headY - 4, 28, Math.PI, Math.PI * 2);
  ctx.fillStyle = accent;
  ctx.fill();

  // Studio badge
  ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
  ctx.fillRect(24, 24, 380, 36);
  ctx.strokeStyle = '#334155';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(24, 24, 380, 36);
  ctx.fillStyle = '#f8fafc';
  ctx.font = '600 15px system-ui, -apple-system, sans-serif';
  ctx.fillText(`Demo Rider · ${preset.label}`, 38, 47);

  try {
    return canvas.toDataURL('image/jpeg', 0.85);
  } catch {
    return null;
  }
}

/**
 * Return fresh default landmarks cloned from the calibrated optimal posture,
 * mirrored when facingRight === false.
 *
 * @param {boolean} [facingRight=true]
 */
export function getDefaultLandmarks(facingRight = true) {
  const base = cloneLandmarks(PRESETS.road_optimal.coords, 'default');
  return facingRight === false ? mirrorLandmarks(base) : base;
}

/**
 * Create a calibrated demo rider image + landmarks bundle.
 *
 * @param {'road'|'mtb'|'road_optimal'} [type='road']
 */
export function createDemoRider(type = 'road') {
  const key = resolvePresetKey(type);
  const preset = PRESETS[key];
  const landmarks = cloneLandmarks(preset.coords, 'demo');
  const dataUrl = renderCanvasDataUrl(preset, landmarks) || renderSvgDataUrl(preset, landmarks);

  return {
    dataUrl,
    width: DEMO_WIDTH,
    height: DEMO_HEIGHT,
    bikeType: preset.bikeType,
    facingRight: true,
    landmarks,
    label: preset.label
  };
}

/**
 * Create a complete, schema-valid Before/After demo bike & session pair
 * for 1-tap History & Comparison demonstration.
 */
export function createSampleBeforeAfterPair() {
  const beforeDemo = createDemoRider('road');
  const afterDemo = createDemoRider('road_optimal');

  const bikeId = 'bike_demo_endurance';
  const bikeType = 'road_endurance';
  const inseamCm = 82.0;

  const afterTs = Date.now();
  const beforeTs = afterTs - 14 * 24 * 60 * 60 * 1000;
  const beforeIso = new Date(beforeTs).toISOString();
  const afterIso = new Date(afterTs).toISOString();

  const beforeMetrics = computeMetrics(beforeDemo.landmarks, beforeDemo.width, beforeDemo.height, true);
  const beforeScore = computeFitScore(beforeMetrics, bikeType);
  const beforeRecs = generateRecommendations(beforeMetrics, bikeType, inseamCm, 'metric');
  const beforePainRisks = extractPainRisks(beforeRecs);

  const afterMetrics = computeMetrics(afterDemo.landmarks, afterDemo.width, afterDemo.height, true);
  const afterScore = computeFitScore(afterMetrics, bikeType);
  const afterRecs = generateRecommendations(afterMetrics, bikeType, inseamCm, 'metric');
  const afterPainRisks = extractPainRisks(afterRecs);

  return {
    bike: {
      id: bikeId,
      name: 'Demo Road Bike (Endurance)',
      bikeType,
      inseamCm,
      notes: 'Sample Before/After demo · Raised saddle +20 mm & shortened stem −20 mm',
      setupSpecsMm: {
        saddleHeight: 724,
        saddleSetback: 58,
        reach: 520,
        barDrop: 40,
        stemLength: 90,
        crankLength: 172.5,
        barWidth: 420,
        frameSizeCm: 55
      },
      createdAt: beforeIso,
      updatedAt: afterIso
    },
    beforeSession: {
      id: 'sess_demo_before',
      bikeId,
      createdAt: beforeIso,
      label: 'Baseline Fit (Before)',
      tag: 'before',
      bikeType,
      inseamCm,
      facingRight: true,
      photoWidth: beforeDemo.width,
      photoHeight: beforeDemo.height,
      thumbnailDataUrl: beforeDemo.dataUrl,
      compareImageDataUrl: beforeDemo.dataUrl,
      landmarks: beforeDemo.landmarks,
      aiMeta: { used: false, model: 'demo', avgConfidence: 1.0, adjustedManually: false },
      metrics: beforeMetrics,
      statuses: beforeScore.statuses,
      fitScore: beforeScore.score,
      painRisks: beforePainRisks,
      reportedPains: ['knee_front', 'hands_wrists'],
      recommendations: beforeRecs,
      measurementsMm: {
        saddleHeight: 704,
        saddleSetback: 52,
        reach: 540,
        barDrop: 45,
        stemLength: 110
      },
      notes: 'Baseline posture before raising saddle and swapping to a shorter stem.'
    },
    afterSession: {
      id: 'sess_demo_after',
      bikeId,
      createdAt: afterIso,
      label: 'Dialed Fit (After)',
      tag: 'after',
      bikeType,
      inseamCm,
      facingRight: true,
      photoWidth: afterDemo.width,
      photoHeight: afterDemo.height,
      thumbnailDataUrl: afterDemo.dataUrl,
      compareImageDataUrl: afterDemo.dataUrl,
      landmarks: afterDemo.landmarks,
      aiMeta: { used: false, model: 'demo', avgConfidence: 1.0, adjustedManually: false },
      metrics: afterMetrics,
      statuses: afterScore.statuses,
      fitScore: afterScore.score,
      painRisks: afterPainRisks,
      reportedPains: [],
      recommendations: afterRecs,
      measurementsMm: {
        saddleHeight: 724,
        saddleSetback: 58,
        reach: 520,
        barDrop: 40,
        stemLength: 90
      },
      notes: 'Raised saddle +20 mm in 5 mm increments, moved saddle back 6 mm, and fitted a 90 mm stem.'
    }
  };
}
