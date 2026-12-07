/**
 * VeloFit v5.3 — Interactive Full-Body Pain Map + Dedicated Close-Up Illustrations
 */

import { t, tLandmark, tPain } from './i18n.js?v=30';
import { formatCm } from './units.js';

// Calibrated (% of 16:9 image) to images/tape-instruction-side.jpg
const TAPE_SIDE_DOTS = {
  hip:      { x: 44.0, y: 35.0, num: '1' },
  hipWrong: { x: 43.0, y: 25.5 },
  knee:     { x: 51.8, y: 54.5, num: '2' },
  ankle:    { x: 50.1, y: 75.5, num: '3' },
  foot:     { x: 53.7, y: 81.2, num: '4' }
};

// Calibrated (% of 16:9 image) to images/tape-instruction-rear.jpg
const TAPE_REAR_DOTS = {
  psisL:     { x: 47.4, y: 26.5 },
  psisR:     { x: 52.8, y: 26.5 },
  seatTop:   { x: 50.1, y: 44.0 },
  seatBot:   { x: 50.1, y: 46.8 },
  kneeL:     { x: 45.8, y: 58.0 },
  kneeR:     { x: 54.2, y: 53.8 },
  achillesL: { x: 46.0, y: 71.2 },
  achillesR: { x: 54.2, y: 65.0 }
};

function computeZoomTransform(focusX, focusY, scale) {
  if (!(scale > 1.01)) return 'translate(0%, 0%) scale(1)';
  const minT = 100 * (1 - scale);
  const clampT = (val) => Math.max(minT, Math.min(0, val));
  const tx = clampT(50 - scale * focusX).toFixed(2);
  const ty = clampT(50 - scale * focusY).toFixed(2);
  return `translate(${tx}%, ${ty}%) scale(${scale.toFixed(2)})`;
}

export function renderPaintersTapeSvg(units = 'metric') {
  const hipDrop = formatCm(10, units);
  return `
    <div style="position:relative;border-radius:12px;overflow:hidden;border:1px solid var(--color-border);background:#0f1412;">
      <img src="./images/tape-instruction-side.jpg" alt="Painter's tape placement on cycling joints" style="width:100%;height:auto;display:block;" />
      <div style="padding:0.5rem 0.7rem;font-size:0.75rem;color:var(--color-text-muted);background:var(--color-surface-subtle);text-align:center;line-height:1.4;">
        ${t('tapeCaptionHtml', { hipDrop })}
      </div>
    </div>
  `;
}

export function mountTapeVideoGuide(container, { units = 'metric', autoplay = true } = {}) {
  if (!container) return () => {};
  const hipDrop = formatCm(10, units);
  const dotSize = units === 'imperial' ? '3/4"' : '2×2 cm';
  const prefersReduced =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const steps = [
    {
      view: 'side',
      scale: 1,
      focus: { x: 50, y: 50 },
      dots: ['hip', 'knee', 'ankle', 'foot'],
      showWrongHip: false,
      pillKey: 'tapeStep0Pill',
      titleKey: 'tapeStep0Title',
      textKey: 'tapeStep0Text'
    },
    {
      view: 'side',
      scale: 2.25,
      focus: { x: 44.0, y: 31.5 },
      dots: ['hip'],
      showWrongHip: true,
      pillKey: 'tapeStep1Pill',
      titleKey: 'tapeStep1Title',
      textKey: 'tapeStep1Text'
    },
    {
      view: 'side',
      scale: 2.25,
      focus: { x: 51.8, y: 54.5 },
      dots: ['knee'],
      showWrongHip: false,
      pillKey: 'tapeStep2Pill',
      titleKey: 'tapeStep2Title',
      textKey: 'tapeStep2Text'
    },
    {
      view: 'side',
      scale: 2.3,
      focus: { x: 50.1, y: 74.0 },
      dots: ['ankle'],
      showWrongHip: false,
      pillKey: 'tapeStep3Pill',
      titleKey: 'tapeStep3Title',
      textKey: 'tapeStep3Text'
    },
    {
      view: 'side',
      scale: 2.3,
      focus: { x: 53.7, y: 81.2 },
      dots: ['foot'],
      showWrongHip: false,
      pillKey: 'tapeStep4Pill',
      titleKey: 'tapeStep4Title',
      textKey: 'tapeStep4Text'
    },
    {
      view: 'rear',
      scale: 1.38,
      focus: { x: 50.1, y: 49.0 },
      dots: Object.keys(TAPE_REAR_DOTS),
      showWrongHip: false,
      pillKey: 'tapeStep5Pill',
      titleKey: 'tapeStep5Title',
      textKey: 'tapeStep5Text'
    }
  ];

  let activeIdx = 0;
  let playing = Boolean(autoplay && !prefersReduced);
  let timerId = null;

  container.innerHTML = `
    <div class="vf-tape-player" data-testid="tape-video-player">
      <div class="vf-tape-stage">
        <div class="vf-tape-viewport" data-role="viewport">
          <img class="vf-tape-img" data-role="img" src="./images/tape-instruction-side.jpg" alt="" />
          <div data-role="overlays"></div>
        </div>
        <div class="vf-tape-hud-top">
          <span class="vf-tape-step-badge" data-role="badge"></span>
        </div>
        <div class="vf-tape-progress">
          <div class="vf-tape-progress-fill" data-role="progress"></div>
        </div>
      </div>
      <div class="vf-tape-caption-bar" data-role="caption"></div>
      <div class="vf-tape-controls">
        <div class="vf-row" style="gap:0.35rem;">
          <button type="button" class="vf-btn vf-btn--secondary vf-btn--sm" data-role="prev" aria-label="${t('tapeVidPrev')}">${t('tapeVidPrev')}</button>
          <button type="button" class="vf-btn vf-btn--primary vf-btn--sm" data-role="play"></button>
          <button type="button" class="vf-btn vf-btn--secondary vf-btn--sm" data-role="next" aria-label="${t('tapeVidNext')}">${t('tapeVidNext')}</button>
        </div>
        <div class="vf-tape-pills" data-role="pills">
          ${steps
            .map(
              (s, i) =>
                `<button type="button" class="vf-tape-pill" data-step-idx="${i}">${t(s.pillKey)}</button>`
            )
            .join('')}
        </div>
      </div>
    </div>
  `;

  const viewportEl = container.querySelector('[data-role="viewport"]');
  const imgEl = container.querySelector('[data-role="img"]');
  const overlaysEl = container.querySelector('[data-role="overlays"]');
  const badgeEl = container.querySelector('[data-role="badge"]');
  const captionEl = container.querySelector('[data-role="caption"]');
  const progressEl = container.querySelector('[data-role="progress"]');
  const playBtn = container.querySelector('[data-role="play"]');
  const prevBtn = container.querySelector('[data-role="prev"]');
  const nextBtn = container.querySelector('[data-role="next"]');
  const pillsEl = container.querySelector('[data-role="pills"]');

  function clearAdvanceTimer() {
    if (timerId !== null) {
      clearInterval(timerId);
      timerId = null;
    }
  }

  function renderStep() {
    if (!container.isConnected) {
      clearAdvanceTimer();
      return;
    }
    const st = steps[activeIdx];
    const targetSrc = st.view === 'rear' ? './images/tape-instruction-rear.jpg' : './images/tape-instruction-side.jpg';
    const title = t(st.titleKey);
    if (imgEl && !imgEl.getAttribute('src')?.endsWith(targetSrc.slice(1))) {
      imgEl.setAttribute('src', targetSrc);
    }
    if (imgEl) imgEl.setAttribute('alt', title);

    if (overlaysEl) {
      const dotTable = st.view === 'rear' ? TAPE_REAR_DOTS : TAPE_SIDE_DOTS;
      const smallCls = st.view === 'rear' ? ' vf-tape-ring--sm' : '';
      let html = st.dots
        .map((key) => {
          const pt = dotTable[key];
          if (!pt) return '';
          const badge = pt.num ? `<span class="vf-tape-num">${pt.num}</span>` : '';
          return `<div class="vf-tape-ring${smallCls}" style="left:${pt.x}%;top:${pt.y}%;"><span class="vf-tape-ring-pulse"></span>${badge}</div>`;
        })
        .join('');
      if (st.showWrongHip) {
        const w = TAPE_SIDE_DOTS.hipWrong;
        html += `<div class="vf-tape-wrong" style="left:${w.x}%;top:${w.y}%;">${t('tapeVidNotHere')}</div>`;
      }
      overlaysEl.innerHTML = html;
    }

    if (viewportEl) {
      viewportEl.style.setProperty('--vf-inv-scale', String((1 / (st.scale || 1)).toFixed(3)));
      viewportEl.style.transform = computeZoomTransform(st.focus.x, st.focus.y, st.scale);
    }
    if (badgeEl) {
      badgeEl.textContent = t('tapeVidStepBadge', { cur: activeIdx + 1, total: steps.length, title });
    }
    if (captionEl) {
      captionEl.textContent = t(st.textKey, { hipDrop, dotSize });
    }
    if (playBtn) {
      playBtn.textContent = t(playing ? 'tapeVidPause' : 'tapeVidPlay');
    }
    if (progressEl) {
      progressEl.classList.remove('is-playing');
      void progressEl.offsetWidth;
      if (playing) progressEl.classList.add('is-playing');
    }
    if (pillsEl) {
      pillsEl.querySelectorAll('.vf-tape-pill').forEach((btn, idx) => {
        btn.classList.toggle('active', idx === activeIdx);
      });
    }
  }

  function startAdvanceTimer() {
    clearAdvanceTimer();
    if (!playing) return;
    timerId = setInterval(() => {
      if (!container.isConnected) {
        clearAdvanceTimer();
        return;
      }
      activeIdx = (activeIdx + 1) % steps.length;
      renderStep();
    }, 3800);
  }

  function stopPlaying() {
    playing = false;
    clearAdvanceTimer();
  }

  playBtn?.addEventListener('click', () => {
    playing = !playing;
    renderStep();
    if (playing) startAdvanceTimer();
    else clearAdvanceTimer();
  });

  prevBtn?.addEventListener('click', () => {
    stopPlaying();
    activeIdx = (activeIdx - 1 + steps.length) % steps.length;
    renderStep();
  });

  nextBtn?.addEventListener('click', () => {
    stopPlaying();
    activeIdx = (activeIdx + 1) % steps.length;
    renderStep();
  });

  pillsEl?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-step-idx]');
    if (!btn) return;
    const idx = Number(btn.getAttribute('data-step-idx'));
    if (!Number.isInteger(idx) || idx < 0 || idx >= steps.length) return;
    stopPlaying();
    activeIdx = idx;
    renderStep();
  });

  renderStep();
  if (playing) startAdvanceTimer();

  return () => {
    clearAdvanceTimer();
  };
}

// Overview body map coordinates on images/cyclist-anatomy-base.jpg (16:9)
const OVERVIEW_ZONES = [
  { id: 'neck_shoulder', x: 54.0, y: 18.0, short: 'Neck & Shoulders' },
  { id: 'low_back',      x: 42.5, y: 27.5, short: 'Lower Back' },
  { id: 'saddle_area',   x: 38.5, y: 39.5, short: 'Saddle Area' },
  { id: 'hands_wrists',  x: 65.5, y: 45.5, short: 'Hands & Wrists' },
  { id: 'knee_front',    x: 56.0, y: 46.0, short: 'Front Knee' },
  { id: 'knee_outside',  x: 52.5, y: 49.0, short: 'Outer Knee (ITB)' },
  { id: 'knee_back',     x: 47.5, y: 50.5, short: 'Back Knee' },
  { id: 'knee_inside',   x: 50.5, y: 54.5, short: 'Inner Knee' },
  { id: 'foot_achilles', x: 47.5, y: 66.0, short: 'Foot & Achilles' }
];

/**
 * Interactive full-body cyclist map where all 9 pain zones are hoverable & clickable.
 */
export function renderInteractivePainMap(selectedPainId = 'knee_front', units = 'metric') {
  const pins = OVERVIEW_ZONES.map((z) => {
    const active = z.id === selectedPainId;
    const p = tPain(z.id, units);
    const shortLabel = p?.short || z.short;
    const hoverTitle = t('painMapHotspotTitle', { zone: shortLabel });
    return `
      <button
        type="button"
        class="vf-map-hotspot ${active ? 'active' : ''}"
        data-map-pain="${z.id}"
        title="${hoverTitle}"
        aria-label="${shortLabel}"
        style="left:${z.x}%;top:${z.y}%;"
      >
        <span class="vf-map-dot"></span>
        <span class="vf-map-tooltip">${shortLabel}</span>
      </button>
    `;
  }).join('');

  return `
    <div class="vf-pain-map-wrap">
      <img src="./images/cyclist-anatomy-base.jpg" alt="Interactive cycling pain body map" style="width:100%;height:auto;display:block;" />
      ${pins}
      <div style="position:absolute;left:10px;bottom:10px;padding:4px 10px;border-radius:8px;background:rgba(15,20,18,0.82);color:#f1f5f2;font-size:0.74rem;font-weight:600;pointer-events:none;">
        ${t('painMapHint')}
      </div>
    </div>
  `;
}

// Dedicated close-up images + exact hotspot coordinates for each of the 9 pain zones
const CLOSEUP_PAIN = {
  knee_front:    { img: './images/closeup-knee.jpg',        x: 45.0, y: 45.0, tag: 'Front of Knee (Patella)',      angle: 'Target: 32°–40° Dynamic Knee (25°–35° Static) · TDC <115°' },
  knee_back:     { img: './images/closeup-knee.jpg',        x: 56.5, y: 47.0, tag: 'Back of Knee (Hamstring)',     angle: 'Target: 32°–40° Dynamic Knee · Foot Pitch <22°' },
  knee_outside:  { img: './images/closeup-knee.jpg',        x: 52.0, y: 46.0, tag: 'Outside of Knee (IT Band)',    angle: 'Target: 32°–40° Dynamic Knee · 4.5°–6° Float' },
  knee_inside:   { img: './images/closeup-knee.jpg',        x: 24.0, y: 24.0, tag: 'Inside of Knee (Medial)',      angle: 'Target: Neutral Cleats · Arch Support · No Valgus' },
  low_back:      { img: './images/closeup-back-neck.jpg',   x: 70.0, y: 72.0, tag: 'Lower Back (Lumbar)',          angle: 'Target: Hip Bounce <10 mm · TDC Hip ≥48° (≥50° MTB)' },
  neck_shoulder: { img: './images/closeup-back-neck.jpg',   x: 47.0, y: 24.0, tag: 'Neck & Upper Shoulders',       angle: 'Target: 75°–90° Road / 68°–85° Trail Shoulder' },
  hands_wrists:  { img: './images/closeup-hands-wrist.jpg', x: 54.0, y: 55.0, tag: 'Hands & Wrists (Ulnar Nerve)', angle: 'Check First: Level Saddle (0° to −1°) & Brake Lever Angle' },
  saddle_area:   { img: './images/closeup-saddle.jpg',      x: 45.0, y: 62.0, tag: 'Saddle / Sit-Bone Area',       angle: 'Target: Hip Bounce <10 mm · Rear Rock <4° · Width +20–25 mm' },
  foot_achilles: { img: './images/closeup-foot-ankle.jpg',  x: 42.5, y: 63.0, tag: 'Foot & Achilles Tendon',       angle: 'Target: Ankling Delta <20° · Foot Pitch 0°–22° · Rearward Cleats' }
};

export function renderPainZoneSvg(painId, units = 'metric') {
  const pt = CLOSEUP_PAIN[painId] || CLOSEUP_PAIN.knee_front;
  const loc = tPain(painId, units);
  const tagTxt = loc?.tag || pt.tag;
  const angleTxt = loc?.angle || pt.angle;
  return `
    <div style="position:relative;border-radius:12px;overflow:hidden;border:1px solid var(--color-border);background:#0f1412;">
      <img src="${pt.img}" alt="${tagTxt}" style="width:100%;height:auto;display:block;" />
      <div style="position:absolute;left:${pt.x}%;top:${pt.y}%;transform:translate(-50%,-50%);width:48px;height:48px;border-radius:999px;background:radial-gradient(circle, rgba(239,68,68,0.72) 0%, rgba(239,68,68,0.22) 55%, rgba(239,68,68,0) 78%);border:2px solid #ef4444;box-shadow:0 0 16px rgba(239,68,68,0.85);pointer-events:none;"></div>
      <div style="position:absolute;left:${pt.x}%;top:${pt.y}%;transform:translate(-50%,-50%);width:10px;height:10px;border-radius:999px;background:#ef4444;border:2px solid #ffffff;pointer-events:none;"></div>
      <div style="position:absolute;left:10px;top:10px;padding:4px 10px;border-radius:8px;background:rgba(15,20,18,0.86);color:#fca5a5;font-size:0.75rem;font-weight:700;border:1px solid rgba(239,68,68,0.5);">
        ● ${tagTxt}
      </div>
      <div style="position:absolute;left:10px;right:10px;bottom:10px;padding:5px 10px;border-radius:8px;background:rgba(15,20,18,0.86);color:#86efac;font-size:0.74rem;font-weight:600;border:1px solid rgba(47,179,115,0.45);text-align:center;">
        ${angleTxt}
      </div>
    </div>
  `;
}

// Percentage coordinates calibrated to images/cyclist-tape-guide.jpg (16:9)
const PIN_HOTSPOTS = {
  wrist:    { x: 65.5, y: 44.5, label: 'Outer Wrist (Ulnar Styloid)',          tip: 'Place pin on the small bony bump on the outside of your wrist while holding the hoods or grips.' },
  elbow:    { x: 58.8, y: 33.5, label: 'Outer Elbow (Lateral Epicondyle)',     tip: 'Place pin on the center pivot of your outer elbow joint—not on the forearm muscle.' },
  shoulder: { x: 55.6, y: 16.5, label: 'Shoulder Tip (Acromion)',              tip: 'Feel the bony ridge at the top-outer edge of your shoulder and place the pin right on its center.' },
  hip:      { x: 40.6, y: 37.5, label: 'Greater Trochanter (Side Hip Joint)',  tip: 'Stand up, press fingertips into the side of your upper thigh ~10 cm below your waistband, and swing your leg forward/back. Tape the bony knob you feel rotating—NOT the top rim of your pelvis (iliac crest).' },
  knee:     { x: 48.8, y: 60.5, label: 'Outer Knee (Lateral Femoral Condyle)', tip: 'Place pin slightly behind the kneecap in the center of the outer knee joint hinge.' },
  ankle:    { x: 42.4, y: 81.0, label: 'Outer Ankle (Lateral Malleolus)',      tip: 'Place pin directly on the prominent round bone on the outside of your ankle (and add a 4th tape dot on your 5th metatarsal / ball of foot over the pedal axle).' }
};

export function renderPinGuideSvg(pinKey) {
  const pt = PIN_HOTSPOTS[pinKey] || PIN_HOTSPOTS.knee;
  const loc = tLandmark(pinKey);
  const title = loc?.guideLabel || pt.label;
  const tip = loc?.guideTip || pt.tip;
  return {
    title,
    tip,
    svg: `
      <div style="position:relative;border-radius:12px;overflow:hidden;border:1px solid var(--color-border);background:#0f1412;">
        <img src="./images/cyclist-tape-guide.jpg" alt="${title}" style="width:100%;height:auto;display:block;" />
        <div style="position:absolute;left:${pt.x}%;top:${pt.y}%;transform:translate(-50%,-50%);width:42px;height:42px;border-radius:999px;background:rgba(47,179,115,0.22);border:2.5px solid #2fb373;box-shadow:0 0 14px rgba(47,179,115,0.85);pointer-events:none;"></div>
        <div style="position:absolute;left:10px;top:10px;padding:4px 10px;border-radius:8px;background:rgba(15,20,18,0.86);color:#86efac;font-size:0.75rem;font-weight:700;border:1px solid rgba(47,179,115,0.55);">
          ${t('pinTargetBanner', { target: title })}
        </div>
      </div>
    `
  };
}
