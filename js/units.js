/**
 * VeloFit v2.0 — Canonical Unit Formatting & Conversion Module
 *
 * Pure ES module with zero DOM dependencies.
 * Internal canonical storage uses millimeters (mm), centimeters (cm),
 * meters (m), and degrees (°).
 */

export const MM_PER_INCH = 25.4;
export const CM_PER_INCH = 2.54;
export const FEET_PER_METER = 3.280839895013123;
export const MINUS_SIGN = '\u2212'; // Unicode minus '−'

const EN_DASH = '\u2013'; // '–'
const EM_DASH = '\u2014'; // '—'

/**
 * Coerce input to a finite number, accepting only finite numbers or non-empty
 * trimmed numeric strings (including Unicode minus). Normalizes -0 to +0.
 * Returns NaN for whitespace-only strings, booleans, arrays, objects, symbols,
 * null, undefined, or non-finite values.
 */
function toFiniteNumber(val) {
  if (typeof val === 'number') {
    return Number.isFinite(val) ? (val === 0 ? 0 : val) : NaN;
  }
  if (typeof val === 'string') {
    const trimmed = val.trim().replace(/\u2212/g, '-');
    if (trimmed === '') return NaN;
    const n = Number(trimmed);
    return Number.isFinite(n) ? (n === 0 ? 0 : n) : NaN;
  }
  return NaN;
}

/**
 * Greatest common divisor for non-negative integers.
 */
function gcd(a, b) {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y !== 0) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x || 1;
}

/**
 * Format a finite number symmetrically with Unicode minus and zero normalization.
 */
function fmtSigned(val, decimals) {
  const factor = 10 ** decimals;
  const roundedAbs = Math.round(Math.abs(val) * factor) / factor;
  if (roundedAbs === 0) {
    return decimals === 0 ? '0' : (0).toFixed(decimals);
  }
  const sign = val < 0 ? MINUS_SIGN : '';
  return `${sign}${decimals === 0 ? String(roundedAbs) : roundedAbs.toFixed(decimals)}`;
}

/**
 * Format a number rounded to an arbitrary step (e.g. 0.1 or 0.5),
 * stripping trailing '.0' when the rounded value is an integer.
 */
function fmtStepClean(val, step) {
  const inv = 1 / step;
  const roundedAbs = Math.round(Math.abs(val) * inv) / inv;
  if (roundedAbs === 0) return '0';
  const sign = val < 0 ? MINUS_SIGN : '';
  const str = Number.isInteger(roundedAbs) ? String(roundedAbs) : roundedAbs.toFixed(1).replace(/\.0$/, '');
  return `${sign}${str}`;
}

/**
 * Format a length in inches to the nearest reduced sixteenth (with trailing `"`).
 * Zero-safe: returns '0"' when Math.round(Math.abs(inches) * 16) === 0.
 *
 * @param {number} inches
 * @returns {string}
 */
export function toNearestSixteenth(inches) {
  const n = toFiniteNumber(inches);
  if (!Number.isFinite(n)) return EM_DASH;

  const sixteenths = Math.round(Math.abs(n) * 16);
  if (sixteenths === 0) return '0"';

  const sign = n < 0 ? MINUS_SIGN : '';
  const whole = Math.floor(sixteenths / 16);
  const rem = sixteenths % 16;

  if (rem === 0) {
    return `${sign}${whole}"`;
  }

  const g = gcd(rem, 16);
  const num = rem / g;
  const den = 16 / g;
  return whole > 0 ? `${sign}${whole} ${num}/${den}"` : `${sign}${num}/${den}"`;
}

/**
 * Format a millimeter measurement in Metric or Imperial.
 * - 0 mm -> '0 mm' / '0 in' (never '1/16"')
 * - Imperial 1..100 mm -> '0.31 in (~5/16")' (omits (~0") if sub-mm rounds to 0")
 * - Imperial > 100 mm -> clean 1-decimal inches ('29.1 in')
 *
 * @param {number} mm
 * @param {'metric'|'imperial'} [units='metric']
 * @param {{ signed?: boolean } | boolean} [opts={}]
 * @returns {string}
 */
export function formatMm(mm, units = 'metric', opts = {}) {
  const n = toFiniteNumber(mm);
  if (!Number.isFinite(n)) return EM_DASH;

  const signed = typeof opts === 'boolean' ? opts : Boolean(opts && opts.signed);
  const absMm = Math.abs(n);

  if (units !== 'imperial') {
    const rounded = Math.round(absMm);
    if (rounded === 0) return '0 mm';
    const sign = n < 0 ? MINUS_SIGN : (signed ? '+' : '');
    return `${sign}${rounded} mm`;
  }

  const absIn = absMm / MM_PER_INCH;

  if (absMm > 100) {
    const roundedTenths = Math.round(absIn * 10) / 10;
    if (roundedTenths === 0) return '0 in';
    const sign = n < 0 ? MINUS_SIGN : (signed ? '+' : '');
    return `${sign}${roundedTenths.toFixed(1)} in`;
  }

  const roundedHundredths = Math.round(absIn * 100) / 100;
  if (roundedHundredths === 0) return '0 in';

  const sign = n < 0 ? MINUS_SIGN : (signed ? '+' : '');
  const frac = toNearestSixteenth(absIn);
  if (frac === '0"') {
    return `${sign}${roundedHundredths.toFixed(2)} in`;
  }
  return `${sign}${roundedHundredths.toFixed(2)} in (~${frac})`;
}

/**
 * Format a signed millimeter delta (e.g. '+15 mm', '−10 mm', '0 mm').
 *
 * @param {number} deltaMm
 * @param {'metric'|'imperial'} [units='metric']
 * @returns {string}
 */
export function formatDeltaMm(deltaMm, units = 'metric') {
  return formatMm(deltaMm, units, { signed: true });
}

/**
 * Format a millimeter range [minMm, maxMm] in Metric or Imperial.
 * Automatically normalizes reversed arguments.
 *
 * @param {number} minMm
 * @param {number} maxMm
 * @param {'metric'|'imperial'} [units='metric']
 * @returns {string}
 */
export function formatMmRange(minMm, maxMm, units = 'metric') {
  const a = toFiniteNumber(minMm);
  const b = toFiniteNumber(maxMm);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return EM_DASH;

  const [lo, hi] = a <= b ? [a, b] : [b, a];

  if (units !== 'imperial') {
    const rLo = Math.round(Math.abs(lo)) * (lo < 0 ? -1 : 1);
    const rHi = Math.round(Math.abs(hi)) * (hi < 0 ? -1 : 1);
    if (rLo === rHi) return formatMm(lo, 'metric');
    return `${fmtSigned(rLo, 0)}${EN_DASH}${fmtSigned(rHi, 0)} mm`;
  }

  const inLo = lo / MM_PER_INCH;
  const inHi = hi / MM_PER_INCH;

  if (Math.max(Math.abs(lo), Math.abs(hi)) > 100) {
    return `${fmtSigned(inLo, 1)}${EN_DASH}${fmtSigned(inHi, 1)} in`;
  }

  return `${toNearestSixteenth(inLo)}${EN_DASH}${toNearestSixteenth(inHi)} (${fmtSigned(inLo, 2)}${EN_DASH}${fmtSigned(inHi, 2)} in)`;
}

/**
 * Format a centimeter measurement (e.g. inseam, saddle height).
 *
 * @param {number} cm
 * @param {'metric'|'imperial'} [units='metric']
 * @returns {string}
 */
export function formatCm(cm, units = 'metric') {
  const n = toFiniteNumber(cm);
  if (!Number.isFinite(n)) return EM_DASH;

  const val = units === 'imperial' ? n / CM_PER_INCH : n;
  const roundedAbs = Math.round(Math.abs(val) * 10) / 10;
  const unitLabel = units === 'imperial' ? 'in' : 'cm';

  if (roundedAbs === 0) return `0.0 ${unitLabel}`;
  const sign = val < 0 ? MINUS_SIGN : '';
  return `${sign}${roundedAbs.toFixed(1)} ${unitLabel}`;
}

/**
 * Format a crank arm length in mm (retaining parenthetical mm in Imperial
 * because bicycle cranks are sold globally in mm).
 *
 * @param {number} mm
 * @param {'metric'|'imperial'} [units='metric']
 * @returns {string}
 */
export function formatCrankMm(mm, units = 'metric') {
  const n = toFiniteNumber(mm);
  if (!Number.isFinite(n)) return EM_DASH;

  const roundedAbs = Math.round(Math.abs(n) * 10) / 10;
  const mmSign = n < 0 && roundedAbs > 0 ? MINUS_SIGN : '';
  const mmStr = Number.isInteger(roundedAbs) ? String(roundedAbs) : roundedAbs.toFixed(1);

  if (units !== 'imperial') {
    return `${mmSign}${mmStr} mm`;
  }

  const inAbs = Math.round((Math.abs(n) / MM_PER_INCH) * 100) / 100;
  const inSign = n < 0 && inAbs > 0 ? MINUS_SIGN : '';
  return `${inSign}${inAbs.toFixed(2)} in (${mmSign}${mmStr} mm)`;
}

/**
 * Format a camera distance range in meters (Metric) or feet (Imperial, nearest 0.5 ft).
 *
 * @param {number} minM
 * @param {number} maxM
 * @param {'metric'|'imperial'} [units='metric']
 * @returns {string}
 */
export function formatDistanceRangeM(minM, maxM, units = 'metric') {
  const a = toFiniteNumber(minM);
  const b = toFiniteNumber(maxM);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return EM_DASH;

  const [lo, hi] = a <= b ? [a, b] : [b, a];

  if (units !== 'imperial') {
    return `${fmtStepClean(lo, 0.1)}${EN_DASH}${fmtStepClean(hi, 0.1)} m`;
  }

  return `${fmtStepClean(lo * FEET_PER_METER, 0.5)}${EN_DASH}${fmtStepClean(hi * FEET_PER_METER, 0.5)} ft`;
}

/**
 * Format a camera height range in cm (Metric) or inches (Imperial, nearest integer).
 *
 * @param {number} minCm
 * @param {number} maxCm
 * @param {'metric'|'imperial'} [units='metric']
 * @returns {string}
 */
export function formatHeightRangeCm(minCm, maxCm, units = 'metric') {
  const a = toFiniteNumber(minCm);
  const b = toFiniteNumber(maxCm);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return EM_DASH;

  const [lo, hi] = a <= b ? [a, b] : [b, a];

  if (units !== 'imperial') {
    return `${fmtSigned(lo, 0)}${EN_DASH}${fmtSigned(hi, 0)} cm`;
  }

  return `${fmtSigned(lo / CM_PER_INCH, 0)}${EN_DASH}${fmtSigned(hi / CM_PER_INCH, 0)} in`;
}

/**
 * Convert canonical cm to an ASCII decimal string for <input type="number">.
 * Returns '' for non-finite input.
 *
 * @param {number} cm
 * @param {'metric'|'imperial'} [units='metric']
 * @returns {string}
 */
export function cmToInputValue(cm, units = 'metric') {
  const n = toFiniteNumber(cm);
  if (!Number.isFinite(n)) return '';

  const val = units === 'imperial' ? n / CM_PER_INCH : n;
  const roundedAbs = Math.round(Math.abs(val) * 10) / 10;
  if (roundedAbs === 0) return '0.0';
  return `${val < 0 ? '-' : ''}${roundedAbs.toFixed(1)}`;
}

/**
 * Parse a user input value (in active units) back to canonical cm.
 * Returns NaN for empty or non-finite input.
 *
 * @param {string|number} val
 * @param {'metric'|'imperial'} [units='metric']
 * @returns {number}
 */
export function inputValueToCm(val, units = 'metric') {
  const n = toFiniteNumber(val);
  if (!Number.isFinite(n)) return NaN;
  const cm = units === 'imperial' ? n * CM_PER_INCH : n;
  return cm === 0 ? 0 : cm;
}
