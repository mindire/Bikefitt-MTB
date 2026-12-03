/**
 * VeloFit v3.5 — Realistic Anatomical Illustrations + Skin-Hotspot Overlays
 * - Real studio painter's tape placement photo (images/cyclist-tape-guide.jpg)
 * - Real anatomical muscle/skin illustration (images/cyclist-anatomy-base.jpg)
 *   with precision skin-hotspot markers for all 9 pain zones & 6 joint pins.
 */

export function renderPaintersTapeSvg() {
  return `
    <div style="position:relative;border-radius:12px;overflow:hidden;border:1px solid var(--color-border);background:#0f1412;">
      <img src="./images/cyclist-tape-guide.jpg" alt="Painter's tape placement on 6 cycling joints" style="width:100%;height:auto;display:block;" />
      <div style="padding:0.45rem 0.7rem;font-size:0.75rem;color:var(--color-text-muted);background:var(--color-surface-subtle);text-align:center;">
        Yellow tape dots: Shoulder · Elbow · Wrist · Hip Bone · Outer Knee · Outer Ankle
      </div>
    </div>
  `;
}

// Percentage coordinates calibrated to images/cyclist-anatomy-base.jpg (16:9)
const PAIN_HOTSPOTS = {
  knee_front:    { x: 54.5, y: 47.0, tag: 'Front of Knee (Patella)' },
  knee_back:     { x: 49.0, y: 49.5, tag: 'Back of Knee (Hamstring)' },
  knee_outside:  { x: 52.0, y: 48.0, tag: 'Outside of Knee (IT Band)' },
  knee_inside:   { x: 51.0, y: 50.5, tag: 'Inside of Knee (Medial)' },
  low_back:      { x: 42.5, y: 27.5, tag: 'Lower Back (Lumbar)' },
  neck_shoulder: { x: 54.0, y: 18.0, tag: 'Neck & Upper Shoulders' },
  hands_wrists:  { x: 65.5, y: 45.5, tag: 'Hands & Wrists' },
  saddle_area:   { x: 39.5, y: 39.0, tag: 'Saddle / Sit-Bone Area' },
  foot_achilles: { x: 47.5, y: 66.0, tag: 'Foot & Achilles Tendon' }
};

export function renderPainZoneSvg(painId) {
  const pt = PAIN_HOTSPOTS[painId] || PAIN_HOTSPOTS.knee_front;
  return `
    <div style="position:relative;border-radius:12px;overflow:hidden;border:1px solid var(--color-border);background:#0f1412;">
      <img src="./images/cyclist-anatomy-base.jpg" alt="Pain zone: ${pt.tag}" style="width:100%;height:auto;display:block;" />
      <div style="position:absolute;left:${pt.x}%;top:${pt.y}%;transform:translate(-50%,-50%);width:42px;height:42px;border-radius:999px;background:radial-gradient(circle, rgba(239,68,68,0.68) 0%, rgba(239,68,68,0.22) 55%, rgba(239,68,68,0) 75%);border:2px solid #ef4444;box-shadow:0 0 14px rgba(239,68,68,0.75);pointer-events:none;"></div>
      <div style="position:absolute;left:${pt.x}%;top:${pt.y}%;transform:translate(-50%,-50%);width:10px;height:10px;border-radius:999px;background:#ef4444;border:2px solid #ffffff;pointer-events:none;"></div>
      <div style="position:absolute;left:10px;top:10px;padding:4px 10px;border-radius:8px;background:rgba(15,20,18,0.82);color:#fca5a5;font-size:0.76rem;font-weight:700;border:1px solid rgba(239,68,68,0.5);">
        ● ${pt.tag}
      </div>
    </div>
  `;
}

// Percentage coordinates calibrated to images/cyclist-tape-guide.jpg (16:9)
const PIN_HOTSPOTS = {
  wrist:    { x: 65.5, y: 44.5, zoom: 'Outer Wrist (Ulnar Styloid)', tip: 'Place pin on the small bony bump on the outside of your wrist while holding the hoods or grips.' },
  elbow:    { x: 58.8, y: 33.5, zoom: 'Outer Elbow (Lateral Epicondyle)', tip: 'Place pin on the center pivot of your outer elbow joint—not on the forearm muscle.' },
  shoulder: { x: 55.6, y: 16.5, zoom: 'Shoulder Tip (Acromion)', tip: 'Feel the bony ridge at the top-outer edge of your shoulder and place the pin right on its center.' },
  hip:      { x: 40.6, y: 37.5, zoom: 'Hip Joint (Greater Trochanter)', tip: 'Lift your leg slightly to feel the hard bony knob rotating on your outer upper thigh. Most important pin for saddle height!' },
  knee:     { x: 48.8, y: 60.5, zoom: 'Outer Knee (Lateral Femoral Condyle)', tip: 'Place pin slightly behind the kneecap in the center of the outer knee joint hinge.' },
  ankle:    { x: 42.4, y: 81.0, zoom: 'Outer Ankle (Lateral Malleolus)', tip: 'Place pin directly on the prominent round bone on the outside of your ankle.' }
};

export function renderPinGuideSvg(pinKey) {
  const pt = PIN_HOTSPOTS[pinKey] || PIN_HOTSPOTS.knee;
  return {
    title: pt.zoom,
    tip: pt.tip,
    svg: `
      <div style="position:relative;border-radius:12px;overflow:hidden;border:1px solid var(--color-border);background:#0f1412;">
        <img src="./images/cyclist-tape-guide.jpg" alt="${pt.zoom}" style="width:100%;height:auto;display:block;" />
        <div style="position:absolute;left:${pt.x}%;top:${pt.y}%;transform:translate(-50%,-50%);width:40px;height:40px;border-radius:999px;background:rgba(47,179,115,0.22);border:2.5px solid #2fb373;box-shadow:0 0 14px rgba(47,179,115,0.85);pointer-events:none;"></div>
        <div style="position:absolute;left:10px;top:10px;padding:4px 10px;border-radius:8px;background:rgba(15,20,18,0.84);color:#86efac;font-size:0.76rem;font-weight:700;border:1px solid rgba(47,179,115,0.55);">
          Target: ${pt.zoom}
        </div>
      </div>
    `
  };
}
