/**
 * VeloFit v5.3 — Interactive Full-Body Pain Map + Dedicated Close-Up Illustrations
 */

import { t, tLandmark, tPain } from './i18n.js?v=28';

export function renderPaintersTapeSvg() {
  return `
    <div style="position:relative;border-radius:12px;overflow:hidden;border:1px solid var(--color-border);background:#0f1412;">
      <img src="./images/cyclist-tape-guide.jpg" alt="Painter's tape placement on cycling joints" style="width:100%;height:auto;display:block;" />
      <div style="padding:0.5rem 0.7rem;font-size:0.75rem;color:var(--color-text-muted);background:var(--color-surface-subtle);text-align:center;line-height:1.4;">
        ${t('tapeCaptionHtml')}
      </div>
    </div>
  `;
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
