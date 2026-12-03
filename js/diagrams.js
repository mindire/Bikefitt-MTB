/**
 * VeloFit v3.6 — Close-Up Zoomed Anatomical Illustrations & Skin-Hotspot Overlays
 * - Full studio painter's tape placement photo (images/cyclist-tape-guide.jpg)
 * - 2.1x close-up zoomed skin/muscle hotspots for all 9 pain zones with target angles
 * - 2.0x close-up zoomed joint placement popups for all 6 pins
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
  knee_front:    { x: 54.5, y: 47.0, zoom: 2.2, tag: 'Front of Knee (Patella)',      angle: 'Target: 30°–40° Dynamic Knee (27°–35° Static)' },
  knee_back:     { x: 49.0, y: 49.5, zoom: 2.2, tag: 'Back of Knee (Hamstring)',     angle: 'Target: 30°–40° Dynamic Knee (Avoid <25°)' },
  knee_outside:  { x: 52.0, y: 48.0, zoom: 2.2, tag: 'Outside of Knee (IT Band)',    angle: 'Target: 30°–40° Dynamic Knee · 4.5°–6° Float' },
  knee_inside:   { x: 51.0, y: 50.5, zoom: 2.2, tag: 'Inside of Knee (Medial)',      angle: 'Target: Neutral Cleat Alignment & Arch Support' },
  low_back:      { x: 42.5, y: 27.5, zoom: 2.0, tag: 'Lower Back (Lumbar)',          angle: 'Target: 45°–55° Torso · <3.2% Hip Bounce' },
  neck_shoulder: { x: 54.0, y: 18.0, zoom: 2.1, tag: 'Neck & Upper Shoulders',       angle: 'Target: 80°–90° Shoulder · 15°–25° Elbow' },
  hands_wrists:  { x: 65.5, y: 45.5, zoom: 2.3, tag: 'Hands & Wrists',               angle: 'Target: Level Saddle (0° to −1°) · 15°–25° Elbow' },
  saddle_area:   { x: 39.5, y: 39.0, zoom: 2.1, tag: 'Saddle / Sit-Bone Area',       angle: 'Target: 0° to −2° Saddle Tilt · No Hip Rocking' },
  foot_achilles: { x: 47.5, y: 66.0, zoom: 2.2, tag: 'Foot & Achilles Tendon',       angle: 'Target: <25° Ankle Range · Rearward Cleats' }
};

export function renderPainZoneSvg(painId) {
  const pt = PAIN_HOTSPOTS[painId] || PAIN_HOTSPOTS.knee_front;
  return `
    <div style="position:relative;border-radius:12px;overflow:hidden;border:1px solid var(--color-border);background:#0f1412;aspect-ratio:16/9;">
      <div style="position:absolute;inset:0;transform-origin:${pt.x}% ${pt.y}%;transform:scale(${pt.zoom});">
        <img src="./images/cyclist-anatomy-base.jpg" alt="Close-up pain zone: ${pt.tag}" style="width:100%;height:100%;object-fit:cover;display:block;" />
        <div style="position:absolute;left:${pt.x}%;top:${pt.y}%;transform:translate(-50%,-50%);width:34px;height:34px;border-radius:999px;background:radial-gradient(circle, rgba(239,68,68,0.72) 0%, rgba(239,68,68,0.22) 55%, rgba(239,68,68,0) 78%);border:1.5px solid #ef4444;box-shadow:0 0 12px rgba(239,68,68,0.85);pointer-events:none;"></div>
        <div style="position:absolute;left:${pt.x}%;top:${pt.y}%;transform:translate(-50%,-50%);width:7px;height:7px;border-radius:999px;background:#ef4444;border:1.5px solid #ffffff;pointer-events:none;"></div>
      </div>
      <div style="position:absolute;left:10px;top:10px;padding:4px 10px;border-radius:8px;background:rgba(15,20,18,0.86);color:#fca5a5;font-size:0.75rem;font-weight:700;border:1px solid rgba(239,68,68,0.5);">
        ● ${pt.tag}
      </div>
      <div style="position:absolute;left:10px;right:10px;bottom:10px;padding:5px 10px;border-radius:8px;background:rgba(15,20,18,0.86);color:#86efac;font-size:0.74rem;font-weight:600;border:1px solid rgba(47,179,115,0.45);text-align:center;">
        ${pt.angle}
      </div>
    </div>
  `;
}

// Percentage coordinates calibrated to images/cyclist-tape-guide.jpg (16:9)
const PIN_HOTSPOTS = {
  wrist:    { x: 65.5, y: 44.5, zoom: 2.3, label: 'Outer Wrist (Ulnar Styloid)',          tip: 'Place pin on the small bony bump on the outside of your wrist while holding the hoods or grips.' },
  elbow:    { x: 58.8, y: 33.5, zoom: 2.3, label: 'Outer Elbow (Lateral Epicondyle)',     tip: 'Place pin on the center pivot of your outer elbow joint—not on the forearm muscle.' },
  shoulder: { x: 55.6, y: 16.5, zoom: 2.2, label: 'Shoulder Tip (Acromion)',              tip: 'Feel the bony ridge at the top-outer edge of your shoulder and place the pin right on its center.' },
  hip:      { x: 40.6, y: 37.5, zoom: 2.2, label: 'Hip Joint (Greater Trochanter)',       tip: 'Lift your leg slightly to feel the hard bony knob rotating on your outer upper thigh. Most important pin for saddle height!' },
  knee:     { x: 48.8, y: 60.5, zoom: 2.3, label: 'Outer Knee (Lateral Femoral Condyle)', tip: 'Place pin slightly behind the kneecap in the center of the outer knee joint hinge.' },
  ankle:    { x: 42.4, y: 81.0, zoom: 2.3, label: 'Outer Ankle (Lateral Malleolus)',      tip: 'Place pin directly on the prominent round bone on the outside of your ankle.' }
};

export function renderPinGuideSvg(pinKey) {
  const pt = PIN_HOTSPOTS[pinKey] || PIN_HOTSPOTS.knee;
  return {
    title: pt.label,
    tip: pt.tip,
    svg: `
      <div style="position:relative;border-radius:12px;overflow:hidden;border:1px solid var(--color-border);background:#0f1412;aspect-ratio:16/9;">
        <div style="position:absolute;inset:0;transform-origin:${pt.x}% ${pt.y}%;transform:scale(${pt.zoom});">
          <img src="./images/cyclist-tape-guide.jpg" alt="Close-up: ${pt.label}" style="width:100%;height:100%;object-fit:cover;display:block;" />
          <div style="position:absolute;left:${pt.x}%;top:${pt.y}%;transform:translate(-50%,-50%);width:30px;height:30px;border-radius:999px;background:rgba(47,179,115,0.20);border:1.8px solid #2fb373;box-shadow:0 0 10px rgba(47,179,115,0.85);pointer-events:none;"></div>
        </div>
        <div style="position:absolute;left:10px;top:10px;padding:4px 10px;border-radius:8px;background:rgba(15,20,18,0.86);color:#86efac;font-size:0.75rem;font-weight:700;border:1px solid rgba(47,179,115,0.55);">
          Close-Up: ${pt.label}
        </div>
      </div>
    `
  };
}
