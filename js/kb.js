/**
 * VeloFit v5.0 — Evidence-Based Bike-Fitting Knowledge Base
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
    bonyTarget: 'Greater Trochanter (side hip joint)',
    cue: 'Stand up, press fingertips into your outer upper thigh ~10 cm below your waistband, and swing your leg forward/back. Tape the bony knob you feel rotating—NOT the top rim of your pelvis (iliac crest).'
  },
  knee: {
    key: 'knee',
    label: 'Knee',
    shortLabel: 'Knee',
    bonyTarget: 'Lateral femoral condyle',
    cue: 'Center of the outer knee joint hinge, slightly behind the kneecap.'
  },
  ankle: {
    key: 'ankle',
    label: 'Ankle',
    shortLabel: 'Ankle',
    bonyTarget: 'Lateral malleolus',
    cue: 'Prominent outer ankle bone just above the shoe cuff.'
  },
  foot: {
    key: 'foot',
    label: '5th Metatarsal',
    shortLabel: 'Foot',
    bonyTarget: '5th Metatarsal Head (ball of foot)',
    cue: '4th tape dot on the outer edge of the shoe over the ball of your foot / pedal spindle so foot pitch and true ankle angle are measured accurately.'
  }
};

export const LANDMARK_CUES = LANDMARK_META;

/**
 * Authoritative Discipline Target Tables (Static 6 o'Clock Holmes vs. Dynamic Peak Extension/Flexion).
 * Knee angle is expressed consistently as flexion from a straight leg (0° = fully locked).
 * Every threshold carries a ±2° amber deadband to reflect 2D camera accuracy.
 */
export const BIKE_PROFILES = {
  road_endurance: {
    id: 'road_endurance',
    name: 'Road — Endurance',
    category: 'road',
    icon: '🚴',
    summary: 'All-day comfort & gran fondo',
    defaultWheelbaseMm: 1005,
    defaultSeatTubeDeg: 73,
    saddleBarDropRangeMm: [-70, -15],
    targets: {
      kneeFlex: { min: 25, max: 35, ideal: 30, label: 'Knee Flexion (Static BDC)', scaleMin: 0, scaleMax: 80 },
      torso:    { min: 40, max: 50, ideal: 45, label: 'Torso / Back Angle',        scaleMin: 0, scaleMax: 90 },
      shoulder: { min: 75, max: 90, ideal: 83, label: 'Shoulder-to-Torso Angle',   scaleMin: 40, scaleMax: 130 },
      elbow:    { min: 15, max: 25, ideal: 20, label: 'Elbow Bend',                scaleMin: 0, scaleMax: 60 },
      hip:      { min: 95, max: 112, ideal: 104, label: 'Hip Openness (BDC)',      scaleMin: 60, scaleMax: 140 }
    },
    dynamicTargets: {
      kneeFlex:     { min: 32, max: 40, ideal: 36, label: 'Dynamic Max Extension (Knee Flex)', scaleMin: 0, scaleMax: 80 },
      kneeFlexTdc:  { min: 105, max: 115, ideal: 110, label: 'Dynamic TDC Knee Flex (Max Bend)' },
      hipClosedTdc: { min: 48, max: 68, ideal: 55, label: 'Min Closed Hip Angle (TDC)' },
      torso:        { min: 40, max: 50, ideal: 45, label: 'Torso Angle (All-Frame Avg)',       scaleMin: 0, scaleMax: 90 },
      shoulder:     { min: 75, max: 90, ideal: 83, label: 'Shoulder-to-Torso (All-Frame Avg)', scaleMin: 40, scaleMax: 130 },
      elbow:        { min: 15, max: 25, ideal: 20, label: 'Elbow Bend (All-Frame Avg)',        scaleMin: 0, scaleMax: 60 },
      hip:          { min: 95, max: 112, ideal: 104, label: 'Hip Openness (Peak Ext)',         scaleMin: 60, scaleMax: 140 }
    }
  },
  road_race: {
    id: 'road_race',
    name: 'Road — Race / Aero',
    category: 'road',
    icon: '⚡',
    summary: 'Lower front end & aerodynamic speed',
    defaultWheelbaseMm: 990,
    defaultSeatTubeDeg: 73.5,
    saddleBarDropRangeMm: [-110, -55],
    targets: {
      kneeFlex: { min: 25, max: 33, ideal: 29, label: 'Knee Flexion (Static BDC)', scaleMin: 0, scaleMax: 80 },
      torso:    { min: 30, max: 42, ideal: 36, label: 'Torso / Back Angle',        scaleMin: 0, scaleMax: 90 },
      shoulder: { min: 80, max: 95, ideal: 88, label: 'Shoulder-to-Torso Angle',   scaleMin: 40, scaleMax: 130 },
      elbow:    { min: 15, max: 30, ideal: 22, label: 'Elbow Bend',                scaleMin: 0, scaleMax: 60 },
      hip:      { min: 90, max: 106, ideal: 98, label: 'Hip Openness (BDC)',       scaleMin: 60, scaleMax: 140 }
    },
    dynamicTargets: {
      kneeFlex:     { min: 30, max: 38, ideal: 34, label: 'Dynamic Max Extension (Knee Flex)', scaleMin: 0, scaleMax: 80 },
      kneeFlexTdc:  { min: 105, max: 115, ideal: 110, label: 'Dynamic TDC Knee Flex (Max Bend)' },
      hipClosedTdc: { min: 44, max: 64, ideal: 50, label: 'Min Closed Hip Angle (TDC)' },
      torso:        { min: 30, max: 42, ideal: 36, label: 'Torso Angle (All-Frame Avg)',       scaleMin: 0, scaleMax: 90 },
      shoulder:     { min: 80, max: 95, ideal: 88, label: 'Shoulder-to-Torso (All-Frame Avg)', scaleMin: 40, scaleMax: 130 },
      elbow:        { min: 15, max: 30, ideal: 22, label: 'Elbow Bend (All-Frame Avg)',        scaleMin: 0, scaleMax: 60 },
      hip:          { min: 90, max: 106, ideal: 98, label: 'Hip Openness (Peak Ext)',          scaleMin: 60, scaleMax: 140 }
    }
  },
  mtb_xc: {
    id: 'mtb_xc',
    name: 'MTB — Cross-Country (XC)',
    category: 'mtb',
    icon: '⛰️',
    summary: 'Climbing efficiency & race pace',
    defaultWheelbaseMm: 1160,
    defaultSeatTubeDeg: 75.5,
    saddleBarDropRangeMm: [-60, -15],
    targets: {
      kneeFlex: { min: 27, max: 35, ideal: 31, label: 'Knee Flexion (Static BDC)', scaleMin: 0, scaleMax: 80 },
      torso:    { min: 42, max: 55, ideal: 49, label: 'Torso / Back Angle',        scaleMin: 0, scaleMax: 90 },
      shoulder: { min: 70, max: 88, ideal: 79, label: 'Shoulder-to-Torso Angle',   scaleMin: 40, scaleMax: 130 },
      elbow:    { min: 15, max: 30, ideal: 22, label: 'Elbow Bend',                scaleMin: 0, scaleMax: 60 },
      hip:      { min: 96, max: 114, ideal: 105, label: 'Hip Openness (BDC)',      scaleMin: 60, scaleMax: 140 }
    },
    dynamicTargets: {
      kneeFlex:     { min: 32, max: 40, ideal: 36, label: 'Dynamic Max Extension (Knee Flex)', scaleMin: 0, scaleMax: 80 },
      kneeFlexTdc:  { min: 105, max: 115, ideal: 110, label: 'Dynamic TDC Knee Flex (Max Bend)' },
      hipClosedTdc: { min: 50, max: 68, ideal: 56, label: 'Min Closed Hip Angle (TDC)' },
      torso:        { min: 42, max: 55, ideal: 49, label: 'Torso Angle (All-Frame Avg)',       scaleMin: 0, scaleMax: 90 },
      shoulder:     { min: 70, max: 88, ideal: 79, label: 'Shoulder-to-Torso (All-Frame Avg)', scaleMin: 40, scaleMax: 130 },
      elbow:        { min: 15, max: 30, ideal: 22, label: 'Elbow Bend (All-Frame Avg)',        scaleMin: 0, scaleMax: 60 },
      hip:          { min: 96, max: 114, ideal: 105, label: 'Hip Openness (Peak Ext)',         scaleMin: 60, scaleMax: 140 }
    }
  },
  mtb_trail: {
    id: 'mtb_trail',
    name: 'MTB — Trail / Enduro',
    category: 'mtb',
    icon: '🌲',
    summary: 'Upright climbing & trail control',
    defaultWheelbaseMm: 1235,
    defaultSeatTubeDeg: 77,
    saddleBarDropRangeMm: [-15, 30],
    targets: {
      kneeFlex: { min: 28, max: 38, ideal: 33, label: 'Knee Flexion (Static BDC)', scaleMin: 0, scaleMax: 80 },
      torso:    { min: 48, max: 62, ideal: 55, label: 'Torso / Back Angle',        scaleMin: 0, scaleMax: 90 },
      shoulder: { min: 68, max: 85, ideal: 77, label: 'Shoulder-to-Torso Angle',   scaleMin: 40, scaleMax: 130 },
      elbow:    { min: 20, max: 35, ideal: 27, label: 'Elbow Bend',                scaleMin: 0, scaleMax: 60 },
      hip:      { min: 100, max: 118, ideal: 109, label: 'Hip Openness (BDC)',     scaleMin: 60, scaleMax: 140 }
    },
    dynamicTargets: {
      kneeFlex:     { min: 34, max: 43, ideal: 38, label: 'Dynamic Max Extension (Knee Flex)', scaleMin: 0, scaleMax: 80 },
      kneeFlexTdc:  { min: 103, max: 115, ideal: 109, label: 'Dynamic TDC Knee Flex (Max Bend)' },
      hipClosedTdc: { min: 52, max: 72, ideal: 58, label: 'Min Closed Hip Angle (TDC)' },
      torso:        { min: 48, max: 62, ideal: 55, label: 'Torso Angle (All-Frame Avg)',       scaleMin: 0, scaleMax: 90 },
      shoulder:     { min: 68, max: 85, ideal: 77, label: 'Shoulder-to-Torso (All-Frame Avg)', scaleMin: 40, scaleMax: 130 },
      elbow:        { min: 20, max: 35, ideal: 27, label: 'Elbow Bend (All-Frame Avg)',        scaleMin: 0, scaleMax: 60 },
      hip:          { min: 100, max: 118, ideal: 109, label: 'Hip Openness (Peak Ext)',        scaleMin: 60, scaleMax: 140 }
    }
  },
  indoor_trainer: {
    id: 'indoor_trainer',
    name: 'Indoor Trainer / Spin',
    category: 'indoor',
    icon: '🚴',
    summary: 'Smart bike, indoor trainer & spin',
    defaultWheelbaseMm: 1005,
    defaultSeatTubeDeg: 73,
    saddleBarDropRangeMm: [-50, 10],
    targets: {
      kneeFlex: { min: 25, max: 35, ideal: 30, label: 'Knee Flexion (Static BDC)', scaleMin: 0, scaleMax: 80 },
      torso:    { min: 40, max: 50, ideal: 45, label: 'Torso / Back Angle',        scaleMin: 0, scaleMax: 90 },
      shoulder: { min: 75, max: 90, ideal: 83, label: 'Shoulder-to-Torso Angle',   scaleMin: 40, scaleMax: 130 },
      elbow:    { min: 15, max: 25, ideal: 20, label: 'Elbow Bend',                scaleMin: 0, scaleMax: 60 },
      hip:      { min: 95, max: 112, ideal: 104, label: 'Hip Openness (BDC)',      scaleMin: 60, scaleMax: 140 }
    },
    dynamicTargets: {
      kneeFlex:     { min: 32, max: 40, ideal: 36, label: 'Dynamic Max Extension (Knee Flex)', scaleMin: 0, scaleMax: 80 },
      kneeFlexTdc:  { min: 105, max: 115, ideal: 110, label: 'Dynamic TDC Knee Flex (Max Bend)' },
      hipClosedTdc: { min: 48, max: 68, ideal: 55, label: 'Min Closed Hip Angle (TDC)' },
      torso:        { min: 40, max: 50, ideal: 45, label: 'Torso Angle (All-Frame Avg)',       scaleMin: 0, scaleMax: 90 },
      shoulder:     { min: 75, max: 90, ideal: 83, label: 'Shoulder-to-Torso (All-Frame Avg)', scaleMin: 40, scaleMax: 130 },
      elbow:        { min: 15, max: 25, ideal: 20, label: 'Elbow Bend (All-Frame Avg)',        scaleMin: 0, scaleMax: 60 },
      hip:          { min: 95, max: 112, ideal: 104, label: 'Hip Openness (Peak Ext)',         scaleMin: 60, scaleMax: 140 }
    }
  }
};

/**
 * Helper: return the active Static or Dynamic target table for any bike profile.
 */
export function getDisciplineTargets(bikeType = 'road_endurance', isDynamic = false) {
  const profile = BIKE_PROFILES[bikeType] || BIKE_PROFILES.road_endurance;
  return isDynamic && profile.dynamicTargets ? profile.dynamicTargets : profile.targets;
}

/**
 * Dynamic pedaling clinical targets (default reference export kept for backwards compatibility).
 */
export const DYNAMIC_TARGETS = {
  kneeFlexBdc: { min: 32, max: 40, ideal: 36, label: 'Dynamic Max Extension (Knee Flex)' },
  kneeFlexTdc: { min: 105, max: 115, ideal: 110, label: 'Dynamic TDC Knee Flex (Max Bend)' },
  hipClosedTdc: { min: 48, max: 68, ideal: 55, label: 'Min Closed Hip Angle (TDC)' },
  ankleRange: { min: 4, max: 20, ideal: 12, label: 'Ankling Range (Delta)' },
  footPitchDownBdc: { min: 0, max: 22, ideal: 10, label: 'Foot Pitch at Peak Ext' },
  hipBounceMm: { min: 0, max: 10, warnMax: 18, ideal: 5, label: 'Bike-Relative Hip Bounce' },
  hipBouncePct: { min: 0, max: 2.2, ideal: 1.0, label: 'Hip Vertical Bounce' }
};

/**
 * Standard wheel rim bead-seat diameters (BSD) for 2-click Rim Diameter scaling (no spec-sheet lookup).
 */
export const WHEEL_RIM_SIZES = {
  '700c_29': { id: '700c_29', label: '700c / 29" (622 mm)', mm: 622 },
  '27_5':    { id: '27_5',    label: '27.5" / 650b (584 mm)', mm: 584 },
  '26':      { id: '26',      label: '26" (559 mm)', mm: 559 }
};

/**
 * MTB Standing Attack Position clinical targets (Dropper down, pedals level 3 & 9 o'clock).
 * Modern long-and-slack MTBs need centered weight bias (-20 to -80 mm on flat ground) for front-tire grip.
 */
export const MTB_ATTACK_TARGETS = {
  hipToBbOffsetMm: { min: -80, max: -20, ideal: -45, label: 'Hip-to-BB Horizontal Offset (Flat Ground)' },
  elbowFlex:       { min: 35, max: 65, lockedBelow: 20, ideal: 50, label: 'Standing Elbow Flexion' },
  kneeFlex:        { min: 25, max: 45, ideal: 35, label: 'Standing Knee Flexion' },
  flatGroundNote:
    'Flat-ground neutral attack pose — on steep descents, hinge lower at the hips rather than hanging behind the rear axle.',
  wideBarNote:
    'Wide bars (760–800 mm) spread your hands laterally, shortening effective reach and making arms look slightly straighter in 2D side view.'
};

export const HANDS_OFF_BALANCE_PROMPT =
  'Hands-off Balance Test: While pedaling at moderate effort on flat ground or a trainer, briefly lift your hands 1 cm off the grips. If you immediately fall forward, your saddle is likely too far forward or tilted nose-down.';

export const REAR_VIEW_CAVEAT =
  '2D rear-view cannot separate true leg-length discrepancy from functional pelvic rotation or foot pronation—adjust saddle height and cleat alignment before considering shims.';

export const REAR_VIEW_MARKERS =
  'Tape markers: Left & Right PSIS (glute belt dimples), back of both knees (popliteal crease), both Achilles/heels, plus TWO vertical dots on the seatpost (top & bottom) to auto-cancel camera roll.';

export const REAR_VIEW_SPIN_QFACTOR_NOTE =
  'Indoor / Spin Bike Q-Factor Note: Spin bikes often have a wider stance width (180–200 mm vs. ~150 mm road / ~170 mm MTB), which naturally shifts lateral knee tracking slightly inward relative to the ankle.';

/**
 * Complete 9-zone Multifactorial Pain & Ache Database (including "Check Before Changing Fit").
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
    checkBeforeFit: [
      'Recent training volume or climbing spike > 20% in the last 2 weeks',
      'Grinding low-cadence gears (< 70 RPM) instead of spinning 80–95 RPM',
      'New shoes, insoles, or worn/misaligned cleats'
    ],
    causes: [
      'Saddle too low (static knee flexion > 35° / dynamic > 40°), driving high patellar compression.',
      'Saddle too far forward, increasing shear force on the front of the knee.',
      'Crank arms too long / tight TDC hip & knee closure (< 48° hip or > 115° knee bend).',
      'Locked cleat float or forced rotational angle twisting the patella.'
    ],
    adjustments: (units = 'metric') => [
      `Raise saddle in ${formatMmRange(3, 5, units)} stages (ride 2–3 sessions between changes) until dynamic peak knee extension is 32°–40° (static 25°–35°).`,
      `Slide saddle rearward ${formatMmRange(4, 8, units)} if hands feel heavy or balance shifts forward—remember every ${formatMm(10, units)} rearward raises effective saddle height ~${formatMm(3, units)}.`,
      'Check cleat rotation/float (4.5°–6° neutral float) and consider shorter cranks if TDC knee bend exceeds 115°.'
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
    checkBeforeFit: [
      'Recent jump in intensity, sprinting, or high-cadence efforts',
      'Toe-down pedaling (> 22° foot pitch) masking a high saddle',
      'Tight hamstrings or calves after off-bike workouts'
    ],
    causes: [
      'Saddle too high (dynamic knee flexion < 32° / static < 25°), overstretching hamstrings and gastrocnemius.',
      'Masked high saddle: pointing toes down (> 22°) to reach the bottom of the stroke.',
      'Saddle too far back or cleats placed too far forward.'
    ],
    adjustments: (units = 'metric') => [
      `Lower saddle in ${formatMmRange(3, 5, units)} stages until dynamic peak extension sits at 32°–40° with neutral foot pitch (0°–20° toe-down).`,
      `Slide saddle forward ${formatMmRange(3, 6, units)} only if you feel stretched reaching the pedals (re-check saddle height afterward).`
    ],
    roadVsMtb: (units = 'metric') =>
      `Check with the 5s Rear-View analyzer: if pelvic rocking exceeds 4°–7°, lower the saddle in ${formatMmRange(3, 5, units)} steps until your pelvis stays level.`
  },
  {
    id: 'knee_outside',
    title: 'Lateral Knee Pain (Outside / ITB)',
    zone: 'Outside Knee',
    icon: '🦵',
    severity: 'IT Band',
    symptoms: 'Sharp or burning pain on the outer side of the knee (iliotibial band) that worsens after 20–40 minutes.',
    checkBeforeFit: [
      'Sudden mileage jump (> 20%) or long back-to-back rides',
      'New pedals with narrower Q-factor (stance width)',
      'Glute medius fatigue allowing lateral knee drift'
    ],
    causes: [
      'Saddle slightly too high, repeatedly tensioning the iliotibial (IT) band near peak extension.',
      'Cleats rotated toes-in (heels out) or insufficient pedal float.',
      'Outward knee flare (varus) or stance width (Q-factor) too narrow for hip width.'
    ],
    adjustments: (units = 'metric') => [
      `Lower saddle ${formatMmRange(3, 5, units)} to reduce terminal knee extension tension on the IT band.`,
      'Adjust cleat rotation for neutral foot tracking with 4.5°–6° float.',
      `Consider pedal spacers (${formatMmRange(2, 4, units)}) if rear-view video shows outward knee flare (varus).`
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
    checkBeforeFit: [
      'New shoes or flat factory insoles with poor arch support',
      'Worn cleats allowing sudden lateral play',
      'Low-cadence climbing mashing heavy gears'
    ],
    causes: [
      'Inward knee collapse (valgus) at TDC driven by arch collapse / over-pronation.',
      'Cleats rotated excessively heels-in / toes-out, twisting the tibia on every stroke.',
      'Saddle slightly too low (dynamic knee flexion > 40°), increasing medial knee load.'
    ],
    adjustments: (units = 'metric') => [
      'Add arch-support cycling insoles (or forefoot varus wedges) to stop inward knee collapse at the top of the stroke.',
      'Straighten cleat rotation to a neutral foot angle with 4.5°–6° float (avoid forcing heels inward).',
      `Raise saddle ${formatMmRange(3, 5, units)} if dynamic knee flexion exceeds 40° and re-check with Rear-View tracking.`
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
    checkBeforeFit: [
      'Recent volume jump > 20% or long steep seated climbs',
      'Grinding heavy gears (< 70 RPM) which multiplies lumbar torque',
      'Worn sagging saddle or saddle nose tilted upward'
    ],
    causes: [
      'Saddle too high, causing excessive vertical hip bounce or > 4°–7° lateral pelvic rocking.',
      'Tight TDC hip closure (< 48° Road / < 50° MTB) forcing the lumbar spine to round at 12 o’clock.',
      'Over-reaching (shoulder angle above target) or bars too low for current hamstring/hip mobility.'
    ],
    adjustments: (units = 'metric') => [
      `Verify saddle height first to eliminate pelvic rocking (lower ${formatMmRange(3, 5, units)} if hip bounce > ${formatMm(10, units)}) and set saddle level (0° to −1°).`,
      `Raise handlebars ${formatMmRange(10, 20, units)} via spacers or higher-rise bar to open torso & TDC hip angle.`,
      `Shorten stem by ${formatMmRange(10, 20, units)} only if shoulder-to-torso angle exceeds discipline target.`
    ],
    roadVsMtb: (units = 'metric') =>
      `On full-suspension MTB, steep seated climbs slacken seat angle by ~1°–2° under sag—try a −1° to −2° nose-down tilt and ${formatMmRange(10, 20, units)} more bar rise.`
  },
  {
    id: 'neck_shoulder',
    title: 'Neck & Upper Shoulder Pain',
    zone: 'Neck & Shoulders',
    icon: '🧣',
    severity: 'Cockpit Load',
    symptoms: 'Tightness across upper traps, burning between shoulder blades, or base-of-skull neck ache.',
    checkBeforeFit: [
      'Helmet visor or eyewear rim blocking upward sightline',
      'Saddle tilted nose-down pushing body weight into shoulders',
      'First long rides of the season before neck endurance adapts'
    ],
    causes: [
      'Excessive handlebar drop or stretched cockpit forcing cervical hyperextension.',
      'Locked-out elbows (< 15° bend) transmitting road/trail vibration straight into shoulders.',
      'Handlebars too wide (MTB) or stretched reach (shoulder angle above target).'
    ],
    adjustments: (units = 'metric') => [
      `Check saddle tilt (0° to −1°) first so you are not bracing weight with your shoulders.`,
      `Raise handlebars ${formatMmRange(10, 20, units)} (spacers or riser bar) and relax elbows to 15°–25°.`,
      `Shorten stem by ${formatMmRange(10, 20, units)} if shoulder angle stays above target.`
    ],
    roadVsMtb: (units = 'metric') =>
      `MTB riders: verify helmet visor height and size trail bar width by rider height (${formatMmRange(740, 800, units)}). Road riders: match bar width to acromion shoulder width.`
  },
  {
    id: 'hands_wrists',
    title: 'Hand Numbness & Wrist Pain',
    zone: 'Hands & Wrists',
    icon: '✋',
    severity: 'Nerve Pressure',
    symptoms: 'Tingling or numbness in pinky/ring fingers (ulnar nerve) or thumb/index fingers (median nerve), plus sore palms.',
    checkBeforeFit: [
      'Check saddle nose-down tilt (> 1.5°) and brake lever/hood angle BEFORE changing stem or bars',
      'Run the Hands-Off Balance Test: if you fall forward off the grips, your center of mass is too far forward',
      'Check glove padding, grip diameter, and tire pressure'
    ],
    causes: [
      'Saddle tilted nose-down (> 1.5°–2°), sliding body weight continuously onto your palms.',
      'Brake levers (MTB) or hoods (Road) angled too high/low, bending wrists under load.',
      'Saddle too far forward (failing the Hands-Off Balance Test) or excessive reach/drop with locked elbows.'
    ],
    adjustments: (units = 'metric') => [
      `STEP 1 (Check First): Level saddle to 0° to −1° and angle brake levers/hoods so forearm-to-hand forms a straight neutral line.`,
      `STEP 2: If you still fall forward during the Hands-Off Test, slide saddle rearward ${formatMmRange(5, 8, units)} (and lower saddle ~${formatMm(2, units)} for the coupled height change).`,
      `STEP 3: Only after balance & levers are dialed, raise bars or shorten stem ${formatMmRange(10, 15, units)} and soften elbows.`
    ],
    roadVsMtb: () =>
      'MTB: use 7°–12° bar backsweep and angle brake levers 30°–45° downward for straight wrists in standing attack position. Road: level brake hoods and avoid death-gripping.'
  },
  {
    id: 'saddle_area',
    title: 'Saddle Soreness & Perineal Numbness',
    zone: 'Saddle Area',
    icon: '💺',
    severity: 'Contact Point',
    symptoms: 'Soft-tissue numbness, perineal pressure, or one-sided chafing and saddle sores.',
    checkBeforeFit: [
      'Worn-out saddle shell/padding or old bib chamois',
      'Saddle width vs. sit-bone spacing (corrugated cardboard test)',
      'Recent ride-length jump > 20% or indoor trainer static sitting without standing breaks'
    ],
    causes: [
      'Saddle too high, causing excessive vertical hip bounce or > 4°–7° lateral pelvic rocking and chafing.',
      'Wrong saddle width (too narrow causes perineal compression; too wide causes inner-thigh chafing).',
      'Saddle nose tilted upward (compresses nerves) or overly nose-down (sliding forward onto narrow nose).'
    ],
    adjustments: (units = 'metric') => [
      `Lower saddle in ${formatMmRange(3, 5, units)} stages if video shows hip bounce (> ${formatMm(10, units)}) or rear-view pelvic rock (> 4°).`,
      `Verify saddle width is ${formatMmRange(20, 25, units)} wider than your sit bones and try a central pressure-relief cutout.`,
      'Set saddle tilt level (0° to −1° Road; −1° to −2° MTB) — never steeper or hand numbness will spike.'
    ],
    roadVsMtb: (units = 'metric') =>
      `On indoor trainers, stand out of the saddle for 15–20 seconds every 10 minutes; a static bike magnifies sit-bone & perineal pressure compared to outdoor riding.`
  },
  {
    id: 'foot_achilles',
    title: 'Hot Foot & Achilles Pain',
    zone: 'Foot & Achilles',
    icon: '🦶',
    severity: 'Foot / Cleat',
    symptoms: 'Burning sensation under the ball of the foot ("hot foot") or Achilles tendon soreness.',
    checkBeforeFit: [
      'New shoes, overly tight lower BOA dials/straps, or narrow toe box',
      'Excessive ankling (> 20° delta) or toe-down > 22° masking a high saddle',
      'Sudden climbing or out-of-saddle sprint volume spike'
    ],
    causes: [
      'Cleats positioned too far forward, over-leveraging the calf/Achilles and concentrating forefoot pressure.',
      'Saddle too high, forcing toe-down pedaling (> 22°) or unstable ankle rocking (> 20° delta).',
      'Shoe toe-box too narrow, unsupported arch, or over-tightened lower forefoot straps.'
    ],
    adjustments: (units = 'metric') => [
      `Move cleats rearward ${formatMmRange(3, 6, units)} toward midfoot to shorten the foot lever and calm ankle rocking (< 20° delta).`,
      `Lower saddle ${formatMmRange(2, 5, units)} if moving cleats rearward or if dynamic foot pitch exceeds 22° toe-down.`,
      'Loosen lower shoe straps/BOA dials and consider arch-support insoles with a metatarsal button.'
    ],
    roadVsMtb: (units = 'metric') =>
      `Flat-pedal MTB riders: position the pedal spindle ${formatMmRange(5, 10, units)} behind the ball of the foot (midfoot bias) for stability and less calf fatigue.`
  }
];

export const PAIN_BY_ID = Object.fromEntries(PAIN_DATABASE.map((entry) => [entry.id, entry]));

export const STATIC_VS_DYNAMIC_NOTE =
  'Static vs. Dynamic Targets: Static 6 o’clock photos (Holmes 25°–35° Road / 28°–38° Trail) read ~5°–7° straighter than dynamic peak leg extension under load (32°–40° Road / 34°–43° Trail). All 2D angles carry a ±2° measurement deadband.';

/**
 * Return the 3-rule side-view capture protocol formatted in the active unit system.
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
        title: 'Level, Square & 1× Lens',
        detail: `Place phone at hip height (${height}), ${distance} away, strictly 90° side-on using the 1× main lens (never 0.5× ultra-wide).`
      },
      {
        id: 'crank_bdc',
        step: 2,
        title: '4 Tape Dots + Steady Cadence',
        detail: 'Place bright tape on Greater Trochanter (hip pivot), outer knee, outer ankle, and 5th metatarsal (ball of foot). Pedal steadily 5s (video) or stop at 6 o’clock (static).'
      },
      {
        id: 'natural_posture',
        step: 3,
        title: 'Bike-Plane Leveling & Sag',
        detail: 'In Step 2, tap Calibrate Bike Plane (Front + Rear Axle) to auto-level sloped floors/trainers. Full-suspension MTBs: leave rear shock OPEN at riding sag.'
      }
    ]
  };
}

export const PHOTO_PROTOCOL = getPhotoProtocol;
