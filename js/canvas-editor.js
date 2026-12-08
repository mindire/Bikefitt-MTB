/**
 * VeloFit v2.0 — Aspect-Preserving Photo Canvas Editor & Comparison Renderer
 *
 * Features:
 * - Aspect-preserving drawRect (zero squashing on portrait or landscape photos)
 * - EXIF-aware display downscale (<= 1600 px) for iOS Safari memory safety
 * - Unified PointerEvents (pointerdown/move/up/cancel) + Safari-clamped 2.2x loupe
 * - Idle joint labels, per-pin AI confidence rings, angle badges, undo stack
 * - Side-by-side & Ghost Skeleton Overlay renderers for Before/After comparison
 */

import { BIKE_PROFILES, LANDMARK_META, LANDMARK_ORDER, getDisciplineTargets } from './kb.js?v=25';
import { computeMetrics, evaluateStatus } from './biomechanics.js?v=32';
import { t, tLandmark } from './i18n.js?v=32';

const SKELETON_SEGMENTS = [
  ['ankle', 'knee'],
  ['knee', 'hip'],
  ['hip', 'shoulder'],
  ['shoulder', 'elbow'],
  ['elbow', 'wrist']
];

/**
 * Load a File/Blob or Data URL into an EXIF-oriented, downscaled canvas (<= maxDim).
 */
export async function loadNormalizedImage(source, maxDim = 1600) {
  let bitmap = null;
  let imgEl = null;

  try {
    if (
      typeof createImageBitmap === 'function' &&
      (source instanceof Blob || source instanceof File)
    ) {
      try {
        bitmap = await createImageBitmap(source, { imageOrientation: 'from-image' });
      } catch (_) {
        bitmap = await createImageBitmap(source);
      }
    }
  } catch (_) {
    bitmap = null;
  }

  if (bitmap) {
    const out = drawSourceToMaxCanvas(bitmap, bitmap.width, bitmap.height, maxDim);
    try {
      bitmap.close();
    } catch (_) {}
    return out;
  }

  // Fallback: Image element from Blob URL or data URL or existing HTMLImageElement/HTMLCanvasElement
  if (source instanceof HTMLCanvasElement) {
    return drawSourceToMaxCanvas(source, source.width, source.height, maxDim);
  }
  if (source instanceof HTMLImageElement && source.complete && source.naturalWidth > 0) {
    return drawSourceToMaxCanvas(source, source.naturalWidth, source.naturalHeight, maxDim);
  }

  const url = source instanceof Blob ? URL.createObjectURL(source) : String(source);
  try {
    imgEl = await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Could not decode image file'));
      img.src = url;
    });
    const w = imgEl.naturalWidth || imgEl.width;
    const h = imgEl.naturalHeight || imgEl.height;
    if (!w || !h) throw new Error('Image has zero dimensions');
    return drawSourceToMaxCanvas(imgEl, w, h, maxDim);
  } finally {
    if (source instanceof Blob) {
      try {
        URL.revokeObjectURL(url);
      } catch (_) {}
    }
  }
}

function drawSourceToMaxCanvas(drawable, srcW, srcH, maxDim) {
  const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
  const w = Math.max(1, Math.round(srcW * scale));
  const h = Math.max(1, Math.round(srcH * scale));
  const off = document.createElement('canvas');
  off.width = w;
  off.height = h;
  const g = off.getContext('2d');
  g.drawImage(drawable, 0, 0, w, h);
  return { image: off, width: w, height: h };
}

/**
 * Compute letterboxed / pillarboxed aspect-preserving rectangle inside container.
 */
export function computeAspectDrawRect(canvasW, canvasH, photoW, photoH) {
  if (!photoW || !photoH || !canvasW || !canvasH) {
    return { x: 0, y: 0, w: canvasW || 1, h: canvasH || 1 };
  }
  const photoAspect = photoW / photoH;
  const canvasAspect = canvasW / canvasH;
  let w, h, x, y;
  if (photoAspect > canvasAspect) {
    w = canvasW;
    h = canvasW / photoAspect;
    x = 0;
    y = (canvasH - h) / 2;
  } else {
    h = canvasH;
    w = canvasH * photoAspect;
    x = (canvasW - w) / 2;
    y = 0;
  }
  return { x, y, w, h };
}

function getThemeTokens() {
  const s = getComputedStyle(document.documentElement);
  return {
    primary: s.getPropertyValue('--vf-primary').trim() || '#0284c7',
    success: s.getPropertyValue('--vf-success').trim() || '#16a34a',
    warning: s.getPropertyValue('--vf-warning').trim() || '#d97706',
    error: s.getPropertyValue('--vf-error').trim() || '#dc2626',
    bg: s.getPropertyValue('--vf-surface-alt').trim() || '#0f172a',
    fg: s.getPropertyValue('--vf-fg').trim() || '#f8fafc'
  };
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  if (typeof ctx.roundRect === 'function') {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    return;
  }
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function confidenceColor(pt, tokens) {
  if (!pt || pt.source !== 'ai' || typeof pt.confidence !== 'number') return null;
  if (pt.confidence >= 0.7) return tokens.success;
  if (pt.confidence >= 0.4) return tokens.warning;
  return tokens.error;
}

export function createCanvasEditor(canvas, callbacks = {}) {
  const ctx = canvas.getContext('2d');
  let image = null;
  let photoWidth = 960;
  let photoHeight = 640;
  let landmarks = null;
  let bikeType = 'road_endurance';
  let isDynamic = false;
  let facingRight = true;
  let selectedKey = 'knee';
  let draggingKey = null;
  let activePointerId = null;
  let drawRect = { x: 0, y: 0, w: 1, h: 1 };
  let undoStack = [];
  let dragStartSnapshot = null;
  let calibration = null;
  let crankCircle = null;
  let trails = null;
  let showTrails = true;
  let ghostLandmarks = null;
  let calMode = null;
  let calPendingPoints = [];
  let calCompleteCb = null;

  function cloneLandmarks(src) {
    const out = {};
    for (const k of LANDMARK_ORDER) {
      if (src && src[k]) {
        out[k] = { ...src[k] };
      }
    }
    return out;
  }

  function pushUndo(snapshot, editMeta = null) {
    if (!snapshot) return;
    undoStack.push({ snapshot: cloneLandmarks(snapshot), editMeta });
    if (undoStack.length > 30) undoStack.shift();
    if (callbacks.onUndoStateChange) callbacks.onUndoStateChange(undoStack.length > 0);
  }

  let lastParentW = 0;
  let lastTargetH = 0;
  let lastDpr = 0;

  function resize(force = false) {
    if (!canvas.parentElement) return;
    const parentW = Math.max(260, canvas.parentElement.clientWidth || 600);
    const aspect = photoHeight / Math.max(1, photoWidth);
    // Keep portrait photos comfortably tall without exploding height, preserving true aspect via drawRect
    const maxH = Math.min(540, Math.max(360, Math.round(window.innerHeight * 0.56)));
    const targetH = Math.min(maxH, Math.max(260, Math.round(parentW * aspect)));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    if (force || parentW !== lastParentW || targetH !== lastTargetH || dpr !== lastDpr) {
      lastParentW = parentW;
      lastTargetH = targetH;
      lastDpr = dpr;
      canvas.style.width = `${parentW}px`;
      canvas.style.height = `${targetH}px`;
      canvas.width = Math.round(parentW * dpr);
      canvas.height = Math.round(targetH * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    drawRect = computeAspectDrawRect(parentW, targetH, photoWidth, photoHeight);
  }

  function normToCanvas(pt) {
    return {
      x: drawRect.x + pt.x * drawRect.w,
      y: drawRect.y + pt.y * drawRect.h
    };
  }

  function canvasToNorm(px, py) {
    return {
      x: Math.max(0.02, Math.min(0.98, (px - drawRect.x) / Math.max(1, drawRect.w))),
      y: Math.max(0.02, Math.min(0.98, (py - drawRect.y) / Math.max(1, drawRect.h)))
    };
  }

  function render() {
    if (!image || !landmarks) return;
    const w = canvas.clientWidth || 1;
    const h = canvas.clientHeight || 1;
    drawRect = computeAspectDrawRect(w, h, photoWidth, photoHeight);
    const tokens = getThemeTokens();

    ctx.clearRect(0, 0, w, h);
    // Neutral Forest Carbon backdrop for letterbox/pillarbox margins
    ctx.fillStyle = '#0b110e';
    ctx.fillRect(0, 0, w, h);

    // Draw aspect-preserved photo
    ctx.drawImage(image, drawRect.x, drawRect.y, drawRect.w, drawRect.h);

    const P = {};
    for (const k of LANDMARK_ORDER) {
      P[k] = normToCanvas(landmarks[k]);
    }

    const metrics = computeMetrics(landmarks, photoWidth, photoHeight, facingRight, calibration);
    const targets = getDisciplineTargets(bikeType, isDynamic);

    // 1. Cleat / Pedal-Spindle Crank-Orbit Ring + Bottom Bracket crosshair (video mode)
    if (isDynamic && crankCircle && crankCircle.rNormX > 0 && crankCircle.rNormY > 0) {
      const ccx = drawRect.x + crankCircle.cxNorm * drawRect.w;
      const ccy = drawRect.y + crankCircle.cyNorm * drawRect.h;
      const rx = crankCircle.rNormX * drawRect.w;
      const ry = crankCircle.rNormY * drawRect.h;

      ctx.save();
      ctx.strokeStyle = 'rgba(47, 179, 115, 0.65)';
      ctx.lineWidth = 1.75;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.ellipse(ccx, ccy, rx, ry, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);

      // Subtle 12/3/6/9 clock ticks on cleat crank orbit
      ctx.strokeStyle = 'rgba(47, 179, 115, 0.72)';
      ctx.lineWidth = 1.4;
      for (const [dx, dy] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) {
        ctx.beginPath();
        ctx.moveTo(ccx + dx * (rx - 4), ccy + dy * (ry - 4));
        ctx.lineTo(ccx + dx * (rx + 4), ccy + dy * (ry + 4));
        ctx.stroke();
      }

      // Crisp Bottom Bracket center crosshair (+)
      ctx.strokeStyle = 'rgba(74, 222, 128, 0.9)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(ccx - 5.5, ccy);
      ctx.lineTo(ccx + 5.5, ccy);
      ctx.moveTo(ccx, ccy - 5.5);
      ctx.lineTo(ccx, ccy + 5.5);
      ctx.stroke();
      ctx.restore();
    }

    // 2. Motion-Trail Ribbons (Cleat orbit, Knee arc, Hip bounce cloud)
    if (isDynamic && showTrails && trails) {
      ctx.save();
      const drawRibbon = (pts, strokeStyle, widthPx) => {
        if (!Array.isArray(pts) || pts.length < 3) return;
        ctx.strokeStyle = strokeStyle;
        ctx.lineWidth = widthPx;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.beginPath();
        for (let i = 0; i < pts.length; i++) {
          const p = normToCanvas(pts[i]);
          if (i === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        }
        ctx.stroke();
      };
      drawRibbon(trails.cleat, 'rgba(52, 211, 153, 0.32)', 2.0);
      drawRibbon(trails.knee, 'rgba(56, 189, 248, 0.34)', 2.0);
      if (Array.isArray(trails.hip) && trails.hip.length > 0) {
        ctx.fillStyle = 'rgba(251, 191, 36, 0.42)';
        const stride = Math.max(1, Math.floor(trails.hip.length / 80));
        for (let i = 0; i < trails.hip.length; i += stride) {
          const hp = normToCanvas(trails.hip[i]);
          ctx.beginPath();
          ctx.arc(hp.x, hp.y, 1.8, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();
    }

    // 3. Live "What-If" Simulated IK Ghost Skeleton Overlay (drawn behind active pins for clarity)
    if (ghostLandmarks) {
      const GP = {};
      let okGhost = true;
      for (const k of LANDMARK_ORDER) {
        if (!ghostLandmarks[k]) { okGhost = false; break; }
        GP[k] = normToCanvas(ghostLandmarks[k]);
      }
      if (okGhost) {
        ctx.save();
        ctx.lineCap = 'round';
        ctx.strokeStyle = 'rgba(6, 182, 212, 0.38)';
        ctx.lineWidth = 6;
        for (const [a, b] of SKELETON_SEGMENTS) {
          ctx.beginPath();
          ctx.moveTo(GP[a].x, GP[a].y);
          ctx.lineTo(GP[b].x, GP[b].y);
          ctx.stroke();
        }
        ctx.strokeStyle = '#22d3ee';
        ctx.lineWidth = 2.6;
        ctx.setLineDash([6, 4]);
        for (const [a, b] of SKELETON_SEGMENTS) {
          ctx.beginPath();
          ctx.moveTo(GP[a].x, GP[a].y);
          ctx.lineTo(GP[b].x, GP[b].y);
          ctx.stroke();
        }
        ctx.setLineDash([]);
        for (const k of LANDMARK_ORDER) {
          ctx.beginPath();
          ctx.arc(GP[k].x, GP[k].y, 5.5, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(34, 211, 238, 0.88)';
          ctx.fill();
          ctx.lineWidth = 1.6;
          ctx.strokeStyle = '#083344';
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    // Horizontal reference dashed line at hip
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.65)';
    ctx.setLineDash([5, 5]);
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(P.hip.x, P.hip.y);
    ctx.lineTo(P.hip.x + (facingRight ? 95 : -95), P.hip.y);
    ctx.stroke();
    ctx.restore();

    // Skeleton segments
    ctx.lineCap = 'round';
    for (const [a, b] of SKELETON_SEGMENTS) {
      ctx.strokeStyle = 'rgba(0,0,0,0.6)';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(P[a].x, P[a].y);
      ctx.lineTo(P[b].x, P[b].y);
      ctx.stroke();

      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(P[a].x, P[a].y);
      ctx.lineTo(P[b].x, P[b].y);
      ctx.stroke();
    }

    // Angle pills next to major joints
    const drawAngleBadge = (pt, text, status, dx, dy) => {
      const bgCol =
        status === 'optimal'
          ? tokens.success
          : status === 'borderline'
            ? tokens.warning
            : tokens.error;
      ctx.font = 'bold 12px ui-monospace, SFMono-Regular, Menlo, monospace';
      const tw = ctx.measureText(text).width;
      const bx = Math.max(6, Math.min(w - tw - 16, pt.x + dx));
      const by = Math.max(20, Math.min(h - 10, pt.y + dy));
      ctx.fillStyle = bgCol;
      drawRoundedRect(ctx, bx - 5, by - 13, tw + 10, 18, 5);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.fillText(text, bx, by);
    };

    drawAngleBadge(
      P.knee,
      `${Math.round(metrics.kneeFlex)}°`,
      evaluateStatus(metrics.kneeFlex, targets.kneeFlex),
      facingRight ? 15 : -46,
      4
    );
    drawAngleBadge(
      P.hip,
      `${Math.round(metrics.torso)}°`,
      evaluateStatus(metrics.torso, targets.torso),
      facingRight ? 15 : -46,
      -12
    );
    drawAngleBadge(
      P.shoulder,
      `${Math.round(metrics.shoulder)}°`,
      evaluateStatus(metrics.shoulder, targets.shoulder),
      -16,
      -24
    );
    drawAngleBadge(
      P.elbow,
      `${Math.round(metrics.elbow)}°`,
      evaluateStatus(metrics.elbow, targets.elbow),
      2,
      -22
    );

    // Draw all 6 joint pins + confidence rings + idle short labels
    for (const k of LANDMARK_ORDER) {
      const pt = P[k];
      const lm = landmarks[k];
      const isDragging = draggingKey === k;
      const isSelected = selectedKey === k;
      const confCol = confidenceColor(lm, tokens);

      // Yellow outer halo when HSV tape snap locked this pin
      if (lm?.tapeLocked) {
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, isDragging ? 20 : 17.5, 0, Math.PI * 2);
        ctx.lineWidth = 2.4;
        ctx.strokeStyle = '#facc15';
        ctx.stroke();
      }

      // Outer selection or AI confidence ring
      if (isSelected || confCol) {
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, isDragging ? 17 : 14, 0, Math.PI * 2);
        ctx.lineWidth = isSelected ? 3 : 2.5;
        ctx.strokeStyle = isSelected ? tokens.primary : confCol;
        ctx.stroke();
      }

      // Pin body
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, isDragging ? 12 : 9, 0, Math.PI * 2);
      ctx.fillStyle = isDragging || isSelected ? tokens.primary : 'rgba(15,23,42,0.88)';
      ctx.fill();
      ctx.lineWidth = 2.2;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();

      // Center crosshair dot
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 2.5, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();

      // Idle short joint label (always readable, offset away from angle pills)
      if (!isDragging) {
        const shortText = tLandmark(k)?.shortLabel || LANDMARK_META[k]?.shortLabel || k;
        ctx.font = '600 11px system-ui, -apple-system, sans-serif';
        const lw = ctx.measureText(shortText).width;
        const lx = Math.max(4, Math.min(w - lw - 10, pt.x - lw / 2));
        const ly = Math.max(14, Math.min(h - 6, pt.y + 23));
        ctx.fillStyle = 'rgba(15,23,42,0.78)';
        drawRoundedRect(ctx, lx - 4, ly - 11, lw + 8, 15, 4);
        ctx.fill();
        ctx.fillStyle = '#f8fafc';
        ctx.fillText(shortText, lx, ly);
      }
    }

    // Safari-safe 2.2x Magnifier Loupe during drag
    if (draggingKey) {
      const pt = P[draggingKey];
      const loupeR = 48;
      const lx = pt.x > w * 0.5 ? loupeR + 14 : w - loupeR - 14;
      const ly = loupeR + 14;
      const zoom = 2.2;

      const srcCenterX = landmarks[draggingKey].x * photoWidth;
      const srcCenterY = landmarks[draggingKey].y * photoHeight;
      const desiredSrcW = ((loupeR * 2) / Math.max(1, drawRect.w)) * photoWidth / zoom;
      const desiredSrcH = ((loupeR * 2) / Math.max(1, drawRect.h)) * photoHeight / zoom;

      // Clamp source rect strictly inside [0, photoWidth] x [0, photoHeight] (iOS Safari safe)
      const clampedW = Math.min(photoWidth, Math.max(2, desiredSrcW));
      const clampedH = Math.min(photoHeight, Math.max(2, desiredSrcH));
      const sx = Math.max(0, Math.min(photoWidth - clampedW, srcCenterX - clampedW / 2));
      const sy = Math.max(0, Math.min(photoHeight - clampedH, srcCenterY - clampedH / 2));

      ctx.save();
      ctx.beginPath();
      ctx.arc(lx, ly, loupeR, 0, Math.PI * 2);
      ctx.clip();
      ctx.fillStyle = '#0b110e';
      ctx.fillRect(lx - loupeR, ly - loupeR, loupeR * 2, loupeR * 2);
      ctx.drawImage(
        image,
        sx,
        sy,
        clampedW,
        clampedH,
        lx - loupeR,
        ly - loupeR,
        loupeR * 2,
        loupeR * 2
      );

      // Crosshair mapped accurately to actual center even near edges
      const relX = ((srcCenterX - sx) / clampedW) * (loupeR * 2) + (lx - loupeR);
      const relY = ((srcCenterY - sy) / clampedH) * (loupeR * 2) + (ly - loupeR);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(relX - 14, relY);
      ctx.lineTo(relX + 14, relY);
      ctx.moveTo(relX, relY - 14);
      ctx.lineTo(relX, relY + 14);
      ctx.stroke();
      ctx.restore();

      ctx.beginPath();
      ctx.arc(lx, ly, loupeR, 0, Math.PI * 2);
      ctx.lineWidth = 3;
      ctx.strokeStyle = tokens.primary;
      ctx.stroke();

      const label = LANDMARK_META[draggingKey]?.label || draggingKey;
      ctx.fillStyle = tokens.primary;
      drawRoundedRect(ctx, lx - 38, ly + loupeR - 10, 76, 18, 6);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 11px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(label, lx, ly + loupeR + 3);
      ctx.textAlign = 'left';
    }

    // Bike-Plane Calibration overlay (Axles, Rim Diameter, Crank, and/or decoupled Floor Level)
    if (calibration) {
      ctx.save();
      const drawCalLine = (pA, pB, color, tagA, tagB, pillText) => {
        if (!pA || !pB) return;
        const c1 = normToCanvas(pA);
        const c2 = normToCanvas(pB);
        ctx.strokeStyle = color;
        ctx.lineWidth = 2.4;
        ctx.setLineDash([7, 4]);
        ctx.beginPath();
        ctx.moveTo(c1.x, c1.y);
        ctx.lineTo(c2.x, c2.y);
        ctx.stroke();
        ctx.setLineDash([]);
        for (const [pt, tag] of [
          [c1, tagA],
          [c2, tagB]
        ]) {
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 6.5, 0, Math.PI * 2);
          ctx.fillStyle = color;
          ctx.fill();
          ctx.lineWidth = 2;
          ctx.strokeStyle = '#ffffff';
          ctx.stroke();
          ctx.font = 'bold 10px ui-monospace, monospace';
          ctx.fillStyle = '#f8fafc';
          ctx.fillText(tag, pt.x + 9, pt.y - 5);
        }
        if (pillText) {
          const midX = (c1.x + c2.x) / 2;
          const midY = (c1.y + c2.y) / 2 - 12;
          ctx.font = 'bold 11px ui-monospace, monospace';
          const tw = ctx.measureText(pillText).width + 14;
          ctx.fillStyle = 'rgba(10, 14, 12, 0.88)';
          drawRoundedRect(ctx, midX - tw / 2, midY - 12, tw, 20, 6);
          ctx.fill();
          ctx.fillStyle = color;
          ctx.textAlign = 'center';
          ctx.fillText(pillText, midX, midY + 2);
          ctx.textAlign = 'left';
        }
      };

      const sMode = calibration.scaleMode || calibration.mode;
      const hasScaleLine = Boolean((calibration.scaleP1 || calibration.p1) && calibration.mmPerPx > 0);
      const hasSeparateLevel = Boolean(
        calibration.hasAutoLevel &&
          calibration.levelP1 &&
          calibration.levelP2 &&
          (calibration.mode === 'level' || String(calibration.mode).includes('+level'))
      );

      if (hasScaleLine) {
        const sP1 = calibration.scaleP1 || calibration.p1;
        const sP2 = calibration.scaleP2 || calibration.p2;
        const tA = sMode === 'crank' ? t('calCanvasBb') : sMode === 'rim' ? t('calCanvasRim1') : t('calCanvasAxle1');
        const tB = sMode === 'crank' ? t('calCanvasPedal') : sMode === 'rim' ? t('calCanvasRim2') : t('calCanvasAxle2');
        const signedTilt = `${calibration.tiltDeg > 0 ? '+' : ''}${calibration.tiltDeg.toFixed(1)}`;
        const lbl =
          sMode === 'axles' && calibration.hasAutoLevel
            ? `${t('calAutoLeveled', { deg: signedTilt })} · ${calibration.mmPerPx.toFixed(2)} mm/px`
            : `${t('calScaleWord')} ${calibration.mmPerPx.toFixed(2)} mm/px`;
        drawCalLine(sP1, sP2, '#38bdf8', tA, tB, lbl);
      }

      if (hasSeparateLevel) {
        const signedTilt = `${calibration.tiltDeg > 0 ? '+' : ''}${calibration.tiltDeg.toFixed(1)}`;
        const lvlLbl = `${t('calCanvasFloorLbl')} ${signedTilt}°`;
        drawCalLine(calibration.levelP1, calibration.levelP2, '#2fb373', t('calCanvasFloor1'), t('calCanvasFloor2'), lvlLbl);
      }
      ctx.restore();
    }
    if (calPendingPoints.length === 1) {
      const c1 = normToCanvas(calPendingPoints[0]);
      ctx.save();
      ctx.beginPath();
      ctx.arc(c1.x, c1.y, 8, 0, Math.PI * 2);
      ctx.fillStyle = calMode === 'level' ? '#2fb373' : '#0ea5e9';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
      ctx.restore();
    }
  }

  function pointerCoords(e) {
    const rect = canvas.getBoundingClientRect();
    return {
      px: e.clientX - rect.left,
      py: e.clientY - rect.top
    };
  }

  function handlePointerDown(e) {
    if (!image || !landmarks) return;
    const { px, py } = pointerCoords(e);

    if (calMode) {
      e.preventDefault();
      const norm = canvasToNorm(px, py);
      calPendingPoints.push(norm);
      if (calPendingPoints.length >= 2) {
        const [p1, p2] = calPendingPoints;
        const doneCb = calCompleteCb;
        const modeUsed = calMode;
        calMode = null;
        calPendingPoints = [];
        calCompleteCb = null;
        canvas.style.cursor = '';
        if (doneCb) doneCb({ p1, p2, mode: modeUsed });
      }
      render();
      return;
    }

    let bestKey = null;
    let bestDist = 36;
    for (const k of LANDMARK_ORDER) {
      const pt = normToCanvas(landmarks[k]);
      const d = Math.hypot(pt.x - px, pt.y - py);
      if (d < bestDist) {
        bestDist = d;
        bestKey = k;
      }
    }
    if (bestKey) {
      e.preventDefault();
      activePointerId = e.pointerId;
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch (_) {}
      draggingKey = bestKey;
      selectedKey = bestKey;
      dragStartSnapshot = cloneLandmarks(landmarks);
      if (callbacks.onSelectPin) callbacks.onSelectPin(bestKey);
      render();
    }
  }

  function handlePointerMove(e) {
    if (!draggingKey || (activePointerId !== null && e.pointerId !== activePointerId)) return;
    e.preventDefault();
    const { px, py } = pointerCoords(e);
    const norm = canvasToNorm(px, py);
    const prevPt = landmarks[draggingKey];
    const dx = prevPt ? norm.x - prevPt.x : 0;
    const dy = prevPt ? norm.y - prevPt.y : 0;
    landmarks[draggingKey] = {
      ...landmarks[draggingKey],
      x: norm.x,
      y: norm.y,
      source: 'user',
      confidence: 1
    };
    render();
    if (callbacks.onLandmarksChange) {
      callbacks.onLandmarksChange(landmarks, {
        userEdited: true,
        editedKey: draggingKey,
        dx,
        dy,
        dragging: true,
        dragFinished: false
      });
    }
  }

  function finishDrag(e) {
    if (!draggingKey) return;
    if (activePointerId !== null && e && e.pointerId !== undefined && e.pointerId !== activePointerId) {
      return;
    }
    try {
      if (activePointerId !== null) canvas.releasePointerCapture(activePointerId);
    } catch (_) {}
    const finishedKey = draggingKey;
    const startSnap = dragStartSnapshot;
    const totalDx =
      finishedKey && startSnap?.[finishedKey] && landmarks?.[finishedKey]
        ? landmarks[finishedKey].x - startSnap[finishedKey].x
        : 0;
    const totalDy =
      finishedKey && startSnap?.[finishedKey] && landmarks?.[finishedKey]
        ? landmarks[finishedKey].y - startSnap[finishedKey].y
        : 0;
    const moved = Math.abs(totalDx) > 1e-6 || Math.abs(totalDy) > 1e-6;
    if (startSnap && moved) {
      pushUndo(startSnap, { singleKey: finishedKey, dx: -totalDx, dy: -totalDy });
    }
    dragStartSnapshot = null;
    draggingKey = null;
    activePointerId = null;
    render();
    if (moved && finishedKey && callbacks.onLandmarksChange) {
      callbacks.onLandmarksChange(landmarks, {
        userEdited: true,
        editedKey: finishedKey,
        dx: totalDx,
        dy: totalDy,
        totalDx,
        totalDy,
        dragging: false,
        dragFinished: true
      });
    }
  }

  canvas.addEventListener('pointerdown', handlePointerDown);
  canvas.addEventListener('pointermove', handlePointerMove);
  canvas.addEventListener('pointerup', finishDrag);
  canvas.addEventListener('pointercancel', finishDrag);

  return {
    setData(opts) {
      if (opts.image !== undefined) image = opts.image;
      if (opts.photoWidth !== undefined) photoWidth = opts.photoWidth;
      if (opts.photoHeight !== undefined) photoHeight = opts.photoHeight;
      if (opts.landmarks !== undefined) landmarks = opts.landmarks;
      if (opts.bikeType !== undefined) bikeType = opts.bikeType;
      if (opts.isDynamic !== undefined) isDynamic = Boolean(opts.isDynamic);
      if (opts.facingRight !== undefined) facingRight = opts.facingRight;
      if (opts.calibration !== undefined) calibration = opts.calibration;
      if (opts.crankCircle !== undefined) crankCircle = opts.crankCircle || null;
      if (opts.trails !== undefined) trails = opts.trails || null;
      if (opts.showTrails !== undefined) showTrails = Boolean(opts.showTrails);
      if (opts.ghostLandmarks !== undefined) ghostLandmarks = opts.ghostLandmarks || null;
      if (opts.clearUndo) {
        undoStack = [];
        if (callbacks.onUndoStateChange) callbacks.onUndoStateChange(false);
      }
      resize();
      render();
    },
    setGhostLandmarks(lms) {
      ghostLandmarks = lms || null;
      render();
    },
    setShowTrails(flag) {
      showTrails = Boolean(flag);
      render();
    },
    startCalibration(mode, onComplete) {
      calMode = ['axles', 'rim', 'crank', 'level'].includes(mode) ? mode : 'axles';
      calPendingPoints = [];
      calCompleteCb = onComplete;
      canvas.style.cursor = 'crosshair';
      render();
    },
    cancelCalibration() {
      calMode = null;
      calPendingPoints = [];
      calCompleteCb = null;
      canvas.style.cursor = '';
      render();
    },
    setCalibration(cal) {
      calibration = cal || null;
      render();
    },
    setSelectedPin(key) {
      if (LANDMARK_ORDER.includes(key)) {
        selectedKey = key;
        render();
      }
    },
    getSelectedPin() {
      return selectedKey;
    },
    nudgeSelected(dxNorm, dyNorm) {
      if (!landmarks || !selectedKey || !landmarks[selectedKey]) return;
      const cur = landmarks[selectedKey];
      const nextX = Math.max(0.02, Math.min(0.98, cur.x + dxNorm));
      const nextY = Math.max(0.02, Math.min(0.98, cur.y + dyNorm));
      const dx = nextX - cur.x;
      const dy = nextY - cur.y;
      if (Math.abs(dx) <= 1e-6 && Math.abs(dy) <= 1e-6) return;
      pushUndo(landmarks, { singleKey: selectedKey, dx: -dx, dy: -dy });
      landmarks[selectedKey] = {
        ...cur,
        x: nextX,
        y: nextY,
        source: 'user',
        confidence: 1
      };
      render();
      if (callbacks.onLandmarksChange) {
        callbacks.onLandmarksChange(landmarks, {
          userEdited: true,
          editedKey: selectedKey,
          dx,
          dy,
          totalDx: dx,
          totalDy: dy,
          dragging: false,
          dragFinished: true
        });
      }
    },
    pushUndoSnapshot() {
      if (landmarks) pushUndo(landmarks);
    },
    undo() {
      if (undoStack.length === 0) return false;
      const entry = undoStack.pop();
      if (callbacks.onUndoStateChange) callbacks.onUndoStateChange(undoStack.length > 0);
      if (isDynamic) {
        if (callbacks.onLandmarksChange) {
          callbacks.onLandmarksChange(landmarks, {
            userEdited: false,
            isUndo: true,
            singleKey: entry.editMeta?.singleKey || null,
            dx: entry.editMeta?.dx ?? null,
            dy: entry.editMeta?.dy ?? null,
            fullSnapshot: entry.snapshot
          });
        }
        return true;
      }
      const deltas = {};
      for (const k of LANDMARK_ORDER) {
        if (entry.snapshot[k] && landmarks[k]) {
          const dx = entry.snapshot[k].x - landmarks[k].x;
          const dy = entry.snapshot[k].y - landmarks[k].y;
          if (Math.abs(dx) > 1e-6 || Math.abs(dy) > 1e-6) {
            deltas[k] = { dx, dy };
          }
        }
        if (entry.snapshot[k]) landmarks[k] = { ...entry.snapshot[k] };
      }
      render();
      if (callbacks.onLandmarksChange) {
        callbacks.onLandmarksChange(landmarks, {
          userEdited: false,
          isUndo: true,
          fullSnapshot: entry.snapshot,
          deltas
        });
      }
      return true;
    },
    canUndo() {
      return undoStack.length > 0;
    },
    resize,
    render
  };
}

/**
 * Draw a single session photo + skeleton onto a comparison canvas.
 */
export function renderSessionSkeletonCanvas(canvas, session, imgEl, strokeColor = '#38bdf8') {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const w = canvas.clientWidth || 320;
  const h = canvas.clientHeight || 220;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  ctx.fillStyle = '#0b110e';
  ctx.fillRect(0, 0, w, h);

  const pw = (imgEl && (imgEl.naturalWidth || imgEl.width)) || session?.photoWidth || 960;
  const ph = (imgEl && (imgEl.naturalHeight || imgEl.height)) || session?.photoHeight || 640;
  const rect = computeAspectDrawRect(w, h, pw, ph);

  if (imgEl) {
    ctx.drawImage(imgEl, rect.x, rect.y, rect.w, rect.h);
  }

  if (session?.landmarks) {
    drawSkeletonOnly(ctx, session.landmarks, rect, strokeColor, 1);
  }
}

/**
 * Draw Before photo + skeleton with Ghost After photo + skeleton overlaid at given opacity.
 */
export function renderGhostOverlayCanvas(
  canvas,
  beforeSession,
  afterSession,
  beforeImg,
  afterImg,
  afterOpacity = 0.55
) {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const w = canvas.clientWidth || 480;
  const h = canvas.clientHeight || 320;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  ctx.fillStyle = '#0b110e';
  ctx.fillRect(0, 0, w, h);

  const bW = (beforeImg && (beforeImg.naturalWidth || beforeImg.width)) || beforeSession?.photoWidth || 960;
  const bH = (beforeImg && (beforeImg.naturalHeight || beforeImg.height)) || beforeSession?.photoHeight || 640;
  const bRect = computeAspectDrawRect(w, h, bW, bH);

  if (beforeImg) {
    ctx.save();
    ctx.globalAlpha = 1;
    ctx.drawImage(beforeImg, bRect.x, bRect.y, bRect.w, bRect.h);
    ctx.restore();
  }

  const aW = (afterImg && (afterImg.naturalWidth || afterImg.width)) || afterSession?.photoWidth || bW;
  const aH = (afterImg && (afterImg.naturalHeight || afterImg.height)) || afterSession?.photoHeight || bH;
  const aRect = computeAspectDrawRect(w, h, aW, aH);

  if (afterImg) {
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, afterOpacity));
    ctx.drawImage(afterImg, aRect.x, aRect.y, aRect.w, aRect.h);
    ctx.restore();
  }

  if (beforeSession?.landmarks) {
    drawSkeletonOnly(ctx, beforeSession.landmarks, bRect, '#f59e0b', 0.9, true);
  }
  if (afterSession?.landmarks) {
    drawSkeletonOnly(ctx, afterSession.landmarks, aRect, '#22c55e', 1, false);
  }
}

function drawSkeletonOnly(ctx, landmarks, rect, color, alpha = 1, dashed = false) {
  const P = {};
  for (const k of LANDMARK_ORDER) {
    if (!landmarks[k]) return;
    P[k] = {
      x: rect.x + landmarks[k].x * rect.w,
      y: rect.y + landmarks[k].y * rect.h
    };
  }
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.lineCap = 'round';
  if (dashed) ctx.setLineDash([6, 4]);
  for (const [a, b] of SKELETON_SEGMENTS) {
    ctx.strokeStyle = 'rgba(0,0,0,0.55)';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(P[a].x, P[a].y);
    ctx.lineTo(P[b].x, P[b].y);
    ctx.stroke();

    ctx.strokeStyle = color;
    ctx.lineWidth = 2.8;
    ctx.beginPath();
    ctx.moveTo(P[a].x, P[a].y);
    ctx.lineTo(P[b].x, P[b].y);
    ctx.stroke();
  }
  ctx.setLineDash([]);
  for (const k of LANDMARK_ORDER) {
    ctx.beginPath();
    ctx.arc(P[k].x, P[k].y, 5, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
  }
  ctx.restore();
}
