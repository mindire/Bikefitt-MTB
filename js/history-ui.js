/**
 * VeloFit v2.0 — Multi-Bike Garage & Before/After Fit History UI
 *
 * Manages:
 * - Bike Garage CRUD (Add, Select, Delete with cascade)
 * - Session Timeline per bike (View, Delete)
 * - 1-Tap Sample Before/After Pair loader
 * - Side-by-Side & Ghost Skeleton Overlay Comparison with Opacity Slider
 * - Quantitative Score, 5-Angle, Measurement Deltas (Metric/Imperial reactive)
 * - Pain-Risk Resolution Tracker (Resolved / Remaining / Newly Flagged)
 * - Versioned JSON Backup Export & Import (schema-validated)
 */

import { BIKE_PROFILES, PAIN_BY_ID } from './kb.js?v=25';
import { computeComparison, METRIC_KEYS } from './biomechanics.js?v=28';
import { createSampleBeforeAfterPair } from './demo-generator.js';
import { formatCm, formatDeltaMm, formatMm } from './units.js';
import {
  renderGhostOverlayCanvas,
  renderSessionSkeletonCanvas
} from './canvas-editor.js?v=28';
import {
  getLang,
  t,
  tBikeProfile,
  tAngleLabel,
  tAngleShort,
  tPainBadgeLabel
} from './i18n.js?v=28';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDateShort(iso) {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleDateString(getLang() || undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  } catch (_) {
    return '';
  }
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function loadImgFromDataUrl(dataUrl) {
  if (!dataUrl) return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

function signPrefix(val) {
  if (val > 0) return '+';
  if (val < 0) return '\u2212';
  return '';
}

function formatSignedDeg(delta) {
  const n = Math.round(delta * 10) / 10;
  if (Math.abs(n) < 0.05) return '0°';
  return `${signPrefix(n)}${Math.abs(n).toFixed(1).replace(/\.0$/, '')}°`;
}

export function createHistoryController({ storage, getUnits, onGarageUpdated, onToast, onOpenPain }) {
  let bikes = [];
  let sessions = [];
  let selectedBikeId = null;
  let beforeSessionId = null;
  let afterSessionId = null;
  let compareMode = 'side'; // 'side' | 'overlay'
  let overlayOpacity = 0.55;
  let addBikeFormOpen = false;

  const imgCache = new Map();

  async function getCachedImage(dataUrl) {
    if (!dataUrl) return null;
    if (imgCache.has(dataUrl)) return imgCache.get(dataUrl);
    const img = await loadImgFromDataUrl(dataUrl);
    if (img) imgCache.set(dataUrl, img);
    return img;
  }

  const els = {
    bikeList: document.getElementById('bike-list'),
    sessionList: document.getElementById('session-list'),
    addBikeBtn: document.getElementById('add-bike-btn'),
    addBikeForm: document.getElementById('add-bike-form'),
    newBikeName: document.getElementById('garage-new-bike-name'),
    newBikeType: document.getElementById('garage-new-bike-type'),
    confirmAddBikeBtn: document.getElementById('confirm-add-bike-btn'),
    cancelAddBikeBtn: document.getElementById('cancel-add-bike-btn'),
    loadSampleBtn: document.getElementById('load-sample-history-btn'),
    exportBtn: document.getElementById('export-backup-btn'),
    importInput: document.getElementById('import-backup-input'),
    storageMeter: document.getElementById('storage-meter'),
    comparePanel: document.getElementById('compare-panel'),
    beforeSelect: document.getElementById('compare-before-select'),
    afterSelect: document.getElementById('compare-after-select'),
    swapBtn: document.getElementById('compare-swap-btn'),
    modeSideBtn: document.getElementById('compare-mode-side'),
    modeOverlayBtn: document.getElementById('compare-mode-overlay'),
    sideGrid: document.getElementById('compare-side-grid'),
    overlayStage: document.getElementById('compare-overlay-stage'),
    beforeCanvas: document.getElementById('compare-before-canvas'),
    afterCanvas: document.getElementById('compare-after-canvas'),
    overlayCanvas: document.getElementById('compare-overlay-canvas'),
    opacitySlider: document.getElementById('compare-opacity-slider'),
    opacityValue: document.getElementById('compare-opacity-value'),
    scoreDelta: document.getElementById('compare-score-delta'),
    angleDeltas: document.getElementById('compare-angle-deltas'),
    painResolved: document.getElementById('compare-pain-resolved'),
    painRemaining: document.getElementById('compare-pain-remaining'),
    painNew: document.getElementById('compare-pain-new')
  };

  function getSessionsForSelectedBike() {
    if (!selectedBikeId) return [];
    return sessions
      .filter((s) => s.bikeId === selectedBikeId)
      .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
  }

  function ensureCompareSelection(bikeSessions) {
    if (bikeSessions.length < 2) {
      beforeSessionId = null;
      afterSessionId = null;
      return;
    }
    const ids = new Set(bikeSessions.map((s) => s.id));
    if (!beforeSessionId || !ids.has(beforeSessionId) || !afterSessionId || !ids.has(afterSessionId) || beforeSessionId === afterSessionId) {
      const beforeTagged = bikeSessions.find((s) => s.tag === 'before');
      const afterTagged = [...bikeSessions].reverse().find((s) => s.tag === 'after');
      if (beforeTagged && afterTagged && beforeTagged.id !== afterTagged.id) {
        beforeSessionId = beforeTagged.id;
        afterSessionId = afterTagged.id;
      } else {
        beforeSessionId = bikeSessions[0].id;
        afterSessionId = bikeSessions[bikeSessions.length - 1].id;
      }
    }
  }

  async function refresh(preferredBikeId = null) {
    bikes = await storage.listBikes();
    sessions = await storage.listSessions();

    if (preferredBikeId && bikes.some((b) => b.id === preferredBikeId)) {
      selectedBikeId = preferredBikeId;
    } else if (!selectedBikeId || !bikes.some((b) => b.id === selectedBikeId)) {
      const prefs = storage.getPreferences();
      if (prefs.activeBikeId && bikes.some((b) => b.id === prefs.activeBikeId)) {
        selectedBikeId = prefs.activeBikeId;
      } else {
        selectedBikeId = bikes.length > 0 ? bikes[0].id : null;
      }
    }

    renderGarage();
    renderSessions();
    await renderComparison();
    await renderStorageMeter();

    if (onGarageUpdated) onGarageUpdated(bikes, sessions, selectedBikeId);
  }

  async function renderStorageMeter() {
    if (!els.storageMeter) return;
    try {
      const stats = await storage.getStorageStats();
      const bikeWord = t(stats.bikeCount === 1 ? 'bikeWordSingular' : 'bikeWordPlural');
      const sessWord = t(stats.sessionCount === 1 ? 'fitSessionSingular' : 'fitSessionPlural');
      const backend = t(stats.backend === 'indexeddb' ? 'backendIndexedDb' : 'backendMemory');
      els.storageMeter.textContent = t('storageStats', {
        bikes: t('bikeCountFmt', { n: stats.bikeCount, word: bikeWord }),
        sessions: t('sessionCountFmt', { n: stats.sessionCount, word: sessWord }),
        size: formatBytes(stats.estimatedBytes),
        backend
      });
    } catch (_) {
      const bikeWord = t(bikes.length === 1 ? 'bikeWordSingular' : 'bikeWordPlural');
      const sessWord = t(sessions.length === 1 ? 'fitSessionSingular' : 'fitSessionPlural');
      els.storageMeter.textContent = `${t('bikeCountFmt', { n: bikes.length, word: bikeWord })} · ${t('sessionCountFmt', { n: sessions.length, word: sessWord })}`;
    }
  }

  function renderGarage() {
    if (!els.bikeList) return;
    if (bikes.length === 0) {
      els.bikeList.innerHTML = `
        <div class="vf-card-subtitle">
          ${t('noBikesEmpty')}
        </div>
      `;
      return;
    }

    const units = getUnits();
    els.bikeList.innerHTML = bikes
      .map((bike) => {
        const count = sessions.filter((s) => s.bikeId === bike.id).length;
        const prof = tBikeProfile(bike.bikeType);
        const active = bike.id === selectedBikeId;
        const sessWord = t(count === 1 ? 'sessionWordSingular' : 'sessionsWordPlural');
        const inseamText = bike.inseamCm ? ` · ${t('inseamShort', { val: formatCm(bike.inseamCm, units) })}` : '';
        const mtbMetaParts = [];
        if (bike.suspensionType === 'full_suspension') {
          const trav = bike.rearTravelMm ? ` · ${t('travelShort', { mm: formatMm(bike.rearTravelMm, units) })}` : '';
          const sag = bike.sagPercent ? ` · ${t('sagShort', { pct: bike.sagPercent })}` : '';
          mtbMetaParts.push(`${t('suspFull')}${trav}${sag}`);
        } else if (bike.suspensionType === 'hardtail') {
          mtbMetaParts.push(t('suspHardtail'));
        }
        if (bike.crankLengthMm) mtbMetaParts.push(`${bike.crankLengthMm} mm`);
        if (bike.barWidthMm) mtbMetaParts.push(t('barShort', { val: formatMm(bike.barWidthMm, units) }));
        if (bike.dropperPost) mtbMetaParts.push(t('dropperShort'));
        const metaLine = mtbMetaParts.length ? ` · ${mtbMetaParts.join(' · ')}` : '';
        const selectedTxt = t('selectedBadge');
        const deleteTxt = t('deleteBtn');
        return `
          <div class="vf-bike-card ${active ? 'active' : ''}" data-bike-id="${escapeHtml(bike.id)}">
            <div class="vf-row-between" style="align-items:flex-start;">
              <div class="vf-stack-xs" style="flex:1;min-width:0;">
                <div class="vf-card-title vf-truncate">${escapeHtml(bike.name)}</div>
                <div class="vf-card-subtitle">${escapeHtml(prof.name)} · ${count} ${escapeHtml(sessWord)}${escapeHtml(inseamText)}${escapeHtml(metaLine)}</div>
              </div>
              <div class="vf-row vf-nowrap">
                ${active ? `<span class="vf-badge vf-badge--accent">${escapeHtml(selectedTxt)}</span>` : ''}
                <button type="button" class="vf-btn vf-btn--ghost vf-btn--sm" data-delete-bike="${escapeHtml(bike.id)}" aria-label="${escapeHtml(deleteTxt)} ${escapeHtml(bike.name)}">${escapeHtml(deleteTxt)}</button>
              </div>
            </div>
          </div>
        `;
      })
      .join('');
  }

  function localizeLabelUnits(text, units) {
    if (units !== 'imperial') return String(text || '');
    return String(text || '').replace(/(\d+(?:\.\d+)?)\s*mm\b/gi, (_, num) =>
      formatMm(Number(num), 'imperial')
    );
  }

  function renderSessions() {
    if (!els.sessionList) return;
    const bikeSessions = getSessionsForSelectedBike();
    if (!selectedBikeId || bikeSessions.length === 0) {
      els.sessionList.innerHTML = `
        <div class="vf-card-subtitle">
          ${t('noSessionsEmpty')}
        </div>
      `;
      return;
    }

    const units = getUnits();
    const newestFirst = [...bikeSessions].reverse();
    const deleteTxt = t('deleteBtn');
    const kneeLbl = tAngleShort('kneeFlex');
    const torsoLbl = tAngleShort('torso');
    const shldrLbl = tAngleShort('shoulder');
    els.sessionList.innerHTML = newestFirst
      .map((s) => {
        const tagKey = s.tag === 'before' ? 'tagBefore' : s.tag === 'after' ? 'tagAfter' : 'tagCheck';
        const tagBadge =
          s.tag === 'before'
            ? 'vf-badge--warning'
            : s.tag === 'after'
              ? 'vf-badge--success'
              : 'vf-badge--muted';
        const score = typeof s.fitScore === 'number' ? Math.round(s.fitScore) : '--';
        const saddleMm = s.measurementsMm && typeof s.measurementsMm.saddleHeight === 'number'
          ? ` · ${t('timelineSaddle', { val: formatMm(s.measurementsMm.saddleHeight, units) })}`
          : '';
        const thumb = s.thumbnailDataUrl || s.compareImageDataUrl || '';
        const fallbackLbl = t('fitSessionFallback');
        return `
          <article class="vf-session-card" data-session-id="${escapeHtml(s.id)}">
            ${thumb ? `<img class="vf-session-thumb" src="${escapeHtml(thumb)}" alt="${escapeHtml(s.label || fallbackLbl)}" />` : ''}
            <div class="vf-stack-sm" style="flex:1;min-width:0;">
              <div class="vf-row-between vf-wrap" style="gap:0.35rem;">
                <div class="vf-row vf-wrap" style="min-width:0;flex:1 1 auto;">
                  <strong class="vf-truncate" style="max-width:100%;">${escapeHtml(localizeLabelUnits(s.label || fallbackLbl, units))}</strong>
                  <span class="vf-badge ${tagBadge}">${escapeHtml(t(tagKey))}</span>
                </div>
                <span class="vf-badge vf-badge--accent vf-mono vf-nowrap">${escapeHtml(t('scoreChip', { score }))}</span>
              </div>
              <div class="vf-card-subtitle">
                ${escapeHtml(formatDateShort(s.createdAt))}${escapeHtml(saddleMm)}
                ${s.metrics ? ` · ${escapeHtml(kneeLbl)} ${Math.round(s.metrics.kneeFlex)}° · ${escapeHtml(torsoLbl)} ${Math.round(s.metrics.torso)}° · ${escapeHtml(shldrLbl)} ${Math.round(s.metrics.shoulder)}°` : ''}
              </div>
              ${s.notes ? `<div class="vf-card-subtitle">${escapeHtml(localizeLabelUnits(s.notes, units))}</div>` : ''}
              <div class="vf-row">
                <button type="button" class="vf-btn vf-btn--ghost vf-btn--sm" data-delete-session="${escapeHtml(s.id)}">${escapeHtml(deleteTxt)}</button>
              </div>
            </div>
          </article>
        `;
      })
      .join('');
  }

  async function renderComparison() {
    if (!els.comparePanel) return;
    const bikeSessions = getSessionsForSelectedBike();
    if (bikeSessions.length < 2) {
      els.comparePanel.classList.add('vf-hidden');
      return;
    }

    ensureCompareSelection(bikeSessions);
    els.comparePanel.classList.remove('vf-hidden');

    const units = getUnits();

    // Populate selectors with L/R side tags so riders can intentionally compare Left vs. Right
    const optionsHtml = bikeSessions
      .map((s) => {
        const sSide =
          s.side === 'left' || s.side === 'right'
            ? s.side === 'left'
              ? ' · L'
              : ' · R'
            : typeof s.facingRight === 'boolean'
              ? s.facingRight
                ? ' · R'
                : ' · L'
              : '';
        const tagKey = s.tag === 'before' ? 'tagBefore' : s.tag === 'after' ? 'tagAfter' : 'tagCheck';
        return `<option value="${escapeHtml(s.id)}">${escapeHtml(
          localizeLabelUnits(s.label || t('fitSessionFallback'), units)
        )} (${escapeHtml(t(tagKey))}${sSide} · ${
          typeof s.fitScore === 'number' ? Math.round(s.fitScore) : '--'
        })</option>`;
      })
      .join('');

    els.beforeSelect.innerHTML = optionsHtml;
    els.afterSelect.innerHTML = optionsHtml;
    els.beforeSelect.value = beforeSessionId;
    els.afterSelect.value = afterSessionId;

    const beforeSess = bikeSessions.find((s) => s.id === beforeSessionId) || bikeSessions[0];
    const afterSess = bikeSessions.find((s) => s.id === afterSessionId) || bikeSessions[bikeSessions.length - 1];
    const activeBike = bikes.find((b) => b.id === selectedBikeId);
    const bikeType = afterSess.bikeType || beforeSess.bikeType || activeBike?.bikeType || 'road_endurance';
    const profile = BIKE_PROFILES[bikeType] || BIKE_PROFILES.road_endurance;

    const cmp = computeComparison(beforeSess, afterSess, bikeType);

    // Mode toggle UI
    els.modeSideBtn.setAttribute('aria-pressed', compareMode === 'side' ? 'true' : 'false');
    els.modeSideBtn.classList.toggle('active', compareMode === 'side');
    els.modeOverlayBtn.setAttribute('aria-pressed', compareMode === 'overlay' ? 'true' : 'false');
    els.modeOverlayBtn.classList.toggle('active', compareMode === 'overlay');
    els.sideGrid.classList.toggle('vf-hidden', compareMode !== 'side');
    els.overlayStage.classList.toggle('vf-hidden', compareMode !== 'overlay');

    // Score delta banner + Left vs. Right Asymmetry Check banner
    const sd = Math.round(cmp.scoreDelta);
    const deltaCls = sd > 0 ? 'vf-delta-pill--pos' : sd < 0 ? 'vf-delta-pill--neg' : 'vf-delta-pill--neutral';
    const asym = cmp.asymmetry;
    const asymBannerHtml = asym?.isCrossSide
      ? asym.flagged.length > 0
        ? `<div class="vf-callout vf-callout--warning" style="flex:1 1 100%;margin-top:0.25rem;">
            <strong>${escapeHtml(t('asymDetectedTitle'))}</strong>
            <div class="vf-card-subtitle">${escapeHtml(
              t('asymDetectedDetail', {
                summary: asym.flagged.map((f) => `${tAngleShort(f.key)}: ${f.absDeltaDeg.toFixed(1)}°`).join(' · ')
              })
            )}</div>
          </div>`
        : `<div class="vf-callout vf-callout--accent" style="flex:1 1 100%;margin-top:0.25rem;">
            <strong>${escapeHtml(t('asymCleanTitle', { left: asym.beforeSide.toUpperCase(), right: asym.afterSide.toUpperCase() }))}</strong>
            <div class="vf-card-subtitle">${escapeHtml(t('asymCleanDetail'))}</div>
          </div>`
      : '';

    els.scoreDelta.innerHTML = `
      <span class="vf-delta-pill ${deltaCls} vf-mono vf-tabular">
        ${escapeHtml(t('ptsLabel', { sign: signPrefix(sd), pts: Math.abs(sd) }))}
      </span>
      <div>
        <div class="vf-card-subtitle">${escapeHtml(t(asym?.isCrossSide ? 'leftVsRightTitle' : 'fitScoreChangeTitle'))}</div>
        <div class="vf-card-title vf-mono vf-tabular">
          ${Math.round(cmp.beforeScore)} → ${Math.round(cmp.afterScore)}
        </div>
      </div>
      ${asymBannerHtml}
    `;

    // 5-Angle Delta Table + Physical Measurement Deltas
    const angleRows = METRIC_KEYS.map((k) => {
      const row = cmp.metrics[k];
      const lbl = tAngleLabel(k, false) || profile.targets[k].label;
      const trendBadge =
        row.trend === 'resolved'
          ? `<span class="vf-badge vf-badge--success">${escapeHtml(t('trendResolved'))}</span>`
          : row.trend === 'improved'
            ? `<span class="vf-badge vf-badge--success">${escapeHtml(t('trendImproved'))}</span>`
            : row.trend === 'regressed'
              ? `<span class="vf-badge vf-badge--error">${escapeHtml(t('trendRegressed'))}</span>`
              : `<span class="vf-badge vf-badge--muted">${escapeHtml(t('trendUnchanged'))}</span>`;
      return `
        <tr>
          <td><strong>${escapeHtml(lbl)}</strong></td>
          <td class="vf-mono vf-tabular">${row.before.toFixed(1).replace(/\.0$/, '')}°</td>
          <td class="vf-mono vf-tabular">${row.after.toFixed(1).replace(/\.0$/, '')}°</td>
          <td class="vf-mono vf-tabular">${formatSignedDeg(row.delta)}</td>
          <td>${trendBadge}</td>
        </tr>
      `;
    }).join('');

    const measEntries = Object.entries(cmp.measurementsMm || {});
    const measLabels = {
      saddleHeight: t('measSaddleHeight'),
      saddleSetback: t('measSaddleSetback'),
      reach: t('measReach'),
      barDrop: t('measBarDrop'),
      stemLength: t('measStemLength'),
      barWidth: t('measBarWidth')
    };
    const measRows = measEntries
      .map(([key, m]) => {
        const label = measLabels[key] || key;
        return `
          <tr>
            <td><strong>${escapeHtml(label)}</strong></td>
            <td class="vf-mono vf-tabular">${escapeHtml(formatMm(m.before, units))}</td>
            <td class="vf-mono vf-tabular">${escapeHtml(formatMm(m.after, units))}</td>
            <td class="vf-mono vf-tabular">${escapeHtml(formatDeltaMm(m.delta, units))}</td>
            <td><span class="vf-badge vf-badge--muted">${escapeHtml(t('trendSetup'))}</span></td>
          </tr>
        `;
      })
      .join('');

    els.angleDeltas.innerHTML = `
      <table class="vf-delta-table">
        <thead>
          <tr>
            <th>${escapeHtml(t('thMetric'))}</th>
            <th>${asym?.isCrossSide ? escapeHtml(asym.beforeSide.toUpperCase()) : escapeHtml(t('thBefore'))}</th>
            <th>${asym?.isCrossSide ? escapeHtml(asym.afterSide.toUpperCase()) : escapeHtml(t('thAfter'))}</th>
            <th>${escapeHtml(t('thDelta'))}</th>
            <th>${escapeHtml(t('thStatus'))}</th>
          </tr>
        </thead>
        <tbody>
          ${angleRows}
          ${measRows}
        </tbody>
      </table>
    `;

    // Pain-Risk Resolution Tracker
    const renderPainList = (ids, emptyText) => {
      if (!ids || ids.length === 0) {
        return `<div class="vf-card-subtitle">${escapeHtml(emptyText)}</div>`;
      }
      return `<div class="vf-row vf-wrap">${ids
        .map((id) => {
          const entry = PAIN_BY_ID[id];
          const label = tPainBadgeLabel(id) || (entry ? entry.title : id);
          return `<button type="button" class="vf-prevents-btn" data-open-pain="${escapeHtml(id)}">${escapeHtml(label)}</button>`;
        })
        .join('')}</div>`;
    };

    els.painResolved.innerHTML = `
      <div class="vf-card-title">${escapeHtml(t('resolvedGroupTitle', { count: cmp.painRisks.resolved.length }))}</div>
      ${renderPainList(cmp.painRisks.resolved, t('resolvedEmpty'))}
    `;
    els.painRemaining.innerHTML = `
      <div class="vf-card-title">${escapeHtml(t('remainingGroupTitle', { count: cmp.painRisks.remaining.length }))}</div>
      ${renderPainList(cmp.painRisks.remaining, t('remainingEmpty'))}
    `;
    els.painNew.innerHTML = `
      <div class="vf-card-title">${escapeHtml(t('newRisksGroupTitle', { count: cmp.painRisks.newlyFlagged.length }))}</div>
      ${renderPainList(cmp.painRisks.newlyFlagged, t('newRisksEmpty'))}
    `;

    // Render comparison visuals
    const [bImg, aImg] = await Promise.all([
      getCachedImage(beforeSess.compareImageDataUrl || beforeSess.thumbnailDataUrl),
      getCachedImage(afterSess.compareImageDataUrl || afterSess.thumbnailDataUrl)
    ]);

    requestAnimationFrame(() => {
      if (compareMode === 'side') {
        renderSessionSkeletonCanvas(els.beforeCanvas, beforeSess, bImg, '#f59e0b');
        renderSessionSkeletonCanvas(els.afterCanvas, afterSess, aImg, '#22c55e');
      } else {
        renderGhostOverlayCanvas(els.overlayCanvas, beforeSess, afterSess, bImg, aImg, overlayOpacity);
      }
    });
  }

  // Event bindings
  if (els.addBikeBtn) {
    els.addBikeBtn.addEventListener('click', () => {
      addBikeFormOpen = !addBikeFormOpen;
      els.addBikeForm.classList.toggle('vf-hidden', !addBikeFormOpen);
      if (addBikeFormOpen && els.newBikeName) {
        els.newBikeName.value = '';
        els.newBikeName.focus();
      }
    });
  }

  if (els.cancelAddBikeBtn) {
    els.cancelAddBikeBtn.addEventListener('click', () => {
      addBikeFormOpen = false;
      els.addBikeForm.classList.add('vf-hidden');
    });
  }

  const mtbFieldsWrap = document.getElementById('garage-mtb-fields');
  const syncMtbFormVisibility = () => {
    if (!mtbFieldsWrap || !els.newBikeType) return;
    const isMtb = els.newBikeType.value === 'mtb_xc' || els.newBikeType.value === 'mtb_trail';
    mtbFieldsWrap.classList.toggle('vf-hidden', !isMtb);
    const sagInput = document.getElementById('garage-bike-sag');
    if (sagInput && isMtb && !sagInput.dataset.touched) {
      sagInput.value = els.newBikeType.value === 'mtb_xc' ? '22' : '28';
    }
    const barInput = document.getElementById('garage-bike-bar-width');
    if (barInput && isMtb && !barInput.dataset.touched) {
      barInput.value = els.newBikeType.value === 'mtb_xc' ? '740' : '780';
    }
  };
  if (els.newBikeType) {
    els.newBikeType.addEventListener('change', syncMtbFormVisibility);
  }
  const sagEl = document.getElementById('garage-bike-sag');
  if (sagEl) sagEl.addEventListener('input', () => { sagEl.dataset.touched = 'true'; });
  const barEl = document.getElementById('garage-bike-bar-width');
  if (barEl) barEl.addEventListener('input', () => { barEl.dataset.touched = 'true'; });

  if (els.confirmAddBikeBtn) {
    els.confirmAddBikeBtn.addEventListener('click', async () => {
      const name = (els.newBikeName.value || '').trim();
      const bikeType = els.newBikeType.value || 'road_endurance';
      if (!name) {
        if (onToast) onToast(t('toastEnterBikeName'), 'warning');
        return;
      }
      const isMtb = bikeType === 'mtb_xc' || bikeType === 'mtb_trail';
      const payload = { name, bikeType };
      const crankVal = parseFloat(document.getElementById('garage-bike-crank')?.value || '');
      if (Number.isFinite(crankVal) && crankVal >= 150) payload.crankLengthMm = crankVal;
      if (isMtb) {
        const susp = document.getElementById('garage-bike-suspension')?.value;
        if (susp === 'hardtail' || susp === 'full_suspension') payload.suspensionType = susp;
        const trav = parseFloat(document.getElementById('garage-bike-travel')?.value || '');
        if (Number.isFinite(trav) && trav > 0) payload.rearTravelMm = trav;
        const sag = parseFloat(document.getElementById('garage-bike-sag')?.value || '');
        if (Number.isFinite(sag) && sag >= 0) payload.sagPercent = sag;
        const bw = parseFloat(document.getElementById('garage-bike-bar-width')?.value || '');
        if (Number.isFinite(bw) && bw >= 600 && bw <= 860) payload.barWidthMm = bw;
        const dropper = document.getElementById('garage-bike-dropper');
        if (dropper) payload.dropperPost = Boolean(dropper.checked);
      }
      try {
        const saved = await storage.saveBike(payload);
        storage.savePreferences({ activeBikeId: saved.id });
        addBikeFormOpen = false;
        els.addBikeForm.classList.add('vf-hidden');
        await refresh(saved.id);
        if (onToast) onToast(t('toastAddedBike', { name: saved.name }), 'success');
      } catch (err) {
        if (onToast) onToast(err.message || 'Could not add bike.', 'error');
      }
    });
  }

  if (els.bikeList) {
    els.bikeList.addEventListener('click', async (e) => {
      const delBtn = e.target.closest('[data-delete-bike]');
      if (delBtn) {
        e.stopPropagation();
        const id = delBtn.getAttribute('data-delete-bike');
        await storage.deleteBike(id);
        await refresh();
        if (onToast) onToast(t('toastDeletedBike'), 'info');
        return;
      }
      const card = e.target.closest('[data-bike-id]');
      if (card) {
        selectedBikeId = card.getAttribute('data-bike-id');
        storage.savePreferences({ activeBikeId: selectedBikeId });
        beforeSessionId = null;
        afterSessionId = null;
        renderGarage();
        renderSessions();
        await renderComparison();
        if (onGarageUpdated) onGarageUpdated(bikes, sessions, selectedBikeId);
      }
    });
  }

  if (els.sessionList) {
    els.sessionList.addEventListener('click', async (e) => {
      const delBtn = e.target.closest('[data-delete-session]');
      if (!delBtn) return;
      const id = delBtn.getAttribute('data-delete-session');
      await storage.deleteSession(id);
      await refresh(selectedBikeId);
      if (onToast) onToast(t('toastDeletedSession'), 'info');
    });
  }

  if (els.loadSampleBtn) {
    els.loadSampleBtn.addEventListener('click', async () => {
      try {
        const pair = createSampleBeforeAfterPair();
        await storage.saveBike(pair.bike);
        await storage.saveSession(pair.beforeSession);
        await storage.saveSession(pair.afterSession);
        storage.savePreferences({ activeBikeId: pair.bike.id });
        beforeSessionId = pair.beforeSession.id;
        afterSessionId = pair.afterSession.id;
        await refresh(pair.bike.id);
        if (onToast) onToast(t('toastLoadedSample'), 'success');
      } catch (err) {
        if (onToast) onToast(err.message || 'Could not load sample history.', 'error');
      }
    });
  }

  if (els.beforeSelect) {
    els.beforeSelect.addEventListener('change', () => {
      beforeSessionId = els.beforeSelect.value;
      renderComparison();
    });
  }
  if (els.afterSelect) {
    els.afterSelect.addEventListener('change', () => {
      afterSessionId = els.afterSelect.value;
      renderComparison();
    });
  }
  if (els.swapBtn) {
    els.swapBtn.addEventListener('click', () => {
      const tmp = beforeSessionId;
      beforeSessionId = afterSessionId;
      afterSessionId = tmp;
      renderComparison();
    });
  }
  if (els.modeSideBtn) {
    els.modeSideBtn.addEventListener('click', () => {
      compareMode = 'side';
      renderComparison();
    });
  }
  if (els.modeOverlayBtn) {
    els.modeOverlayBtn.addEventListener('click', () => {
      compareMode = 'overlay';
      renderComparison();
    });
  }
  if (els.opacitySlider) {
    els.opacitySlider.addEventListener('input', () => {
      overlayOpacity = Math.max(0, Math.min(1, Number(els.opacitySlider.value) / 100));
      if (els.opacityValue) els.opacityValue.textContent = `${Math.round(overlayOpacity * 100)}%`;
      renderComparison();
    });
  }

  if (els.comparePanel) {
    els.comparePanel.addEventListener('click', (e) => {
      const painBtn = e.target.closest('[data-open-pain]');
      if (painBtn && onOpenPain) {
        onOpenPain(painBtn.getAttribute('data-open-pain'));
      }
    });
  }

  // Export JSON backup
  if (els.exportBtn) {
    els.exportBtn.addEventListener('click', async () => {
      try {
        const backup = await storage.exportBackup();
        const json = JSON.stringify(backup, null, 2);
        const blob = new Blob([json], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const dateStr = new Date().toISOString().slice(0, 10);
        const a = document.createElement('a');
        a.href = url;
        a.download = `velofit-backup-${dateStr}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        if (onToast) onToast(t('toastExported'), 'success');
      } catch (err) {
        if (onToast) onToast(err.message || 'Backup export failed.', 'error');
      }
    });
  }

  // Import JSON backup (strictly validated; rejects malformed or wrong schema safely)
  if (els.importInput) {
    els.importInput.addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try {
        const text = await file.text();
        let parsed;
        try {
          parsed = JSON.parse(text);
        } catch (_) {
          throw new Error('Invalid JSON file: could not parse backup.');
        }
        const res = await storage.importBackup(parsed, { mode: 'merge' });
        await refresh();
        if (onToast) {
          onToast(
            t('toastImported', { bikes: res.bikesImported, sessions: res.sessionsImported }),
            'success'
          );
        }
      } catch (err) {
        if (onToast) onToast(err.message || 'Backup import failed — existing data preserved.', 'error');
      }
    });
  }

  return {
    refresh,
    rerender() {
      if (els.newBikeType) {
        Array.from(els.newBikeType.options).forEach((opt) => {
          opt.textContent = tBikeProfile(opt.value).name;
        });
      }
      renderGarage();
      renderSessions();
      renderComparison();
      renderStorageMeter();
    },
    openBikeComparison(bikeId) {
      selectedBikeId = bikeId;
      beforeSessionId = null;
      afterSessionId = null;
      return refresh(bikeId);
    },
    getBikes: () => bikes,
    getSessions: () => sessions,
    getSelectedBikeId: () => selectedBikeId
  };
}
