/**
 * VeloFit v3.4 — Offline Anatomical SVG Diagrams
 * - Painter's tape placement guide (6 bony landmarks)
 * - 9 Pain Locator diagrams highlighting exact ache zone
 * - 6 Joint Pinpoint detail diagrams for Step 2 popup
 */

const CYCLIST_BASE = `
  <g stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" fill="none" opacity="0.32">
    <circle cx="88" cy="158" r="34"/>
    <circle cx="242" cy="158" r="34"/>
    <path d="M88 158 L148 158 L128 108 L88 158 M148 158 L212 104 L128 108 M212 104 L242 158"/>
    <path d="M128 108 L122 92 M108 92 L138 92 M212 104 L224 94 L234 94"/>
  </g>
  <g stroke="currentColor" stroke-width="6" stroke-linecap="round" stroke-linejoin="round" fill="none" opacity="0.65">
    <path d="M124 88 L178 48"/>
    <path d="M178 48 L206 72 L232 92"/>
    <path d="M124 88 L156 128 L154 176"/>
  </g>
  <circle cx="192" cy="30" r="11" fill="currentColor" opacity="0.65"/>
`;

/**
 * Full side-view diagram showing where to place bright painter's tape dots.
 */
export function renderPaintersTapeSvg() {
  const markers = [
    { x: 178, y: 48, label: 'Shoulder', lx: 120, ly: 26 },
    { x: 206, y: 72, label: 'Elbow', lx: 222, ly: 58 },
    { x: 232, y: 92, label: 'Wrist', lx: 250, ly: 86 },
    { x: 124, y: 88, label: 'Hip Bone', lx: 42, ly: 78 },
    { x: 156, y: 128, label: 'Outer Knee', lx: 176, ly: 132 },
    { x: 154, y: 176, label: 'Outer Ankle', lx: 176, ly: 184 }
  ];
  const dots = markers
    .map(
      (m) => `
      <line x1="${m.x}" y1="${m.y}" x2="${m.lx + 24}" y2="${m.ly - 3}" stroke="#f59e0b" stroke-width="1.2" stroke-dasharray="2 2"/>
      <rect x="${m.x - 5}" y="${m.y - 5}" width="10" height="10" rx="2" fill="#facc15" stroke="#141c17" stroke-width="1.5"/>
      <text x="${m.lx}" y="${m.ly}" fill="currentColor" font-size="10.5" font-weight="700" font-family="system-ui,sans-serif">${m.label}</text>
    `
    )
    .join('');

  return `
    <svg viewBox="0 0 320 205" style="width:100%;height:auto;border-radius:10px;background:var(--color-surface-subtle);border:1px solid var(--color-border);display:block;" role="img" aria-label="Painter's tape placement on 6 cycling joints">
      ${CYCLIST_BASE}
      ${dots}
      <text x="160" y="198" text-anchor="middle" fill="var(--color-text-muted)" font-size="9.5" font-family="system-ui,sans-serif">Yellow squares = 1 cm bright painter's tape dots on camera-facing side</text>
    </svg>
  `;
}

const PAIN_COORDS = {
  knee_front:    { x: 162, y: 125, tag: 'Front of Knee (Patella)' },
  knee_back:     { x: 148, y: 130, tag: 'Back of Knee (Hamstring)' },
  knee_outside:  { x: 156, y: 128, tag: 'Outside of Knee (IT Band)' },
  knee_inside:   { x: 156, y: 128, tag: 'Inside of Knee (Medial)' },
  low_back:      { x: 136, y: 78,  tag: 'Lower Back (Lumbar)' },
  neck_shoulder: { x: 180, y: 44,  tag: 'Neck & Upper Shoulders' },
  hands_wrists:  { x: 232, y: 92,  tag: 'Hands & Wrists' },
  saddle_area:   { x: 124, y: 92,  tag: 'Saddle / Sit-Bone Area' },
  foot_achilles: { x: 154, y: 178, tag: 'Foot & Achilles Tendon' }
};

/**
 * Anatomical diagram highlighting the selected pain zone.
 */
export function renderPainZoneSvg(painId) {
  const pt = PAIN_COORDS[painId] || PAIN_COORDS.knee_front;
  return `
    <svg viewBox="0 0 320 200" style="width:100%;max-height:190px;border-radius:10px;background:var(--color-surface-subtle);border:1px solid var(--color-border);display:block;" role="img" aria-label="Pain location: ${pt.tag}">
      ${CYCLIST_BASE}
      <circle cx="${pt.x}" cy="${pt.y}" r="18" fill="rgba(220,38,38,0.18)" stroke="#ef4444" stroke-width="1.5"/>
      <circle cx="${pt.x}" cy="${pt.y}" r="7" fill="#ef4444" stroke="#ffffff" stroke-width="2"/>
      <rect x="8" y="8" width="182" height="24" rx="6" fill="rgba(220,38,38,0.14)" stroke="rgba(220,38,38,0.35)"/>
      <text x="18" y="24" fill="#ef4444" font-size="11" font-weight="700" font-family="system-ui,sans-serif">${pt.tag}</text>
    </svg>
  `;
}

const PIN_COORDS = {
  wrist:    { x: 232, y: 92,  zoom: 'Outer Wrist (Ulnar Styloid)', tip: 'Place pin on the small bony bump on the outside of your wrist while holding the hoods or grips.' },
  elbow:    { x: 206, y: 72,  zoom: 'Outer Elbow (Lateral Epicondyle)', tip: 'Place pin on the center pivot of your outer elbow joint—not on the forearm muscle.' },
  shoulder: { x: 178, y: 48,  zoom: 'Shoulder Tip (Acromion)', tip: 'Feel the bony ridge at the top-outer edge of your shoulder and place the pin right on its center.' },
  hip:      { x: 124, y: 88,  zoom: 'Hip Joint (Greater Trochanter)', tip: 'Lift your leg slightly to feel the hard bony knob rotating on your outer upper thigh. Most important pin for saddle height!' },
  knee:     { x: 156, y: 128, zoom: 'Outer Knee (Lateral Femoral Condyle)', tip: 'Place pin slightly behind the kneecap in the center of the outer knee joint hinge.' },
  ankle:    { x: 154, y: 176, zoom: 'Outer Ankle (Lateral Malleolus)', tip: 'Place pin directly on the prominent round bone on the outside of your ankle.' }
};

/**
 * Highlighted joint diagram for Step 2 pinpoint popup modal.
 */
export function renderPinGuideSvg(pinKey) {
  const pt = PIN_COORDS[pinKey] || PIN_COORDS.knee;
  return {
    title: pt.zoom,
    tip: pt.tip,
    svg: `
      <svg viewBox="0 0 320 200" style="width:100%;max-height:195px;border-radius:10px;background:var(--color-surface-subtle);border:1px solid var(--color-border);display:block;" role="img" aria-label="${pt.zoom}">
        ${CYCLIST_BASE}
        <circle cx="${pt.x}" cy="${pt.y}" r="20" fill="rgba(47,179,115,0.20)" stroke="#2fb373" stroke-width="2" stroke-dasharray="4 3"/>
        <rect x="${pt.x - 5}" y="${pt.y - 5}" width="10" height="10" rx="2" fill="#facc15" stroke="#141c17" stroke-width="1.5"/>
        <text x="160" y="192" text-anchor="middle" fill="var(--color-text-muted)" font-size="10" font-family="system-ui,sans-serif">Target: ${pt.zoom} (yellow dot = painter's tape)</text>
      </svg>
    `
  };
}
