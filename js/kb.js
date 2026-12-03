/**
 * VeloFit v2.0 — Evidence-Based Bike-Fitting Knowledge Base
 *
 * Pure ES module with zero DOM dependencies.
 * All linear measurements are formatted dynamically via ./units.js so Imperial
 * mode has zero raw mm/cm leaks.
 */

import {
  formatMm,
  formatMmRange,
  formatDistanceRangeM,
  formatHeightRangeCm
} from './units.js';

export const LANDMARK_ORDER = ['wrist', 'elbow', 'shoulder', 'hip', 'knee', 'ankle'];

export const LANDMARK_META = {
  wrist: {
    key: 'wrist',
    label: 'Wrist',
    shortLabel: 'Wrist',
    bonyTarget: 'Ulnar styloid process',
    cue: 'Bony bump on the outer wrist at the brake hood or handlebar grip.'
  },
  elbow: {
    key: 'elbow',
    label: 'Elbow',
    shortLabel: 'Elbow',
    bonyTarget: 'Lateral humeral epicondyle',
    cue: 'Outer bony point at the center of the elbow crease.'
  },
  shoulder: {
    key: 'shoulder',
    label: 'Shoulder',
    shortLabel: 'Shldr',
    bonyTarget: 'Acromion process',
    cue: 'Bony tip at the top-outer edge of the shoulder joint.'
  },
  hip: {
    key: 'hip',
    label: 'Hip',
    shortLabel: 'Hip',
    bonyTarget: 'Greater trochanter',
    cue: 'Bony prominence on the outer upper thigh (easiest to feel by lifting your leg slightly).'
  },
  knee: {
    key: 'knee',
    label: 'Knee',
    shortLabel: 'Knee',
    bonyTarget: 'Lateral femoral condyle',
    cue: 'Center of the outer knee joint, slightly behind the kneecap.'
  },
  ankle: {
    key: 'ankle',
    label: 'Ankle',
    shortLabel: 'Ankle',
    bonyTarget: 'Lateral malleolus',
    cue: 'Prominent outer ankle bone just above the shoe cuff.'
  }
};

export const LANDMARK_CUES = LANDMARK_META;

/**
 * Authoritative static side-view photo target ranges (bike-fit-knowledge-base.md:46-50).
 * Static photos read ~5° straighter at the knee than dynamic pedaling under load.
 */
export const BIKE_PROFILES = {
  road_endurance: {
    id: 'road_endurance',
    name: 'Road — Endurance',
    category: 'road',
    icon: '🚴',
    summary: 'All-day comfort & gran fondo',
    targets: {
      kneeFlex: { min: 27, max: 35, ideal: 31, label: 'Knee Flexion (BDC)', scaleMin: 0, scaleMax: 80 },
      torso:    { min: 45, max: 55, ideal: 50, label: 'Torso / Back Angle', scaleMin: 0, scaleMax: 90 },
      shoulder: { min: 80, max: 90, ideal: 85, label: 'Shoulder Angle',     scaleMin: 40, scaleMax: 130 },
      elbow:    { min: 15, max: 25, ideal: 20, label: 'Elbow Bend',         scaleMin: 0, scaleMax: 60 },
      hip:      { min: 95, max: 110, ideal: 103, label: 'Hip Openness (BDC)', scaleMin: 60, scaleMax: 140 }
    }
  },
  road_race: {
    id: 'road_race',
    name: 'Road — Race / Aero',
    category: 'road',
    icon: '⚡',
    summary: 'Lower front end & aerodynamic speed',
    targets: {
      kneeFlex: { min: 25, max: 32, ideal: 28, label: 'Knee Flexion (BDC)', scaleMin: 0, scaleMax: 80 },
      torso:    { min: 35, max: 45, ideal: 40, label: 'Torso / Back Angle', scaleMin: 0, scaleMax: 90 },
      shoulder: { min: 85, max: 98, ideal: 91, label: 'Shoulder Angle',     scaleMin: 40, scaleMax: 130 },
      elbow:    { min: 15, max: 30, ideal: 22, label: 'Elbow Bend',         scaleMin: 0, scaleMax: 60 },
      hip:      { min: 90, max: 105, ideal: 98, label: 'Hip Openness (BDC)', scaleMin: 60, scaleMax: 140 }
    }
  },
  mtb_xc: {
    id: 'mtb_xc',
    name: 'MTB — Cross-Country (XC)',
    category: 'mtb',
    icon: '⛰️',
    summary: 'Climbing efficiency & race pace',
    targets: {
      kneeFlex: { min: 27, max: 35, ideal: 31, label: 'Knee Flexion (BDC)', scaleMin: 0, scaleMax: 80 },
      torso:    { min: 45, max: 55, ideal: 50, label: 'Torso / Back Angle', scaleMin: 0, scaleMax: 90 },
      shoulder: { min: 75, max: 88, ideal: 82, label: 'Shoulder Angle',     scaleMin: 40, scaleMax: 130 },
      elbow:    { min: 15, max: 30, ideal: 22, label: 'Elbow Bend',         scaleMin: 0, scaleMax: 60 },
      hip:      { min: 95, max: 112, ideal: 104, label: 'Hip Openness (BDC)', scaleMin: 60, scaleMax: 140 }
    }
  },
  mtb_trail: {
    id: 'mtb_trail',
    name: 'MTB — Trail / Enduro',
    category: 'mtb',
    icon: '🌲',
    summary: 'Upright climbing & trail control',
    targets: {
      kneeFlex: { min: 28, max: 36, ideal: 32, label: 'Knee Flexion (BDC)', scaleMin: 0, scaleMax: 80 },
      torso:    { min: 50, max: 62, ideal: 56, label: 'Torso / Back Angle', scaleMin: 0, scaleMax: 90 },
      shoulder: { min: 70, max: 85, ideal: 78, label: 'Shoulder Angle',     scaleMin: 40, scaleMax: 130 },
      elbow:    { min: 20, max: 35, ideal: 27, label: 'Elbow Bend',         scaleMin: 0, scaleMax: 60 },
      hip:      { min: 100, max: 118, ideal: 109, label: 'Hip Openness (BDC)', scaleMin: 60, scaleMax: 140 }
    }
  },
  indoor_trainer: {
    id: 'indoor_trainer',
    name: 'Indoor Trainer / Spin',
    category: 'indoor',
    icon: '🚴',
    summary: 'Smart bike, indoor trainer & spin',
    targets: {
      kneeFlex: { min: 27, max: 35, ideal: 31, label: 'Knee Flexion (BDC)', scaleMin: 0, scaleMax: 80 },
      torso:    { min: 48, max: 60, ideal: 54, label: 'Torso / Back Angle', scaleMin: 0, scaleMax: 90 },
      shoulder: { min: 75, max: 88, ideal: 82, label: 'Shoulder Angle',     scaleMin: 40, scaleMax: 130 },
      elbow:    { min: 15, max: 28, ideal: 21, label: 'Elbow Bend',         scaleMin: 0, scaleMax: 60 },
      hip:      { min: 98, max: 115, ideal: 106, label: 'Hip Openness (BDC)', scaleMin: 60, scaleMax: 140 }
    }
  }
};

/**
 * Dynamic pedaling clinical targets (Retül / Phil Burt / BikeDynamics standards).
 * Dynamic knee flexion reads ~5° more flexed under load than static photos.
 */
export const DYNAMIC_TARGETS = {
  kneeFlexBdc: { min: 30, max: 40, ideal: 35, label: 'Dynamic Knee Flex (BDC)' },
  kneeFlexTdc: { min: 105, max: 118, ideal: 111, label: 'Max Knee Flex (TDC)' },
  hipClosedTdc: { min: 45, max: 65, ideal: 52, label: 'Min Hip Angle (TDC)' },
  ankleRange: { min: 5, max: 25, ideal: 15, label: 'Ankle Angle Range' },
  hipBouncePct: { min: 0, max: 2.2, ideal: 1.0, label: 'Hip Vertical Bounce' }
};

/**
 * Complete 9-zone Pain & Ache Database (including Medial Knee / knee_inside).
 * All linear measurements are formatted dynamically via units.js.
 */
export const PAIN_DATABASE = [
  {
    id: 'knee_front',
    title: 'Anterior Knee Pain (Front)',
    zone: 'Front Knee',
    icon: '🦵',
    severity: 'Most Common',
    symptoms: 'Aching around or behind the kneecap (patellofemoral pain), especially during climbs or pushing heavy gears.',
    causes: [
      'Saddle too low (static knee flexion > 35°), causing high patellar compression.',
      'Saddle too far forward, increasing shear force on the front of the knee.',
      'Crank arms too long for inseam or grinding low-cadence gears.'
    ],
    adjustments: (units = 'metric') => [
      `Raise saddle ${formatMmRange(5, 10, units)} in ${formatMmRange(3, 5, units)} steps until static knee flexion is 27°–35°.`,
      `Slide saddle rearward ${formatMmRange(4, 8, units)} if too far forward (re-check saddle height afterward).`,
      'Check crank length for your inseam (shorter cranks open the top of the stroke) and avoid mashing heavy gears.'
    ],
    roadVsMtb: (units = 'metric') =>
      `On MTB with a dropper post, verify full-extension climbing height—many riders unknowingly clamp their dropper ${formatMmRange(10, 15, units)} too low.`
  },
  {
    id: 'knee_back',
    title: 'Posterior Knee Pain (Back)',
    zone: 'Back Knee',
    icon: '🦵',
    severity: 'Over-Extension',
    symptoms: 'Tightness, pulling, or sharp ache behind the knee or upper calf/hamstring tendon.',
    causes: [
      'Saddle too high (static knee flexion < 25°), overstretching hamstrings and gastrocnemius.',
      'Saddle too far back, causing you to reach for the bottom of the pedal stroke.',
      'Cleats positioned too far forward (excessive toe-pointing at the bottom of the stroke).'
    ],
    adjustments: (units = 'metric') => [
      `Lower saddle ${formatMmRange(5, 10, units)} in ${formatMmRange(3, 5, units)} steps toward 27°–35° static knee flexion with a neutral ankle.`,
      `Slide saddle forward ${formatMmRange(3, 6, units)} only if you feel stretched reaching the pedals.`
    ],
    roadVsMtb: (units = 'metric') =>
      `Check from behind: if your hips rock side-to-side at the bottom of the stroke, lower the saddle in ${formatMmRange(3, 5, units)} steps until your pelvis stays level.`
  },
  {
    id: 'knee_outside',
    title: 'Lateral Knee Pain (Outside / ITB)',
    zone: 'Outside Knee',
    icon: '🦵',
    severity: 'IT Band',
    symptoms: 'Sharp or burning pain on the outer side of the knee (iliotibial band) that worsens after 20–40 minutes.',
    causes: [
      'Saddle slightly too high, repeatedly tensioning the iliotibial (IT) band.',
      'Cleats rotated toes-in (heels out) or insufficient pedal float.',
      'Stance width (Q-factor) too narrow relative to hip width.'
    ],
    adjustments: (units = 'metric') => [
      `Lower saddle ${formatMmRange(3, 6, units)} to reduce terminal knee extension tension on the IT band.`,
      'Adjust cleat rotation for neutral foot tracking with 4.5°–6° float.',
      `Consider pedal spacers (${formatMmRange(2, 4, units)}) if knees track outward during the downstroke.`
    ],
    roadVsMtb: (units = 'metric') =>
      `Road bikes have narrower Q-factors than MTBs; riders switching from MTB to Road often benefit from ${formatMm(2, units, { signed: true })} pedal spacers.`
  },
  {
    id: 'knee_inside',
    title: 'Medial Knee Pain (Inside)',
    zone: 'Inside Knee',
    icon: '🦵',
    severity: 'Cleat / Arch',
    symptoms: 'Aching or tenderness along the inner side of the knee, especially during seated climbs or higher cadence efforts.',
    causes: [
      'Cleats rotated excessively heels-in / toes-out, twisting the lower leg on every stroke.',
      'Collapsed foot arch (over-pronation) letting the knee cave inward toward the top tube.',
      'Saddle slightly too low (static knee flexion > 35°), increasing medial knee load.'
    ],
    adjustments: (units = 'metric') => [
      'Straighten cleat rotation to a neutral foot angle with 4.5°–6° float (avoid forcing heels inward).',
      'Add arch-support cycling insoles (or forefoot varus wedges) to prevent inward knee collapse.',
      `Raise saddle ${formatMmRange(3, 5, units)} if static knee flexion is above 35° and verify knees track straight over the pedals.`
    ],
    roadVsMtb: (units = 'metric') =>
      `Flat-pedal MTB riders: check if your heels turn inward under load; supportive trail shoes and ${formatMm(2, units, { signed: true })} stance tweaks help knees track neutrally over the pedal spindle.`
  },
  {
    id: 'low_back',
    title: 'Lower Back Pain (Lumbar)',
    zone: 'Lower Back',
    icon: '🦴',
    severity: 'Posture & Reach',
    symptoms: 'Dull lumbar ache or stiffness building during climbs or after 60+ minutes in the saddle.',
    causes: [
      'Over-reaching (shoulder angle > 95°) or handlebars too low (torso angle < 38° for your mobility).',
      'Saddle too high, causing side-to-side pelvic rocking on every pedal stroke.',
      'Saddle nose tilted upward, rolling the pelvis backward and rounding the lumbar spine.'
    ],
    adjustments: (units = 'metric') => [
      `Raise handlebars ${formatMmRange(10, 20, units)} via headset spacers, flipped stem, or higher-rise bar to open torso angle by 3°–6°.`,
      `Shorten stem by ${formatMmRange(10, 20, units)} to bring shoulder angle back into target range.`,
      'Verify saddle height to eliminate pelvic rocking and set saddle tilt level (0° to −1°).'
    ],
    roadVsMtb: (units = 'metric') =>
      `On MTB, steep seated climbs amplify lumbar strain if the saddle nose points up—try a −1° to −2° nose-down tilt and ${formatMmRange(10, 20, units)} more bar rise.`
  },
  {
    id: 'neck_shoulder',
    title: 'Neck & Upper Shoulder Pain',
    zone: 'Neck & Shoulders',
    icon: '🧣',
    severity: 'Cockpit Load',
    symptoms: 'Tightness across upper traps, burning between shoulder blades, or base-of-skull neck ache.',
    causes: [
      'Excessive handlebar drop or reach forcing cervical hyperextension to look ahead.',
      'Locked-out elbows (< 12° bend) transmitting road/trail vibration straight into shoulders.',
      'Handlebars too wide (MTB) or stretched cockpit (shoulder angle > 92°).'
    ],
    adjustments: (units = 'metric') => [
      `Raise handlebars ${formatMmRange(10, 20, units)} (spacers or riser bar) to reduce upward neck extension.`,
      `Shorten stem by ${formatMmRange(10, 20, units)} and relax elbows to 15°–25°.`
    ],
    roadVsMtb: (units = 'metric') =>
      `MTB riders: check if your helmet visor blocks upward sightlines and keep trail bar width around ${formatMmRange(740, 780, units)}. Road riders: match bar width to acromion shoulder width and check eyewear rim height.`
  },
  {
    id: 'hands_wrists',
    title: 'Hand Numbness & Wrist Pain',
    zone: 'Hands & Wrists',
    icon: '✋',
    severity: 'Nerve Pressure',
    symptoms: 'Tingling or numbness in pinky/ring fingers (ulnar nerve) or thumb/index fingers (median nerve), plus sore palms.',
    causes: [
      'Saddle tilted nose-down (> 2°), sliding body weight forward onto hands.',
      'Saddle too far forward, shifting center of mass over the front wheel.',
      'Excessive handlebar drop/reach or bent wrist alignment on levers/grips.'
    ],
    adjustments: (units = 'metric') => [
      `Level saddle tilt (0° to −1°) and move saddle back ${formatMmRange(5, 10, units)} to shift weight onto sit bones.`,
      `Raise handlebars or shorten stem by ${formatMmRange(10, 15, units)} to unload hand pressure.`
    ],
    roadVsMtb: () =>
      'MTB: increase bar backsweep (9°–12°) and angle brake levers 30°–45° downward so wrists stay straight. Road: level brake hoods so wrists do not bend upward.'
  },
  {
    id: 'saddle_area',
    title: 'Saddle Soreness & Perineal Numbness',
    zone: 'Saddle Area',
    icon: '💺',
    severity: 'Contact Point',
    symptoms: 'Soft-tissue numbness, perineal pressure, or one-sided chafing and saddle sores.',
    causes: [
      'Saddle too high, causing pelvis to rock and chafe on every pedal stroke.',
      'Saddle nose tilted upward, compressing perineal nerves and blood flow.',
      'Wrong saddle width or lack of central relief cutout for your sit-bone spacing.'
    ],
    adjustments: (units = 'metric') => [
      `Lower saddle ${formatMmRange(3, 5, units)} to stabilize hips and eliminate rocking friction.`,
      'Tilt saddle nose down −1° to −2° maximum (never steeper, or hand pressure will spike).'
    ],
    roadVsMtb: (units = 'metric') =>
      `Measure sit-bone width (sit on corrugated cardboard): your saddle should be ${formatMmRange(20, 25, units)} wider than your sit-bone spacing.`
  },
  {
    id: 'foot_achilles',
    title: 'Hot Foot & Achilles Pain',
    zone: 'Foot & Achilles',
    icon: '🦶',
    severity: 'Foot / Cleat',
    symptoms: 'Burning sensation under the ball of the foot ("hot foot") or Achilles tendon soreness.',
    causes: [
      'Cleats positioned too far forward, over-leveraging the calf/Achilles and concentrating forefoot pressure.',
      'Saddle too high, forcing excessive toe-down pedaling.',
      'Shoe toe-box too narrow or lower straps/BOA dials over-tightened.'
    ],
    adjustments: (units = 'metric') => [
      `Move cleats rearward ${formatMmRange(3, 6, units)} toward midfoot to ease calf and Achilles strain.`,
      `Lower saddle ${formatMmRange(2, 3, units)} after moving cleats back (or if your ankle drops).`,
      'Loosen lower shoe straps/BOA dials and consider metatarsal-button insoles.'
    ],
    roadVsMtb: (units = 'metric') =>
      `Flat-pedal MTB riders: position the pedal spindle ${formatMmRange(5, 10, units)} behind the ball of the foot (midfoot bias) for stability and less calf fatigue.`
  }
];

export const PAIN_BY_ID = Object.fromEntries(PAIN_DATABASE.map((entry) => [entry.id, entry]));

export const STATIC_VS_DYNAMIC_NOTE =
  'Static vs. Dynamic Offset: Peer-reviewed kinematics studies show static side-view photos read ~5° straighter at the knee than dynamic pedaling under load. A static knee flexion of 25°–35° corresponds to the optimal 30°–40° dynamic range (Holmes / Retül standard).';

/**
 * Return the 3-rule side-view photo capture protocol formatted in the active unit system.
 *
 * @param {'metric'|'imperial'} [units='metric']
 */
export function getPhotoProtocol(units = 'metric') {
  const distance = formatDistanceRangeM(2.5, 3.5, units);
  const height = formatHeightRangeCm(90, 105, units);
  return {
    distance,
    height,
    rules: [
      {
        id: 'level_square',
        step: 1,
        title: 'Level & Square',
        detail: `Hold phone at hip height (${height}), ${distance} away, strictly 90° side-on (avoid 0.5× ultra-wide lens).`
      },
      {
        id: 'crank_bdc',
        step: 2,
        title: "Crank at 6 O'clock",
        detail: "Pedal backward 3–4× to settle naturally on the saddle, then stop with the camera-side crank at 6 o'clock (BDC)."
      },
      {
        id: 'natural_posture',
        step: 3,
        title: 'Natural Posture',
        detail: 'Use an indoor trainer or lean lightly on a vertical wall. Hands on hoods (Road) or grips (MTB), neutral ankle (~10°–15° toe-down or flat).'
      }
    ]
  };
}

export const PHOTO_PROTOCOL = getPhotoProtocol;
