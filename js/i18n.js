/**
 * VeloFit v5.3 — Multi-Language Runtime & Localization Helpers
 *
 * Pure ES module (safe in Node tests with DOM guards).
 * Supports EN, NL, DE, FR, ES with persistent preference + browser auto-detect.
 */

import { BIKE_PROFILES, LANDMARK_META, PAIN_BY_ID } from './kb.js';
import { formatMm, formatMmRange } from './units.js';
import {
  SUPPORTED_LANGS,
  LANG_META,
  UI_STRINGS,
  BIKE_LOCALES,
  LANDMARK_LOCALES,
  ANGLE_LOCALES,
  getProtocolForLang,
  CONFIDENCE_LOCALES,
  SCORE_HEADLINES,
  PAIN_LOCALES
} from './i18n-locales.js?v=30';

export { SUPPORTED_LANGS, LANG_META };

export const LANG_STORAGE_KEY = 'velofit_lang_v1';

let currentLang = 'en';

export function normalizeLang(code) {
  if (!code || typeof code !== 'string') return null;
  const short = code.trim().toLowerCase().slice(0, 2);
  return SUPPORTED_LANGS.includes(short) ? short : null;
}

export function detectInitialLang({ stored, navigatorLang } = {}) {
  let s = stored;
  if (s === undefined && typeof localStorage !== 'undefined') {
    try {
      s = localStorage.getItem(LANG_STORAGE_KEY);
    } catch {
      s = null;
    }
  }
  const fromStore = normalizeLang(s);
  if (fromStore) return fromStore;

  let nav = navigatorLang;
  if (nav === undefined && typeof navigator !== 'undefined') {
    nav = navigator.language || (Array.isArray(navigator.languages) ? navigator.languages[0] : '');
  }
  const fromNav = normalizeLang(nav);
  if (fromNav) return fromNav;

  return 'en';
}

export function getLang() {
  return currentLang;
}

export function setLang(lang, { persist = true } = {}) {
  const valid = normalizeLang(lang) || 'en';
  currentLang = valid;
  if (persist && typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(LANG_STORAGE_KEY, valid);
    } catch {
      // Ignore private-browsing quota errors
    }
  }
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.lang = valid;
  }
  return currentLang;
}

export function t(key, params = {}, lang = currentLang) {
  const l = normalizeLang(lang) || 'en';
  const table = UI_STRINGS[l] || UI_STRINGS.en;
  let str = table[key];
  if (str === undefined) str = UI_STRINGS.en[key];
  if (str === undefined) return key;
  if (!params || typeof str !== 'string') return str;
  return str.replace(/\{([a-zA-Z0-9_]+)\}/g, (_, k) => (
    params[k] !== undefined && params[k] !== null ? String(params[k]) : `{${k}}`
  ));
}

export function applyDomTranslations(root = typeof document !== 'undefined' ? document : null, lang = currentLang) {
  if (!root) return;
  const l = normalizeLang(lang) || currentLang;
  if (typeof document !== 'undefined') {
    if (document.documentElement) document.documentElement.lang = l;
    if (root === document) document.title = t('appTitle', {}, l);
  }
  root.querySelectorAll('[data-i18n]').forEach((el) => {
    const k = el.getAttribute('data-i18n');
    if (k) el.textContent = t(k, {}, l);
  });
  root.querySelectorAll('[data-i18n-html]').forEach((el) => {
    const k = el.getAttribute('data-i18n-html');
    if (k) el.innerHTML = t(k, {}, l);
  });
  root.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    const k = el.getAttribute('data-i18n-placeholder');
    if (k) el.setAttribute('placeholder', t(k, {}, l));
  });
  root.querySelectorAll('[data-i18n-title]').forEach((el) => {
    const k = el.getAttribute('data-i18n-title');
    if (k) el.setAttribute('title', t(k, {}, l));
  });
  root.querySelectorAll('[data-i18n-aria]').forEach((el) => {
    const k = el.getAttribute('data-i18n-aria');
    if (k) el.setAttribute('aria-label', t(k, {}, l));
  });
}

export function tBikeProfile(bikeType, lang = currentLang) {
  const base = BIKE_PROFILES[bikeType] || BIKE_PROFILES.road_endurance;
  const l = normalizeLang(lang) || 'en';
  const loc = BIKE_LOCALES[l]?.[base.id] || BIKE_LOCALES.en[base.id];
  return {
    ...base,
    name: loc?.name || base.name,
    summary: loc?.summary || base.summary,
    cat: loc?.cat || base.categoryLabel
  };
}

export function tLandmark(key, lang = currentLang) {
  const base = LANDMARK_META[key] || { label: key, shortLabel: key, color: '#10b981', bonyTarget: '', cue: '' };
  const l = normalizeLang(lang) || 'en';
  const loc = LANDMARK_LOCALES[l]?.[key] || LANDMARK_LOCALES.en[key];
  if (!loc) return base;
  return {
    ...base,
    label: loc.label || base.label,
    shortLabel: loc.short || base.shortLabel,
    bonyTarget: loc.bony || base.bonyTarget,
    cue: loc.cue || base.cue,
    guideLabel: loc.gLabel || loc.label || base.label,
    guideTip: loc.gTip || loc.cue || base.cue
  };
}

export function tAngleLabel(metricKey, isDynamic = false, lang = currentLang) {
  const l = normalizeLang(lang) || 'en';
  const loc = ANGLE_LOCALES[l] || ANGLE_LOCALES.en;
  const group = isDynamic ? loc.dynamic : loc.static;
  return group?.[metricKey] || ANGLE_LOCALES.en[isDynamic ? 'dynamic' : 'static']?.[metricKey] || metricKey;
}

export function tAngleShort(metricKey, lang = currentLang) {
  const l = normalizeLang(lang) || 'en';
  return ANGLE_LOCALES[l]?.short?.[metricKey] || ANGLE_LOCALES.en.short[metricKey] || metricKey;
}

export function tPainBadgeLabel(painId, lang = currentLang) {
  const l = normalizeLang(lang) || 'en';
  const loc = PAIN_LOCALES[l]?.[painId];
  if (loc?.short) return loc.short;
  const base = PAIN_BY_ID[painId];
  return base?.short || base?.zone || base?.title || painId;
}

export function tPain(painId, units = 'metric', lang = currentLang) {
  const base = PAIN_BY_ID[painId];
  if (!base) return null;
  const l = normalizeLang(lang) || 'en';
  const loc = l === 'en' ? null : PAIN_LOCALES[l]?.[painId];
  const checkSrc = loc?.checkBeforeFit ?? base.checkBeforeFit;
  const angleSrc = loc?.angle ?? base.angle;
  const adjSrc = loc?.adjustments ?? base.adjustments;
  const roadSrc = loc?.roadVsMtb ?? base.roadVsMtb;
  return {
    ...base,
    ...(loc || {}),
    checkBeforeFit: typeof checkSrc === 'function' ? checkSrc(units) : (Array.isArray(checkSrc) ? checkSrc : []),
    angle: typeof angleSrc === 'function' ? angleSrc(units) : (angleSrc || ''),
    adjustments: typeof adjSrc === 'function' ? adjSrc(units) : (Array.isArray(adjSrc) ? adjSrc : []),
    roadVsMtb: typeof roadSrc === 'function' ? roadSrc(units) : (roadSrc || '')
  };
}

export function tProtocol(units = 'metric', lang = currentLang) {
  const l = normalizeLang(lang) || 'en';
  return getProtocolForLang(l, units);
}

export function tScoreHeadline(tier, lang = currentLang) {
  const l = normalizeLang(lang) || 'en';
  return SCORE_HEADLINES[l]?.[tier] || SCORE_HEADLINES.en[tier] || '';
}

export function localizeConfidence(conf, units = 'metric', lang = currentLang) {
  if (!conf) return conf;
  let u = units;
  let lArg = lang;
  if (SUPPORTED_LANGS.includes(u)) {
    lArg = u;
    u = 'metric';
  }
  const l = normalizeLang(lArg) || 'en';
  const cLoc = CONFIDENCE_LOCALES[l] || CONFIDENCE_LOCALES.en;
  const lvlKey = conf.score >= 75 ? 'confidenceLevelHigh' : conf.score >= 45 ? 'confidenceLevelMedium' : 'confidenceLevelLow';
  const factors = (conf.factors || []).map((f) => {
    const fn = f.key && cLoc[f.key];
    return {
      ...f,
      label: typeof fn === 'function' ? fn(f.params || {}) : f.label
    };
  });
  let lowWarning = conf.lowWarning;
  if (conf.lowWarningKey === 'low_score' || conf.lowWarningKey === 'low') {
    lowWarning = cLoc.warnLow(u);
  } else if (conf.lowWarningKey === 'noisy_sd') {
    lowWarning = cLoc.warnNoisy(conf.lowWarningParams || {});
  }
  return {
    ...conf,
    level: t(lvlKey, {}, l),
    factors,
    lowWarning
  };
}

const ALERT_TEMPLATES = {
  nl: {
    DYN_HIGH_SD: (p) => ({
      title: `Onrustige video-tracking (SD ${p.sd}° > 2,5°)` ,
      detail: 'De maximale strekking verschilt te sterk per trapslag. Controleer de trackinggrafiek, voeg zijlicht toe of controleer gele stippen.'
    }),
    DYN_KNEE_TOO_STRAIGHT: (p) => ({
      title: `Zadel te hoog (Piekstrekking ${p.kneeFlex}° < ${p.min}°)`,
      detail: `Over ${p.strokeCount} omwentelingen strekt je knie te ver (${p.kneeFlex}° vs. doel ${p.min}°–${p.max}°). Risico op knieholte- en zitvlakpijn.`
    }),
    DYN_KNEE_TOO_BENT: (p) => ({
      title: `Zadel te laag (Piekstrekking ${p.kneeFlex}° > ${p.max}°)`,
      detail: `Over ${p.strokeCount} omwentelingen blijft je knie onderin te gebogen (${p.kneeFlex}° vs. doel ${p.min}°–${p.max}°). Verhoogt druk op knieschijf.`
    }),
    DYN_MASKED_HIGH_SADDLE: (p) => ({
      title: `Mogelijk te hoog zadel (Tenen omlaag ${p.footPitch}°)`,
      detail: `Kniebuiging (${p.kneeFlex}°) oogt goed, maar je tenen wijzen > 22° omlaag — mogelijk compensatie voor een hoog zadel.`
    }),
    DYN_HEEL_DROP: (p) => ({
      title: `Hiel zakt onder horizontaal (${p.footPitch}°)`,
      detail: 'Je hiel zakt onder horizontaal tijdens maximale strekking — past bij een laag zadel, stijve kuiten of middenvoet-plaatjes.'
    }),
    DYN_EXCESS_ANKLING: (p) => ({
      title: `Onrustige enkelbeweging (${p.ankleRange}° bereik)`,
      detail: 'Sterke enkelbeweging (> 20°) wijst vaak op schoenplaatjes te ver naar voren of een te hoog zadel.'
    }),
    DYN_HIP_IMPINGEMENT: (p) => ({
      title: `Krappe heup bovenin (TDC ${p.tdcHip}° < ${p.minTdcHip}°)`,
      detail: `Bovenin de trapslag wordt je heup te scherp dichtgevouwen (< ${p.minTdcHip}°) — veroorzaakt vaak onderrugklachten.`
    }),
    DYN_HIP_BOUNCE: (p, u) => ({
      title: `${p.red ? 'Sterke' : 'Lichte'} heupwieg (${formatMm(p.hipBounceMm, u)})`,
      detail: `Verticaal op-en-neer bewegen van de heup > ${formatMm(10, u)} t.o.v. fietsvlak duidt op een hoog zadel of hoog stuur.`
    }),
    DYN_KOPS_OUTLIER: (p, u) => ({
      title: `Knie-Pedaal Uitlijning Info (${formatMm(p.kopsOffsetMm, u, { signed: true })})`,
      detail: 'Informatief: enkel als extreme uiterste gemeld; controleer de Handen-Los-balanstest in het Fitplan.'
    }),
    DYN_LOW_CADENCE: (p) => ({
      title: `Lage gemeten trapfrequentie (~${p.cadenceRpm} RPM)`,
      detail: 'Film op je normale buitenrit-ritme (80–95 RPM) voor een betrouwbaar dynamisch bewegingsprofiel.'
    })
  },
  de: {
    DYN_HIGH_SD: (p) => ({
      title: `Unruhiges Videotracking (SD ${p.sd}° > 2,5°)` ,
      detail: 'Die maximale Streckung schwankt von Tritt zu Tritt. Prüfe das Tracking-Diagramm und sorge für besseres Licht.'
    }),
    DYN_KNEE_TOO_STRAIGHT: (p) => ({
      title: `Sattel zu hoch (Max. Streckung ${p.kneeFlex}° < ${p.min}°)`,
      detail: `Über ${p.strokeCount} Umdrehungen streckt das Knie zu weit (${p.kneeFlex}° vs. Ziel ${p.min}°–${p.max}°). Risiko für Kniekehle & Sitzbeschwerden.`
    }),
    DYN_KNEE_TOO_BENT: (p) => ({
      title: `Sattel zu tief (Max. Streckung ${p.kneeFlex}° > ${p.max}°)`,
      detail: `Über ${p.strokeCount} Umdrehungen bleibt das Knie zu stark gebeugt (${p.kneeFlex}° vs. Ziel ${p.min}°–${p.max}°). Erhöht Kniescheibendruck.`
    }),
    DYN_MASKED_HIGH_SADDLE: (p) => ({
      title: `Möglicher hoher Sattel (Spitzfuß ${p.footPitch}°)` ,
      detail: `Kniewinkel (${p.kneeFlex}°) wirkt unauffällig, aber die Zehen zeigen > 22° nach unten — häufige Kompensation für einen zu hohen Sattel.`
    }),
    DYN_HEEL_DROP: (p) => ({
      title: `Ferse sinkt unter Horizontale (${p.footPitch}°)`,
      detail: 'Starkes Absenken der Ferse — typisch bei tiefem Sattel, verspannten Waden oder weit hinten montierten Cleats.'
    }),
    DYN_EXCESS_ANKLING: (p) => ({
      title: `Unruhiges Sprunggelenk (${p.ankleRange}° Hub)`,
      detail: 'Sprunggelenk-Hub > 20° deutet oft auf zu weit vorn stehende Cleats oder einen zu hohen Sattel hin.'
    }),
    DYN_HIP_IMPINGEMENT: (p) => ({
      title: `Enge Hüfte am oberen Punkt (OT ${p.tdcHip}° < ${p.minTdcHip}°)`,
      detail: `Oben im Tritt wird der Hüftwinkel zu stark geschlossen (< ${p.minTdcHip}°) — begünstigt Rückenbeschwerden.`
    }),
    DYN_HIP_BOUNCE: (p, u) => ({
      title: `${p.red ? 'Starkes' : 'Leichtes'} Hüftwippen (${formatMm(p.hipBounceMm, u)})`,
      detail: `Vertikales Hüftwippen > ${formatMm(10, u)} zeigt oft einen zu hohen Sattel oder zu stark gestreckte Beine.`
    }),
    DYN_KOPS_OUTLIER: (p, u) => ({
      title: `Knie-Pedalachse Info (${formatMm(p.kopsOffsetMm, u, { signed: true })})`,
      detail: 'Rein informativ als extremer Ausreißer markiert — bitte Freihändig-Balancetest im Fitplan prüfen.'
    }),
    DYN_LOW_CADENCE: (p) => ({
      title: `Niedrige Trittfrequenz (~${p.cadenceRpm} U/min)`,
      detail: 'Für ein verlässliches Bewegungsbild bitte bei normaler Kadenz (80–95 U/min) filmen.'
    })
  },
  fr: {
    DYN_HIGH_SD: (p) => ({
      title: `Suivi vidéo instable (SD ${p.sd}° > 2,5°)` ,
      detail: 'L’extension maximale varie trop entre les coups de pédale. Vérifiez la courbe et améliorez l’éclairage.'
    }),
    DYN_KNEE_TOO_STRAIGHT: (p) => ({
      title: `Selle trop haute (Ext. max ${p.kneeFlex}° < ${p.min}°)`,
      detail: `Sur ${p.strokeCount} tours, le genou est trop tendu (${p.kneeFlex}° vs cible ${p.min}°–${p.max}°). Risque creux poplité & périnée.`
    }),
    DYN_KNEE_TOO_BENT: (p) => ({
      title: `Selle trop basse (Ext. max ${p.kneeFlex}° > ${p.max}°)`,
      detail: `Sur ${p.strokeCount} tours, le genou reste trop fléchi (${p.kneeFlex}° vs cible ${p.min}°–${p.max}°). Surcharge la rotule.`
    }),
    DYN_MASKED_HIGH_SADDLE: (p) => ({
      title: `Selle haute masquée (Pointe de pied ${p.footPitch}°)` ,
      detail: `La flexion (${p.kneeFlex}°) semble bonne, mais le pied pointe > 22° vers le bas pour compenser une selle trop haute.`
    }),
    DYN_HEEL_DROP: (p) => ({
      title: `Talon sous l’horizontale (${p.footPitch}°)`,
      detail: 'Le talon plonge sous l’horizontale en bas du cycle — signe fréquent de selle basse ou cales très reculées.'
    }),
    DYN_EXCESS_ANKLING: (p) => ({
      title: `Cheville instable (${p.ankleRange}° d’amplitude)`,
      detail: 'Une amplitude > 20° traduit souvent des cales trop avancées ou une selle un peu haute.'
    }),
    DYN_HIP_IMPINGEMENT: (p) => ({
      title: `Hanche fermée au PMH (${p.tdcHip}° < ${p.minTdcHip}°)`,
      detail: `Au sommet du pédalage, la hanche se ferme sous ${p.minTdcHip}° — source fréquente de douleurs lombaires.`
    }),
    DYN_HIP_BOUNCE: (p, u) => ({
      title: `${p.red ? 'Fort' : 'Léger'} rebond du bassin (${formatMm(p.hipBounceMm, u)})`,
      detail: `Un rebond vertical > ${formatMm(10, u)} par rapport au vélo révèle souvent une selle trop haute.`
    }),
    DYN_KOPS_OUTLIER: (p, u) => ({
      title: `Axe Genou-Pédale Info (${formatMm(p.kopsOffsetMm, u, { signed: true })})`,
      detail: 'Repère purement informatif pour valeur extrême — validez avec le Test Mains Libres.'
    }),
    DYN_LOW_CADENCE: (p) => ({
      title: `Cadence mesurée basse (~${p.cadenceRpm} tr/min)`,
      detail: 'Filmez à votre cadence habituelle (80–95 tr/min) pour refléter votre vrai geste.'
    })
  },
  es: {
    DYN_HIGH_SD: (p) => ({
      title: `Seguimiento inestable (SD ${p.sd}° > 2,5°)` ,
      detail: 'La extensión máxima varía demasiado entre pedaladas. Revisa la gráfica inferior o mejora la iluminación.'
    }),
    DYN_KNEE_TOO_STRAIGHT: (p) => ({
      title: `Sillín muy alto (Ext. máx ${p.kneeFlex}° < ${p.min}°)`,
      detail: `En ${p.strokeCount} pedaladas la rodilla estira de más (${p.kneeFlex}° vs objetivo ${p.min}°–${p.max}°). Riesgo detrás de rodilla y perineo.`
    }),
    DYN_KNEE_TOO_BENT: (p) => ({
      title: `Sillín muy bajo (Ext. máx ${p.kneeFlex}° > ${p.max}°)`,
      detail: `En ${p.strokeCount} pedaladas la rodilla queda muy flexionada (${p.kneeFlex}° vs objetivo ${p.min}°–${p.max}°). Sobrecarga rotuliana.`
    }),
    DYN_MASKED_HIGH_SADDLE: (p) => ({
      title: `Posible sillín alto (Punta abajo ${p.footPitch}°)` ,
      detail: `La rodilla (${p.kneeFlex}°) parece correcta, pero apuntas los dedos > 22° hacia abajo para alcanzar el pedal.`
    }),
    DYN_HEEL_DROP: (p) => ({
      title: `Caída de talón bajo horizontal (${p.footPitch}°)`,
      detail: 'El talón cae en el punto muerto inferior — habitual con sillín bajo, gemelos cargados o calas atrasadas.'
    }),
    DYN_EXCESS_ANKLING: (p) => ({
      title: `Tobillo inestable (${p.ankleRange}° de rango)`,
      detail: 'Un balanceo > 20° suele deberse a calas muy adelantadas o sillín algo alto.'
    }),
    DYN_HIP_IMPINGEMENT: (p) => ({
      title: `Cadera muy cerrada arriba (${p.tdcHip}° < ${p.minTdcHip}°)`,
      detail: `Arriba en la pedalada la cadera cierra bajo ${p.minTdcHip}° — causa frecuente de sobrecarga lumbar.`
    }),
    DYN_HIP_BOUNCE: (p, u) => ({
      title: `Rebote de cadera ${p.red ? 'alto' : 'leve'} (${formatMm(p.hipBounceMm, u)})`,
      detail: `Un rebote vertical > ${formatMm(10, u)} respecto a la bici indica sillín demasiado alto.`
    }),
    DYN_KOPS_OUTLIER: (p, u) => ({
      title: `Desplazamiento Rodilla-Eje Info (${formatMm(p.kopsOffsetMm, u, { signed: true })})`,
      detail: 'Solo informativo por valor extremo — compruébalo con la Prueba Sin Manos del plan.'
    }),
    DYN_LOW_CADENCE: (p) => ({
      title: `Cadencia medida baja (~${p.cadenceRpm} RPM)`,
      detail: 'Graba a tu cadencia real de ruta (80–95 RPM) para capturar tu cinemática real.'
    })
  }
};

export function localizeDynamicAlert(alert, units = 'metric', lang = currentLang) {
  if (!alert) return alert;
  const l = normalizeLang(lang) || 'en';
  if (l === 'en') return alert;
  const fn = ALERT_TEMPLATES[l]?.[alert.code];
  if (!fn) return alert;
  const out = fn(alert.params || {}, units);
  return { ...alert, title: out.title, detail: out.detail };
}

function localizedAreaName(code, l) {
  const map = {
    nl: {
      saddle: 'Zadelhoogte',
      foreaft: 'Zadel voor/achter & Balans',
      bars: 'Stuurhoogte & Drop',
      reach: 'Reikwijdte (Reach & Stuurpen)',
      elbows: 'Ellebogen & Schokdemping',
      contact: 'Contactpunten & Schoenplaatjes'
    },
    de: {
      saddle: 'Sattelhöhe',
      foreaft: 'Sattelversatz & Balance',
      bars: 'Lenkerhöhe & Drop',
      reach: 'Reichweite (Reach & Vorbau)',
      elbows: 'Ellbogen & Dämpfung',
      contact: 'Kontaktpunkte & Cleats'
    },
    fr: {
      saddle: 'Hauteur de selle',
      foreaft: 'Recul de selle & Équilibre',
      bars: 'Hauteur du cintre & Drop',
      reach: 'Allonge (Reach & Potence)',
      elbows: 'Coudes & Amortissement',
      contact: 'Points d’appui & Cales'
    },
    es: {
      saddle: 'Altura del sillín',
      foreaft: 'Retroceso y Equilibrio',
      bars: 'Altura del manillar y Drop',
      reach: 'Alcance (Reach y Potencia)',
      elbows: 'Codos y Absorción',
      contact: 'Puntos de contacto y Calas'
    }
  }[l];
  if (!map) return '';
  if (['raise_saddle', 'lower_saddle', 'masked_high_saddle', 'lower_saddle_hip_bounce', 'saddle_height_optimal'].includes(code)) return map.saddle;
  if (['open_hip_angle', 'close_hip_angle', 'tdc_hip_impingement', 'kops_outlier_info', 'hip_openness_optimal'].includes(code)) return map.foreaft;
  if (['raise_bars', 'lower_bars', 'bar_height_optimal'].includes(code)) return map.bars;
  if (['shorten_stem', 'lengthen_stem', 'reach_optimal'].includes(code)) return map.reach;
  if (['soften_elbows', 'reduce_elbow_bend', 'elbow_optimal'].includes(code)) return map.elbows;
  return map.contact;
}

const REC_TEXT = {
  nl: {
    raise_saddle: (p, u) => ({
      headline: `Zet je zadel in totaal ~${formatMm(p.adjMm, u)} omhoog (stapjes van ${formatMm(p.stageMm, u)})`,
      detail: `Kniebuiging is ${p.kneeFlex}° (te gebogen vs. ${p.min}°–${p.max}°). ${p.hasDropper ? 'MTB dropper: controleer of hij volledig uitkomt vóór verhoging. ' : ''}Verhoog in etappes van max. ${formatMm(p.stageMm, u)} en rijd 2–3 keer tussendoor.`,
      metricSummary: `Knie ${p.kneeFlex}° → Doel ${p.ideal}°`
    }),
    lower_saddle: (p, u) => ({
      headline: `Zet je zadel ~${formatMm(p.adjMm, u)} omlaag (stapjes van ${formatMm(p.stageMm, u)})`,
      detail: `Kniebuiging is ${p.kneeFlex}° (overstrekt onderin vs. ${p.min}°–${p.max}°). Verlagen ontlast de knieholte en hamstrings. Pas aan in kleine stapjes van ${formatMm(p.stageMm, u)}.`,
      metricSummary: `Knie ${p.kneeFlex}° → Doel ${p.ideal}°`
    }),
    masked_high_saddle: (p, u) => ({
      headline: `Zet het zadel ~${formatMm(4, u)} omlaag (Tenen wijzen omlaag: ${p.footPitchDownDeg}°)` ,
      detail: `Je piekstrekking (${p.kneeFlex}°) lijkt binnen ${p.min}°–${p.max}°, maar je tenen wijzen > 22° omlaag — een klassiek teken van een gemaskeerd te hoog zadel. Test ${formatMm(4, u)} lager.`,
      metricSummary: `Knie ${p.kneeFlex}° · Voet ${p.footPitchDownDeg}° omlaag`
    }),
    lower_saddle_hip_bounce: (p, u) => ({
      headline: `Zet zadel ~${formatMm(p.adjMm, u)} omlaag om heupwiegen te stoppen (${formatMm(p.hipBounceMm, u)})`,
      detail: `Je kniehoek (${p.kneeFlex}°) valt binnen de bandbreedte, maar je heup wipt ${formatMm(p.hipBounceMm, u)} op en neer. Verlaag in stappen van ${formatMm(p.stageMm, u)} totdat je bekken stil op het zadel blijft.`,
      metricSummary: `Heupwieg ${formatMm(p.hipBounceMm, u)} · Doel ≤${formatMm(10, u)}`
    }),
    saddle_height_optimal: (p) => ({
      headline: `Zadelhoogte binnen optimale bandbreedte (${p.kneeFlex}° ± 2°)`,
      detail: `Je ${p.isDynamic ? 'piekstrekking' : 'statische kniehoek'} past keurig in ${p.min}°–${p.max}°. Laat zadelhoogte ongewijzigd.${p.hasHeelDrop ? ' Lichte hieldrop waargenomen: vaak prima op platte MTB-pedalen of na wat rekoefeningen.' : ''}`,
      metricSummary: `Knie ${p.kneeFlex}° (Doel ${p.min}°–${p.max}°)`
    }),
    open_hip_angle: (p, u) => ({
      headline: `Schuif zadel ${formatMm(p.shiftMm, u)} naar voren om je heup te openen`,
      detail: `Je heuphoek is ${p.hip}° (doel ${p.min}°–${p.max}°). Iets naar voren schuiven opent de heup bij elke pedaalslag. Let op: controleer na verplaatsen ~${formatMm(p.coupledMm, u)} zadelhoogte en doe de Handen-Los Balanstest.`,
      metricSummary: `Heup ${p.hip}° → Doel ${p.min}°–${p.max}°`
    }),
    close_hip_angle: (p, u) => ({
      headline: `Schuif zadel ${formatMm(p.shiftMm, u)} naar achteren voor betere balans`,
      detail: `Je heuphoek (${p.hip}°) is erg open, waardoor veel gewicht voorover op je handen komt. Schuif terug (verlaag eventueel ~${formatMm(p.coupledMm, u)} voor de gekoppelde afstand) en doe de Handen-Los Test.`,
      metricSummary: `Heup ${p.hip}° → Doel ${p.min}°–${p.max}°`
    }),
    tdc_hip_impingement: (p, u) => ({
      headline: `Open heuphoek bovenin (TDC nu ${p.tdcHip}° < ${p.minTdcHip}°)`,
      detail: `Bovenin de slag wordt je heup te dichtgevouwen (< ${p.minTdcHip}°). Verhoog je stuur ${formatMm(10, u)} of schuif het zadel iets naar voren; kortere cranks helpen ook direct tegen onderrugpijn.`,
      metricSummary: `TDC Heup ${p.tdcHip}° (Doel ≥ ${p.minTdcHip}°)`
    }),
    kops_outlier_info: (p, u) => ({
      headline: `Extreme knie-uitlijning: schuif zadel evt. ${formatMm(5, u)} ${p.dir === 'back' ? 'naar achteren' : 'naar voren'}`,
      detail: `Knie-tot-pedaalas is ${formatMm(p.kopsOffsetMm, u, { signed: true })} (uiterste). Controleer met de Handen-Los Balanstest op de fiets of je voorover valt voordat je verplaatst (~${formatMm(p.coupledMm, u)} hoogteverschil).`,
      metricSummary: `Knie-Pedaal ${formatMm(p.kopsOffsetMm, u, { signed: true })}`
    }),
    hip_openness_optimal: (p, u) => ({
      headline: `Heupopening in evenwicht (${p.hip}° ± 2°)`,
      detail: `Je heuphoek ligt in het streefbereik (${p.min}°–${p.max}°).${p.kopsOffsetMm !== null ? ` Info: Knie-Pedaal ${formatMm(p.kopsOffsetMm, u, { signed: true })} (${p.isMtb ? 'normaal op moderne steile MTB-zithoek' : 'binnen normale range'}).` : ''} Handen-Los Test: til bij matig tempo je handen ${formatMm(10, u)} los — val je voorover, zet het zadel dan iets terug of horizontaler.`,
      metricSummary: `Heup ${p.hip}° · Balans OK`
    }),
    raise_bars: (p, u) => ({
      headline: `Verhoog je stuur met ${formatMm(p.adjMm, u)} (spacers of riser-stuur)`,
      detail: `Je romphoek is dieper (${p.torso}° vs. ${p.min}°–${p.max}°). Een hoger stuur via spacers of positieve stuurpen ontlast direct nek, schouders en onderrug.`,
      metricSummary: `Romp ${p.torso}° → Doel ${p.min}°–${p.max}°`
    }),
    lower_bars: (p, u) => ({
      headline: `Stuur kan desgewenst ${formatMm(p.adjMm, u)} lager voor meer efficiëntie`,
      detail: `Je zit erg rechtop (${p.torso}° vs. ${p.min}°–${p.max}°). Lager zetten geeft betere druk op het voorwiel en aerodynamica — houd bij trail-MTB wel controle bergaf.`,
      metricSummary: `Romp ${p.torso}° → Doel ${p.min}°–${p.max}°`
    }),
    bar_height_optimal: (p) => ({
      headline: `Romphouding en stuurhoogte in balans (${p.torso}° ± 2°)`,
      detail: `Je romphoek (${p.torso}°) past bij je fietsdiscipline (${p.min}°–${p.max}°). Geen spacer-aanpassing nodig.`,
      metricSummary: `Romp ${p.torso}° (Doel ${p.min}°–${p.max}°)`
    }),
    shorten_stem: (p, u) => ({
      headline: `Verkort stuurpen of reach met ~${formatMm(p.adjMm, u)}`,
      detail: `Schouderhoek (${p.shoulder}° > ${p.max}°) toont dat je ver voorover moet reiken. Een ${formatMm(p.adjMm, u)} kortere stuurpen haalt spanning weg uit polsen, schouders en nek.`,
      metricSummary: `Schouder ${p.shoulder}° → Doel ${p.min}°–${p.max}°`
    }),
    lengthen_stem: (p, u) => ({
      headline: `Verleng reach evt. met ~${formatMm(p.adjMm, u)} voor meer ademruimte`,
      detail: `Je zit wat opgekropt (schouder ${p.shoulder}° < ${p.min}°). Iets langere stuurpen opent de borstkas zonder je onderrug te overbelasten.`,
      metricSummary: `Schouder ${p.shoulder}° → Doel ${p.min}°–${p.max}°`
    }),
    reach_optimal: (p) => ({
      headline: `Reikwijdte (Reach) optimaal (${p.shoulder}° ± 2°)`,
      detail: `Je schouder-tot-romphoek valt keurig binnen ${p.min}°–${p.max}°. Stuurpenlengte is in balans.`,
      metricSummary: `Schouder ${p.shoulder}° (Doel ${p.min}°–${p.max}°)`
    }),
    soften_elbows: (p) => ({
      headline: `Ontspan je ellebogen naar ${p.min}°–${p.max}° buiging (nu ${p.elbow}°)` ,
      detail: `Gestrekte ellebogen (< ${p.min}°) geven elke schok door aan polsen, schouders en nek. Controleer zadelkanteling (0° tot −1°) zodat je naar achteren balanceert i.p.v. steunt op je handen.`,
      metricSummary: `Elleboog ${p.elbow}° → Doel ${p.min}°–${p.max}°`
    }),
    reduce_elbow_bend: (p) => ({
      headline: `Minder diep doorhangen in ellebogen (nu ${p.elbow}° > ${p.max}°)` ,
      detail: `Sterk gebogen ellebogen wijzen soms op een korte cockpit of veel rompvermoeidheid. Gebruik iets meer stuurhoogte of activeer je core.`,
      metricSummary: `Elleboog ${p.elbow}° (Doel ${p.min}°–${p.max}°)`
    }),
    elbow_optimal: (p) => ({
      headline: `Ellebogen veerkrachtig gebogen (${p.elbow}° ± 2°)`,
      detail: `Mooie natuurlijke buiging binnen ${p.min}°–${p.max}° om trillingen en klappen moeiteloos op te vangen.`,
      metricSummary: `Elleboog ${p.elbow}° (Doel ${p.min}°–${p.max}°)`
    }),
    cleat_rearward_ankling: (p, u) => ({
      headline: `Schuif schoenplaatjes ${formatMm(4, u)} naar achteren (Enkelbereik ${p.ankleRangeDeg}°)` ,
      detail: `Je enkel beweegt > 20° per trapomwenteling. Een ${formatMm(4, u)} achterwaartse plaatsing (richting middenvoet) verkort de voet-hefboom en geeft direct meer rust en stabiliteit.`,
      metricSummary: `Enkelbereik ${p.ankleRangeDeg}° (Doel < 20°)`
    }),
    raise_cadence: (p) => ({
      headline: `Schakel iets lichter op de trainer (~${p.cadenceRpm} RPM)`,
      detail: `Je opgenomen cadans (${p.cadenceRpm} RPM) is lager dan een vlot duurritme (80–95 RPM), wat de gewrichtsdruk verhoogt.`,
      metricSummary: `Cadans ~${p.cadenceRpm} RPM`
    }),
    contact_points_mtb: (p, u) => ({
      headline: `MTB-afwerking: zadelkanteling −1° tot −2° & stuur ${formatMmRange(p.barMin, p.barMax, u)}`,
      detail: `Zet bij geveerde MTB het zadel −1° tot −2° vlak om bij klimsag op het zadel te blijven. Zet remhendels ~30°–45° omlaag zodat polsen recht blijven bij afdalingen.`,
      metricSummary: `Stuur ${formatMmRange(p.barMin, p.barMax, u)} · Remmen 30°–45°`
    }),
    contact_points_road: () => ({
      headline: 'Racefiets-afwerking: zadel 0° tot −1° & neutrale speling',
      detail: 'Houd het zadel horizontaal (0° tot −1°) om druk op handen of perineum te vermijden. Controleer 4,5°–6° cleat-float en gelijke remgreephoogte.',
      metricSummary: 'Zadel 0° tot −1° · Float 4,5°–6°'
    })
  },
  de: {
    raise_saddle: (p, u) => ({
      headline: `Sattel insgesamt ~${formatMm(p.adjMm, u)} höher (in ${formatMm(p.stageMm, u)}-Schritten)`,
      detail: `Kniebeugung liegt bei ${p.kneeFlex}° (zu gebeugt vs. ${p.min}°–${p.max}°). ${p.hasDropper ? 'MTB-Dropper: vorab prüfen, ob die Stütze ganz ausfährt. ' : ''}Maximal ${formatMm(p.stageMm, u)} pro Schritt testen.`,
      metricSummary: `Knie ${p.kneeFlex}° → Ziel ${p.ideal}°`
    }),
    lower_saddle: (p, u) => ({
      headline: `Sattel ~${formatMm(p.adjMm, u)} tiefer stellen (in ${formatMm(p.stageMm, u)}-Schritten)`,
      detail: `Kniebeugung ist ${p.kneeFlex}° (zu gestreckt vs. ${p.min}°–${p.max}°). Entlastet Kniekehle und Beinrückseite in kleinen ${formatMm(p.stageMm, u)}-Schritten.`,
      metricSummary: `Knie ${p.kneeFlex}° → Ziel ${p.ideal}°`
    }),
    masked_high_saddle: (p, u) => ({
      headline: `Sattel ~${formatMm(4, u)} absenken (Spitzfuß ${p.footPitchDownDeg}°)` ,
      detail: `Kniewinkel (${p.kneeFlex}°) wirkt unauffällig, aber die Zehen zeigen > 22° nach unten — häufiges Ausweichen bei zu hohem Sattel.`,
      metricSummary: `Knie ${p.kneeFlex}° · Fuß ${p.footPitchDownDeg}°`
    }),
    lower_saddle_hip_bounce: (p, u) => ({
      headline: `Sattel ~${formatMm(p.adjMm, u)} tiefer gegen Hüftwippen (${formatMm(p.hipBounceMm, u)})`,
      detail: `Die Hüfte wippt ${formatMm(p.hipBounceMm, u)} vertikal. In ${formatMm(p.stageMm, u)}-Schritten absenken, bis das Becken ruhig auf dem Sattel bleibt.`,
      metricSummary: `Hüftwippen ${formatMm(p.hipBounceMm, u)} · Ziel ≤${formatMm(10, u)}`
    }),
    saddle_height_optimal: (p) => ({
      headline: `Sattelhöhe im Idealbereich (${p.kneeFlex}° ± 2°)`,
      detail: `Deine ${p.isDynamic ? 'maximale Streckung' : 'statische Beugung'} liegt perfekt in ${p.min}°–${p.max}°. Höhe beibehalten.`,
      metricSummary: `Knie ${p.kneeFlex}° (Ziel ${p.min}°–${p.max}°)`
    }),
    open_hip_angle: (p, u) => ({
      headline: `Sattel ${formatMm(p.shiftMm, u)} nach vorn für offeneren Hüftwinkel`,
      detail: `Hüftwinkel ist ${p.hip}° (Ziel ${p.min}°–${p.max}°). Nach vorn verschieben entlastet Rücken und öffnet die Hüfte (~${formatMm(p.coupledMm, u)} Höhe mitprüfen).`,
      metricSummary: `Hüfte ${p.hip}° → Ziel ${p.min}°–${p.max}°`
    }),
    close_hip_angle: (p, u) => ({
      headline: `Sattel ${formatMm(p.shiftMm, u)} nach hinten für bessere Gewichtsbalance`,
      detail: `Sehr offener Hüftwinkel (${p.hip}°) verlagert Gewicht auf die Hände. Nach hinten schieben (~${formatMm(p.coupledMm, u)} Höhe beachten) und Freihändig-Test machen.`,
      metricSummary: `Hüfte ${p.hip}° → Ziel ${p.min}°–${p.max}°`
    }),
    tdc_hip_impingement: (p, u) => ({
      headline: `Hüfte oben öffnen (OT ${p.tdcHip}° < ${p.minTdcHip}°)`,
      detail: `Oben im Tritt wird der Hüftwinkel zu spitz (< ${p.minTdcHip}°). Lenker ${formatMm(10, u)} höher oder kürzere Kurbeln entlasten spürbar.`,
      metricSummary: `OT Hüfte ${p.tdcHip}° (Ziel ≥ ${p.minTdcHip}°)`
    }),
    kops_outlier_info: (p, u) => ({
      headline: `Extremer Knie-Pedal-Abstand: evtl. ${formatMm(5, u)} ${p.dir === 'back' ? 'zurück' : 'vor'}`,
      detail: `Abstand beträgt ${formatMm(p.kopsOffsetMm, u, { signed: true })} (Ausreißer). Prüfe zuerst den Freihändig-Balancetest im Fitplan.`,
      metricSummary: `Knie-Pedal ${formatMm(p.kopsOffsetMm, u, { signed: true })}`
    }),
    hip_openness_optimal: (p, u) => ({
      headline: `Hüftwinkel im Zielbereich (${p.hip}° ± 2°)`,
      detail: `Im optimalen Korridor (${p.min}°–${p.max}°).${p.kopsOffsetMm !== null ? ` Info Knie-Pedal: ${formatMm(p.kopsOffsetMm, u, { signed: true })}.` : ''} Freihändig-Test: Hände kurz ${formatMm(10, u)} lösen — fällst du vor, Sattel minimal zurück/waagerechter.`,
      metricSummary: `Hüfte ${p.hip}° · Balance OK`
    }),
    raise_bars: (p, u) => ({
      headline: `Lenker um ${formatMm(p.adjMm, u)} erhöhen (Spacer oder Riser)`,
      detail: `Der Rumpf ist recht tief (${p.torso}° vs. ${p.min}°–${p.max}°). Höherer Lenker entlastet Nacken, Schultern und unteren Rücken.`,
      metricSummary: `Rumpf ${p.torso}° → Ziel ${p.min}°–${p.max}°`
    }),
    lower_bars: (p, u) => ({
      headline: `Lenker bei Bedarf ${formatMm(p.adjMm, u)} tiefer für mehr Vortrieb`,
      detail: `Sehr aufrechte Haltung (${p.torso}° vs. ${p.min}°–${p.max}°). Tieferer Lenker verbessert Druck aufs Vorderrad — auf dem Trail mit Bedacht.`,
      metricSummary: `Rumpf ${p.torso}° → Ziel ${p.min}°–${p.max}°`
    }),
    bar_height_optimal: (p) => ({
      headline: `Rumpfwinkel & Lenkerhöhe ausgewogen (${p.torso}° ± 2°)`,
      detail: `Deine Oberkörperneigung (${p.torso}°) passt sauber zu ${p.min}°–${p.max}°.`,
      metricSummary: `Rumpf ${p.torso}° (Ziel ${p.min}°–${p.max}°)`
    }),
    shorten_stem: (p, u) => ({
      headline: `Vorbau / Reach um ~${formatMm(p.adjMm, u)} verkürzen`,
      detail: `Schulterwinkel (${p.shoulder}° > ${p.max}°) zeigt gestreckte Haltung. Ein um ${formatMm(p.adjMm, u)} kürzerer Vorbau entlastet Hände und Nacken.`,
      metricSummary: `Schulter ${p.shoulder}° → Ziel ${p.min}°–${p.max}°`
    }),
    lengthen_stem: (p, u) => ({
      headline: `Reach evtl. um ~${formatMm(p.adjMm, u)} verlängern`,
      detail: `Relativ gedrungene Haltung (Schulter ${p.shoulder}° < ${p.min}°). Etwas mehr Länge schafft Raum zum Atmen.`,
      metricSummary: `Schulter ${p.shoulder}° → Ziel ${p.min}°–${p.max}°`
    }),
    reach_optimal: (p) => ({
      headline: `Reichweite (Reach) passend (${p.shoulder}° ± 2°)`,
      detail: `Schulter-zu-Rumpf-Winkel liegt exakt in ${p.min}°–${p.max}°. Vorbau passt.`,
      metricSummary: `Schulter ${p.shoulder}° (Ziel ${p.min}°–${p.max}°)`
    }),
    soften_elbows: (p) => ({
      headline: `Ellbogen leicht anwinkeln auf ${p.min}°–${p.max}° (aktuell ${p.elbow}°)` ,
      detail: `Durchgedrückte Arme (< ${p.min}°) leiten Schläge direkt in Handgelenke und Schultern. Sattelneigung (0° bis −1°) prüfen.`,
      metricSummary: `Ellbogen ${p.elbow}° → Ziel ${p.min}°–${p.max}°`
    }),
    reduce_elbow_bend: (p) => ({
      headline: `Weniger stark in den Ellbogen einknicken (${p.elbow}° > ${p.max}°)` ,
      detail: `Stark gebeugte Ellbogen deuten auf ein kurzes Cockpit oder ermüdete Rumpfmuskulatur hin.`,
      metricSummary: `Ellbogen ${p.elbow}° (Ziel ${p.min}°–${p.max}°)`
    }),
    elbow_optimal: (p) => ({
      headline: `Lockere, dämpfende Ellbogenbeugung (${p.elbow}° ± 2°)`,
      detail: `Optimale natürliche Federung innerhalb ${p.min}°–${p.max}°.`,
      metricSummary: `Ellbogen ${p.elbow}° (Ziel ${p.min}°–${p.max}°)`
    }),
    cleat_rearward_ankling: (p, u) => ({
      headline: `Cleats ${formatMm(4, u)} weiter nach hinten versetzen (Hub ${p.ankleRangeDeg}°)` ,
      detail: `Starkes Sprunggelenk-Arbeiten (> 20°). Weiter hinten sitzende Cleats beruhigen den Fuß und entlasten Achillessehne sowie Waden.`,
      metricSummary: `Sprunggelenk ${p.ankleRangeDeg}° (< 20°)`
    }),
    raise_cadence: (p) => ({
      headline: `Leichterer Gang für flüssigere Trittfrequenz (~${p.cadenceRpm} U/min)`,
      detail: `Deine Frequenz (${p.cadenceRpm} U/min) ist relativ niedrig — 80–95 U/min reduzieren Knie- und Rückenlast.`,
      metricSummary: `Kadenz ~${p.cadenceRpm} U/min`
    }),
    contact_points_mtb: (p, u) => ({
      headline: `MTB-Check: Sattel −1° bis −2° & Lenker ${formatMmRange(p.barMin, p.barMax, u)}`,
      detail: `Leichte Nase-abwärts-Neigung hilft beim Klettern im Sag; Bremshebel ca. 30°–45° nach unten für gerade Handgelenke im Stehen.`,
      metricSummary: `Lenker ${formatMmRange(p.barMin, p.barMax, u)} · Hebel 30°–45°`
    }),
    contact_points_road: () => ({
      headline: 'Rennrad-Check: Sattel 0° bis −1° & sauberer Cleat-Float',
      detail: 'Waagerechter Sattel verhindert Druck auf Hände oder Dammbereich; 4,5°–6° Float und symmetrische Bremsgriffe prüfen.',
      metricSummary: 'Sattel 0° bis −1° · Float 4,5°–6°'
    })
  },
  fr: {
    raise_saddle: (p, u) => ({
      headline: `Montez la selle d’environ ${formatMm(p.adjMm, u)} au total (paliers de ${formatMm(p.stageMm, u)})`,
      detail: `Flexion à ${p.kneeFlex}° (trop pliée vs ${p.min}°–${p.max}°). ${p.hasDropper ? 'VTT : vérifiez que la tige télescopique remonte à fond. ' : ''}Montez par paliers de ${formatMm(p.stageMm, u)}.`,
      metricSummary: `Genou ${p.kneeFlex}° → Cible ${p.ideal}°`
    }),
    lower_saddle: (p, u) => ({
      headline: `Baissez la selle d’environ ${formatMm(p.adjMm, u)} (paliers de ${formatMm(p.stageMm, u)})`,
      detail: `Flexion à ${p.kneeFlex}° (jambe trop tendue vs ${p.min}°–${p.max}°). Protège l’arrière du genou et les ischios par petits paliers de ${formatMm(p.stageMm, u)}.`,
      metricSummary: `Genou ${p.kneeFlex}° → Cible ${p.ideal}°`
    }),
    masked_high_saddle: (p, u) => ({
      headline: `Baissez la selle d’environ ${formatMm(4, u)} (Pointe de pied ${p.footPitchDownDeg}°)` ,
      detail: `L’angle du genou (${p.kneeFlex}°) paraît correct mais le pied pointe > 22° vers le bas — signe classique d’une selle trop haute compensée.`,
      metricSummary: `Genou ${p.kneeFlex}° · Pied ${p.footPitchDownDeg}°`
    }),
    lower_saddle_hip_bounce: (p, u) => ({
      headline: `Baissez la selle de ~${formatMm(p.adjMm, u)} pour stopper le rebond (${formatMm(p.hipBounceMm, u)})`,
      detail: `Le bassin oscille verticalement de ${formatMm(p.hipBounceMm, u)}. Baissez par paliers de ${formatMm(p.stageMm, u)} jusqu’à une assise parfaitement calme.`,
      metricSummary: `Rebond ${formatMm(p.hipBounceMm, u)} · Cible ≤${formatMm(10, u)}`
    }),
    saddle_height_optimal: (p) => ({
      headline: `Hauteur de selle optimale (${p.kneeFlex}° ± 2°)`,
      detail: `Votre ${p.isDynamic ? 'extension maximale' : 'flexion statique'} est bien centrée dans ${p.min}°–${p.max}°. Gardez cette hauteur.`,
      metricSummary: `Genou ${p.kneeFlex}° (Cible ${p.min}°–${p.max}°)`
    }),
    open_hip_angle: (p, u) => ({
      headline: `Avancez la selle de ${formatMm(p.shiftMm, u)} pour ouvrir la hanche`,
      detail: `Angle hanche de ${p.hip}° (cible ${p.min}°–${p.max}°). Avancer la selle soulage le dos ; revérifiez la hauteur (~${formatMm(p.coupledMm, u)}) et l’équilibre mains libres.`,
      metricSummary: `Hanche ${p.hip}° → Cible ${p.min}°–${p.max}°`
    }),
    close_hip_angle: (p, u) => ({
      headline: `Reculez la selle de ${formatMm(p.shiftMm, u)} pour équilibrer l’appui`,
      detail: `Hanche très ouverte (${p.hip}°), surchargeant l’avant et les poignets. Reculez la selle (~${formatMm(p.coupledMm, u)} de correction hauteur) et faites le Test Mains Libres.`,
      metricSummary: `Hanche ${p.hip}° → Cible ${p.min}°–${p.max}°`
    }),
    tdc_hip_impingement: (p, u) => ({
      headline: `Ouvrez la hanche au PMH (actuel ${p.tdcHip}° < ${p.minTdcHip}°)`,
      detail: `Fermeture excessive en haut du cycle (< ${p.minTdcHip}°). Rehaussez le cintre de ${formatMm(10, u)} ou envisagez des manivelles plus courtes.`,
      metricSummary: `Hanche PMH ${p.tdcHip}° (Cible ≥ ${p.minTdcHip}°)`
    }),
    kops_outlier_info: (p, u) => ({
      headline: `Écart genou-pédale extrême : testez ${formatMm(5, u)} vers ${p.dir === 'back' ? 'l’arrière' : 'l’avant'}`,
      detail: `Décalage mesuré à ${formatMm(p.kopsOffsetMm, u, { signed: true })} (hors zone habituelle). Validez d’abord avec le Test Mains Libres (~${formatMm(p.coupledMm, u)} hauteur couplée).`,
      metricSummary: `Genou-Axe ${formatMm(p.kopsOffsetMm, u, { signed: true })}`
    }),
    hip_openness_optimal: (p, u) => ({
      headline: `Ouverture de hanche idéale (${p.hip}° ± 2°)`,
      detail: `Dans la plage cible (${p.min}°–${p.max}°).${p.kopsOffsetMm !== null ? ` Info axe pédale : ${formatMm(p.kopsOffsetMm, u, { signed: true })}.` : ''} Test Mains Libres : lâchez les mains de ${formatMm(10, u)} en pédalant — si vous basculez en avant, reculez légèrement la selle.`,
      metricSummary: `Hanche ${p.hip}° · Équilibre OK`
    }),
    raise_bars: (p, u) => ({
      headline: `Rehaussez le cintre de ${formatMm(p.adjMm, u)} (entretoises ou cintre relevé)`,
      detail: `Tronc trop bas (${p.torso}° vs ${p.min}°–${p.max}°). Relever le poste soulage nuque, épaules et lombaires.`,
      metricSummary: `Tronc ${p.torso}° → Cible ${p.min}°–${p.max}°`
    }),
    lower_bars: (p, u) => ({
      headline: `Possibilité d’abaisser le cintre de ${formatMm(p.adjMm, u)} pour plus d’aéro`,
      detail: `Posture très relevée (${p.torso}° vs ${p.min}°–${p.max}°). Baisser améliore l’appui sur la roue avant si la souplesse suit.`,
      metricSummary: `Tronc ${p.torso}° → Cible ${p.min}°–${p.max}°`
    }),
    bar_height_optimal: (p) => ({
      headline: `Inclinaison du tronc & cintre équilibrés (${p.torso}° ± 2°)`,
      detail: `Angle du tronc (${p.torso}°) parfaitement adapté à votre discipline (${p.min}°–${p.max}°).`,
      metricSummary: `Tronc ${p.torso}° (Cible ${p.min}°–${p.max}°)`
    }),
    shorten_stem: (p, u) => ({
      headline: `Raccourcissez la potence / le reach d’environ ${formatMm(p.adjMm, u)}`,
      detail: `Angle d’épaule élevé (${p.shoulder}° > ${p.max}°). Raccourcir de ${formatMm(p.adjMm, u)} relâche les poignets et la nuque.`,
      metricSummary: `Épaule ${p.shoulder}° → Cible ${p.min}°–${p.max}°`
    }),
    lengthen_stem: (p, u) => ({
      headline: `Allongez le cockpit d’environ ${formatMm(p.adjMm, u)} si besoin`,
      detail: `Poste compact (épaule ${p.shoulder}° < ${p.min}°). Un peu plus d’allonge libère la cage thoracique.`,
      metricSummary: `Épaule ${p.shoulder}° → Cible ${p.min}°–${p.max}°`
    }),
    reach_optimal: (p) => ({
      headline: `Allonge (Reach) optimale (${p.shoulder}° ± 2°)`,
      detail: `Angle épaule-tronc bien centré dans ${p.min}°–${p.max}°.`,
      metricSummary: `Épaule ${p.shoulder}° (Cible ${p.min}°–${p.max}°)`
    }),
    soften_elbows: (p) => ({
      headline: `Détendez les coudes entre ${p.min}° et ${p.max}° (actuel ${p.elbow}°)` ,
      detail: `Bras verrouillés (< ${p.min}°) transmettent chaque choc aux poignets et épaules. Vérifiez l’assiette de selle (0° à −1°).`,
      metricSummary: `Coude ${p.elbow}° → Cible ${p.min}°–${p.max}°`
    }),
    reduce_elbow_bend: (p) => ({
      headline: `Relâchez la flexion excessive des coudes (${p.elbow}° > ${p.max}°)` ,
      detail: `Des coudes très pliés signalent souvent un poste trop court ou un gainage fatigué.`,
      metricSummary: `Coude ${p.elbow}° (Cible ${p.min}°–${p.max}°)`
    }),
    elbow_optimal: (p) => ({
      headline: `Coudes souples et amortissants (${p.elbow}° ± 2°)`,
      detail: `Flexion naturelle idéale dans ${p.min}°–${p.max}° pour absorber les vibrations.`,
      metricSummary: `Coude ${p.elbow}° (Cible ${p.min}°–${p.max}°)`
    }),
    cleat_rearward_ankling: (p, u) => ({
      headline: `Reculez les cales de ${formatMm(4, u)} (Amplitude cheville ${p.ankleRangeDeg}°)` ,
      detail: `Amplitude > 20° : reculer les cales raccourcit le bras de levier du pied et stabilise le coup de pédale.`,
      metricSummary: `Cheville ${p.ankleRangeDeg}° (< 20°)`
    }),
    raise_cadence: (p) => ({
      headline: `Moulinez un peu plus (~${p.cadenceRpm} tr/min)`,
      detail: `Cadence un peu lente (${p.cadenceRpm} tr/min) — viser 80–95 tr/min préserve les genoux.`,
      metricSummary: `Cadence ~${p.cadenceRpm} tr/min`
    }),
    contact_points_mtb: (p, u) => ({
      headline: `Finition VTT : selle −1° à −2° & cintre ${formatMmRange(p.barMin, p.barMax, u)}`,
      detail: `Inclinez légèrement le bec en VTT suspendu pour compenser le sag ; réglez les leviers à 30°–45° vers le bas pour des poignets neutres.`,
      metricSummary: `Cintre ${formatMmRange(p.barMin, p.barMax, u)} · Leviers 30°–45°`
    }),
    contact_points_road: () => ({
      headline: 'Finition Route : selle 0° à −1° & liberté angulaire',
      detail: 'Gardez la selle de niveau (0° à −1°) pour éviter les fourmillements aux mains ; 4,5°–6° de liberté sur les cales.',
      metricSummary: 'Selle 0° à −1° · Float 4,5°–6°'
    })
  },
  es: {
    raise_saddle: (p, u) => ({
      headline: `Sube el sillín ~${formatMm(p.adjMm, u)} en total (etapas de ${formatMm(p.stageMm, u)})`,
      detail: `Flexión de ${p.kneeFlex}° (muy flexionada vs ${p.min}°–${p.max}°). ${p.hasDropper ? 'MTB: verifica que la tija telescópica suba al máximo. ' : ''}Sube en pasos de ${formatMm(p.stageMm, u)}.`,
      metricSummary: `Rodilla ${p.kneeFlex}° → Obj. ${p.ideal}°`
    }),
    lower_saddle: (p, u) => ({
      headline: `Baja el sillín ~${formatMm(p.adjMm, u)} (etapas de ${formatMm(p.stageMm, u)})`,
      detail: `Flexión de ${p.kneeFlex}° (demasiado estirada vs ${p.min}°–${p.max}°). Bajar alivia isquios y zona posterior de rodilla en pasos de ${formatMm(p.stageMm, u)}.`,
      metricSummary: `Rodilla ${p.kneeFlex}° → Obj. ${p.ideal}°`
    }),
    masked_high_saddle: (p, u) => ({
      headline: `Baja el sillín ~${formatMm(4, u)} (Punta abajo ${p.footPitchDownDeg}°)` ,
      detail: `La rodilla (${p.kneeFlex}°) parece dentro de rango, pero el pie apunta > 22° hacia abajo compensando un sillín alto.`,
      metricSummary: `Rodilla ${p.kneeFlex}° · Pie ${p.footPitchDownDeg}°`
    }),
    lower_saddle_hip_bounce: (p, u) => ({
      headline: `Baja el sillín ~${formatMm(p.adjMm, u)} para frenar rebote (${formatMm(p.hipBounceMm, u)})`,
      detail: `Tu cadera rebota ${formatMm(p.hipBounceMm, u)} arriba/abajo. Baja en etapas de ${formatMm(p.stageMm, u)} hasta pedalear estable sobre el sillín.`,
      metricSummary: `Rebote ${formatMm(p.hipBounceMm, u)} · Obj. ≤${formatMm(10, u)}`
    }),
    saddle_height_optimal: (p) => ({
      headline: `Altura de sillín en rango óptimo (${p.kneeFlex}° ± 2°)`,
      detail: `Tu ${p.isDynamic ? 'extensión máxima' : 'flexión estática'} encaja perfectamente en ${p.min}°–${p.max}°. Mantén esta altura.`,
      metricSummary: `Rodilla ${p.kneeFlex}° (Obj. ${p.min}°–${p.max}°)`
    }),
    open_hip_angle: (p, u) => ({
      headline: `Adelanta el sillín ${formatMm(p.shiftMm, u)} para abrir la cadera`,
      detail: `Ángulo de cadera de ${p.hip}° (objetivo ${p.min}°–${p.max}°). Adelantar abre la cadera ; revisa la altura (~${formatMm(p.coupledMm, u)}) y la Prueba Sin Manos.`,
      metricSummary: `Cadera ${p.hip}° → Obj. ${p.min}°–${p.max}°`
    }),
    close_hip_angle: (p, u) => ({
      headline: `Atrasa el sillín ${formatMm(p.shiftMm, u)} para repartir peso`,
      detail: `Cadera muy abierta (${p.hip}°), cargando las manos. Atrasa el sillín (~${formatMm(p.coupledMm, u)} de ajuste acoplado) y comprueba la Prueba Sin Manos.`,
      metricSummary: `Cadera ${p.hip}° → Obj. ${p.min}°–${p.max}°`
    }),
    tdc_hip_impingement: (p, u) => ({
      headline: `Abre cadera arriba (PMI sup. ${p.tdcHip}° < ${p.minTdcHip}°)`,
      detail: `Cierre excesivo de cadera arriba (< ${p.minTdcHip}°). Sube el manillar ${formatMm(10, u)} o valora bielas más cortas para proteger la lumbar.`,
      metricSummary: `Cadera arriba ${p.tdcHip}° (≥ ${p.minTdcHip}°)`
    }),
    kops_outlier_info: (p, u) => ({
      headline: `Desviación rodilla-eje extrema: prueba ${formatMm(5, u)} ${p.dir === 'back' ? 'atrás' : 'adelante'}`,
      detail: `Valor en ${formatMm(p.kopsOffsetMm, u, { signed: true })} (extremo). Valida primero con la Prueba Sin Manos en el plan (~${formatMm(p.coupledMm, u)} de altura).`,
      metricSummary: `Rodilla-Eje ${formatMm(p.kopsOffsetMm, u, { signed: true })}`
    }),
    hip_openness_optimal: (p, u) => ({
      headline: `Apertura de cadera equilibrada (${p.hip}° ± 2°)`,
      detail: `Dentro del rango (${p.min}°–${p.max}°).${p.kopsOffsetMm !== null ? ` Info rodilla-pedal: ${formatMm(p.kopsOffsetMm, u, { signed: true })}.` : ''} Prueba Sin Manos: suelta manos ${formatMm(10, u)} a ritmo medio — si caes adelante, atrasa o nivela el sillín.`,
      metricSummary: `Cadera ${p.hip}° · Equilibrio OK`
    }),
    raise_bars: (p, u) => ({
      headline: `Sube el manillar ${formatMm(p.adjMm, u)} (espaciadores o manillar doble altura)`,
      detail: `Torso bajo (${p.torso}° vs ${p.min}°–${p.max}°). Subir el frontal reduce carga en cuello, hombros y zona lumbar.`,
      metricSummary: `Torso ${p.torso}° → Obj. ${p.min}°–${p.max}°`
    }),
    lower_bars: (p, u) => ({
      headline: `Opcional: baja el manillar ${formatMm(p.adjMm, u)} para más aerodinámica`,
      detail: `Postura muy erguida (${p.torso}° vs ${p.min}°–${p.max}°). Bajar aporta aplomo en la rueda delantera si tu movilidad acompaña.`,
      metricSummary: `Torso ${p.torso}° → Obj. ${p.min}°–${p.max}°`
    }),
    bar_height_optimal: (p) => ({
      headline: `Torso y altura de manillar equilibrados (${p.torso}° ± 2°)`,
      detail: `Ángulo de torso (${p.torso}°) acorde a tu disciplina (${p.min}°–${p.max}°).`,
      metricSummary: `Torso ${p.torso}° (Obj. ${p.min}°–${p.max}°)`
    }),
    shorten_stem: (p, u) => ({
      headline: `Acorta la potencia / el alcance ~${formatMm(p.adjMm, u)}`,
      detail: `Ángulo de hombro alto (${p.shoulder}° > ${p.max}°). Acortar ${formatMm(p.adjMm, u)} descarga manos, muñecas y cuello.`,
      metricSummary: `Hombro ${p.shoulder}° → Obj. ${p.min}°–${p.max}°`
    }),
    lengthen_stem: (p, u) => ({
      headline: `Opcional: alarga la potencia ~${formatMm(p.adjMm, u)} para más espacio`,
      detail: `Cabina compacta (hombro ${p.shoulder}° < ${p.min}°). Un poco más de alcance despeja la respiración.`,
      metricSummary: `Hombro ${p.shoulder}° → Obj. ${p.min}°–${p.max}°`
    }),
    reach_optimal: (p) => ({
      headline: `Alcance (Reach) óptimo (${p.shoulder}° ± 2°)`,
      detail: `Tu ángulo hombro-torso encaja perfecto en ${p.min}°–${p.max}°.`,
      metricSummary: `Hombro ${p.shoulder}° (Obj. ${p.min}°–${p.max}°)`
    }),
    soften_elbows: (p) => ({
      headline: `Relaja los codos entre ${p.min}°–${p.max}° (ahora ${p.elbow}°)` ,
      detail: `Brazos bloqueados (< ${p.min}°) envían cada golpe a muñecas y cuello. Revisa la inclinación del sillín (0° a −1°).`,
      metricSummary: `Codo ${p.elbow}° → Obj. ${p.min}°–${p.max}°`
    }),
    reduce_elbow_bend: (p) => ({
      headline: `Evita doblar en exceso los codos (${p.elbow}° > ${p.max}°)` ,
      detail: `Mucha flexión de codo suele indicar potencia corta o fatiga de core.`,
      metricSummary: `Codo ${p.elbow}° (Obj. ${p.min}°–${p.max}°)`
    }),
    elbow_optimal: (p) => ({
      headline: `Codos sueltos y absorbentes (${p.elbow}° ± 2°)`,
      detail: `Flexión natural dentro de ${p.min}°–${p.max}° para filtrar vibraciones.`,
      metricSummary: `Codo ${p.elbow}° (Obj. ${p.min}°–${p.max}°)`
    }),
    cleat_rearward_ankling: (p, u) => ({
      headline: `Atrasa las calas ${formatMm(4, u)} hacia mediopié (Tobillo ${p.ankleRangeDeg}°)` ,
      detail: `Balanceo de tobillo > 20°. Atrasar las calas acorta la palanca del pie y estabiliza la pedalada.`,
      metricSummary: `Tobillo ${p.ankleRangeDeg}° (< 20°)`
    }),
    raise_cadence: (p) => ({
      headline: `Usa un desarrollo más ágil (~${p.cadenceRpm} RPM)`,
      detail: `Cadencia medida algo baja (${p.cadenceRpm} RPM) — rodar a 80–95 RPM reduce tensión articular.`,
      metricSummary: `Cadencia ~${p.cadenceRpm} RPM`
    }),
    contact_points_mtb: (p, u) => ({
      headline: `Ajuste MTB: sillín −1° a −2° y manillar ${formatMmRange(p.barMin, p.barMax, u)}`,
      detail: `Con doble suspensión usa −1° a −2° en la punta del sillín para compensar el sag ; manetas inclinadas 30°–45° abajo para muñecas rectas.`,
      metricSummary: `Manillar ${formatMmRange(p.barMin, p.barMax, u)} · Manetas 30°–45°`
    }),
    contact_points_road: () => ({
      headline: 'Ajuste Carretera: sillín 0° a −1° y flotación neutra',
      detail: 'Mantén el sillín plano (0° a −1°) para no cargar manos ni perineo ; usa 4,5°–6° de flotación en las calas.',
      metricSummary: 'Sillín 0° a −1° · Float 4,5°–6°'
    })
  }
};

export function localizeRecommendation(rec, units = 'metric', lang = currentLang) {
  if (!rec) return rec;
  const l = normalizeLang(lang) || 'en';
  const preventsLabels = (rec.preventsIds || []).map((id) => tPainBadgeLabel(id, l));
  if (l === 'en') {
    return { ...rec, preventsLabels };
  }
  const fn = REC_TEXT[l]?.[rec.code];
  if (!fn) {
    return { ...rec, area: localizedAreaName(rec.code, l) || rec.area, preventsLabels };
  }
  const loc = fn(rec.params || {}, units);
  return {
    ...rec,
    area: localizedAreaName(rec.code, l) || rec.area,
    headline: loc.headline,
    detail: loc.detail,
    metricSummary: loc.metricSummary,
    preventsLabels
  };
}

const ATTACK_COPY = {
  nl: {
    attack_dialed: 'Scherpe MTB Attack-houding',
    attack_good: 'Solide houding — Kleine cockpit-/balanstips',
    attack_needs_work: 'Attack-houding vraagt cockpit- of heupaanpassing',
    note: 'Op een vlakke foto zit het gewicht gecentreerd. Tijdens een echte steile afdaling schuiven de heupen verder achter de trapas.',
    hip_offset: (p, u) => ({
      label: 'Heup-tot-Trapas Horizontaal (Vlak)',
      targetText: `${formatMm(p.hipMin, u)} tot ${formatMm(p.hipMax, u)} (achter trapas)`,
      advice: p.dir === 'forward'
        ? `Heup hangt ~${formatMm(p.hipToBbMm, u, { signed: true })} voor het ideaal. Breng op steil terrein je heupen achter de trapas ("heavy feet, light hands").`
        : p.dir === 'back'
          ? 'Op vlak terrein leun je erg ver naar achteren — behoud voldoende druk op je voorband in bochten.'
          : 'Gewicht mooi gecentreerd op je pedalen met minimale armbelasting.'
    }),
    elbow_flex: (p, u) => ({
      label: 'Staande Elleboogbuiging ("Attack")',
      targetText: `${p.min}°–${p.max}° buiging`,
      advice: p.elbowLocked
        ? `Armen vrijwel gestrekt (< ${p.lockedBelow}°): laat borst zakken en draai ellebogen naar buiten om klappen op te vangen.${p.isWideBar ? ` (${formatMm(p.barWidthMm, u)} breed stuur).` : ''}`
        : p.elbow < p.min
          ? `Buig de ellebogen iets meer (${p.min}°–${p.max}°) voor actieve schokdemping.`
          : 'Actieve brede ellebogen klaar om remkuilen en wortels op te vangen.'
    }),
    knee_flex: (p) => ({
      label: 'Staande Kniebuiging',
      targetText: '25°–45° buiging',
      advice: p.state === 'low'
        ? 'Knieën te gestrekt — zak iets dieper door je knieën met dropper omlaag voor schokdemping.'
        : p.state === 'high'
          ? 'Erg diepe kniebuiging (vermoeiend op vlak terrein) — spaar dit voor drops en sprongen.'
          : 'Veerkrachtige knieën met dropper omlaag geven maximale bewegingsvrijheid.'
    }),
    wrist_levers: (p) => ({
      label: 'Polshoek & Remhendels',
      valueText: `Onderarm ~${p.forearmDownDeg}° omlaag`,
      targetText: `Hendels ${p.leverTargetMin}°–${p.leverTargetMax}° omlaag`,
      advice: `Je onderarm loopt in aanvalshouding ~${p.forearmDownDeg}° omlaag. Richt remhendels ~${p.leverTargetMin}°–${p.leverTargetMax}° omlaag zodat polsen recht blijven en arm-pump wegblijft.`
    }),
    bar_drop_context: (p, u) => ({
      label: `Zadel-tot-Stuur Drop Context`,
      targetText: p.bikeType === 'mtb_xc' ? 'XC: stuur onder hoogste zadel' : `Trail: gelijk tot +${formatMm(30, u)} stijging`,
      advice: p.bikeType === 'mtb_xc'
        ? 'XC-cockpit houdt druk op voorwiel bij klimmen; controleer dat zadel in afdaling met dropper niet in de weg zit.'
        : 'Trail-/enduro-stuurhoogte hoort neutraal voor afdalingen, terwijl het zadel in de hoogste stand nog efficiënt klimt.'
    })
  },
  de: {
    attack_dialed: 'Optimale MTB Attack-Position',
    attack_good: 'Solide Haltung — Kleines Cockpit-Tuning',
    attack_needs_work: 'Attack-Position benötigt Cockpit-Korrektur',
    note: 'Im flachen Stand ruht das Gewicht mittig über dem Tretlager. Steil bergab wandert die Hüfte weiter nach hinten.',
    hip_offset: (p, u) => ({
      label: 'Hüft-zu-Tretlager-Versatz (Flach)',
      targetText: `${formatMm(p.hipMin, u)} bis ${formatMm(p.hipMax, u)} (hinter Tretlager)`,
      advice: p.dir === 'forward'
        ? `Schwerpunkt liegt bei ~${formatMm(p.hipToBbMm, u, { signed: true })} weit vorn. Gewicht nach hinten verlagern ("schwere Füße, leichte Hände").`
        : p.dir === 'back'
          ? 'Im Flachen sehr weit hinten — achte in Kurven auf genügend Druck am Vorderrad.'
          : 'Gewicht sauber über den Pedalen zentriert, geringe Last auf den Armen.'
    }),
    elbow_flex: (p) => ({
      label: 'Ellbogenbeugung im Stehen',
      targetText: `${p.min}°–${p.max}° Beugung`,
      advice: p.elbowLocked
        ? `Arme fast gestreckt (< ${p.lockedBelow}°): Oberkörper absenken & Ellbogen nach außen für Federweg.`
        : p.elbow < p.min
          ? `Ellbogen etwas mehr beugen (${p.min}°–${p.max}°) für aktives Dämpfen.`
          : 'Aktive Attack-Ellbogen nehmen Schläge sauber auf.'
    }),
    knee_flex: (p) => ({
      label: 'Kniebeugung im Stehen',
      targetText: '25°–45° Beugung',
      advice: p.state === 'low'
        ? 'Beine recht gestreckt — mit abgesenktem Dropper etwas tiefer gehen.'
        : p.state === 'high'
          ? 'Sehr tiefe Kniebeugung — auf flachen Stücken kräftezehrend.'
          : 'Federnde Kniehaltung bei tiefem Sattel bietet vollen Spielraum.'
    }),
    wrist_levers: (p) => ({
      label: 'Handgelenk & Bremshebel',
      valueText: `Unterarm ~${p.forearmDownDeg}° abwärts`,
      targetText: `Hebel ${p.leverTargetMin}°–${p.leverTargetMax}° abwärts`,
      advice: `Unterarm zeigt ~${p.forearmDownDeg}° abwärts. Bremshebel ${p.leverTargetMin}°–${p.leverTargetMax}° nach unten drehen für gerade Handgelenke.`
    }),
    bar_drop_context: (p, u) => ({
      label: 'Sattel-Lenker-Kontext',
      targetText: p.bikeType === 'mtb_xc' ? 'XC: Lenker unter Sattelspitze' : `Trail: gleich bis +${formatMm(30, u)} Rise`,
      advice: p.bikeType === 'mtb_xc'
        ? 'XC-Front gibt Vorderrad-Traktion am Berg; Dropper im Steilen prüfen.'
        : 'Trail-Cockpit balanciert Bergab-Kontrolle mit aufrechtem Klettern.'
    })
  },
  fr: {
    attack_dialed: 'Position d’Attaque VTT Idéale',
    attack_good: 'Bonne Base — Petits Réglages Cockpit',
    attack_needs_work: 'Position d’Attaque à Corriger',
    note: 'À plat, les hanches restent centrées sur le boîtier. En descente raide, reculez le bassin derrière la selle.',
    hip_offset: (p, u) => ({
      label: 'Déport Hanche-Boîtier (À plat)',
      targetText: `${formatMm(p.hipMin, u)} à ${formatMm(p.hipMax, u)}`,
      advice: p.dir === 'forward'
        ? `Hanches trop en avant (~${formatMm(p.hipToBbMm, u, { signed: true })}). Basculez les hanches en arrière (pieds lourds, mains légères).`
        : p.dir === 'back'
          ? 'Très en arrière à plat — gardez du poids sur la roue avant en virage.'
          : 'Centre de gravité idéalement placé au-dessus des pédales.'
    }),
    elbow_flex: (p) => ({
      label: 'Flexion des Coudes Debout',
      targetText: `${p.min}°–${p.max}°`,
      advice: p.elbowLocked
        ? `Bras verrouillés (< ${p.lockedBelow}°) : baissez le buste et ouvrez les coudes pour absorber les chocs.`
        : p.elbow < p.min
          ? `Fléchissez un peu plus les coudes (${p.min}°–${p.max}°).`
          : 'Coudes actifs prêts à encaisser le terrain.'
    }),
    knee_flex: (p) => ({
      label: 'Flexion des Genoux Debout',
      targetText: '25°–45°',
      advice: p.state === 'low'
        ? 'Genoux trop droits — baissez le centre de gravité avec la tige télescopique rentrée.'
        : p.state === 'high'
          ? 'Flexion très basse — gardez cela pour les gros franchissements.'
          : 'Jambes dynamiques et libres au-dessus du cadre.'
    }),
    wrist_levers: (p) => ({
      label: 'Poignets & Leviers de Frein',
      valueText: `Avant-bras ~${p.forearmDownDeg}° bas`,
      targetText: `Leviers ${p.leverTargetMin}°–${p.leverTargetMax}° bas`,
      advice: `Avant-bras incliné à ~${p.forearmDownDeg}°. Réglez les leviers à ${p.leverTargetMin}°–${p.leverTargetMax}° pour garder les poignets droits.`
    }),
    bar_drop_context: (p, u) => ({
      label: 'Différence Selle-Cintre',
      targetText: p.bikeType === 'mtb_xc' ? 'XC : cintre sous selle haute' : `Trail : 0 à +${formatMm(30, u)}`,
      advice: p.bikeType === 'mtb_xc'
        ? 'Poste XC efficace en montée ; tige télescopique indispensable en descente.'
        : 'Hauteur trail équilibrée pour la pente descendante et la montée.'
    })
  },
  es: {
    attack_dialed: 'Posición de Ataque MTB Óptima',
    attack_good: 'Buena Postura — Ligeros Retoques',
    attack_needs_work: 'Postura de Ataque Requiere Ajustes',
    note: 'En llano las caderas van centradas sobre el pedalier. En bajadas muy empinadas retrasa la cadera.',
    hip_offset: (p, u) => ({
      label: 'Desplazamiento Cadera-Pedalier',
      targetText: `${formatMm(p.hipMin, u)} a ${formatMm(p.hipMax, u)}`,
      advice: p.dir === 'forward'
        ? `Peso adelantado (~${formatMm(p.hipToBbMm, u, { signed: true })}). Retrasa caderas sobre el eje (pies pesados, manos ligeras).`
        : p.dir === 'back'
          ? 'Muy atrás en llano — mantén agarre en la rueda delantera al girar.'
          : 'Peso perfectamente centrado sobre los pedales.'
    }),
    elbow_flex: (p) => ({
      label: 'Flexión de Codos de Pie',
      targetText: `${p.min}°–${p.max}°`,
      advice: p.elbowLocked
        ? `Brazos rígidos (< ${p.lockedBelow}°): baja el pecho y abre los codos para absorber baches.`
        : p.elbow < p.min
          ? `Flexiona un poco más los codos (${p.min}°–${p.max}°).`
          : 'Codos activos listos para absorber impactos.'
    }),
    knee_flex: (p) => ({
      label: 'Flexión de Rodillas de Pie',
      targetText: '25°–45°',
      advice: p.state === 'low'
        ? 'Rodillas muy estiradas — baja ligeramente el centro de gravedad.'
        : p.state === 'high'
          ? 'Postura muy agachada — resérvala para escalones.'
          : 'Piernas elásticas con libertad total sobre la bici.'
    }),
    wrist_levers: (p) => ({
      label: 'Muñecas y Manetas',
      valueText: `Antebrazo ~${p.forearmDownDeg}° abajo`,
      targetText: `Manetas ${p.leverTargetMin}°–${p.leverTargetMax}° abajo`,
      advice: `Antebrazo inclinado ~${p.forearmDownDeg}°. Inclina manetas ${p.leverTargetMin}°–${p.leverTargetMax}° para evitar fatiga en muñecas.`
    }),
    bar_drop_context: (p, u) => ({
      label: 'Diferencia Sillín-Manillar',
      targetText: p.bikeType === 'mtb_xc' ? 'XC: bajo sillín alto' : `Trail: nivel a +${formatMm(30, u)}`,
      advice: p.bikeType === 'mtb_xc'
        ? 'Frontal XC eficiente subiendo; tija telescópica clave bajando.'
        : 'Altura equilibrada para control técnico en bajadas.'
    })
  }
};

export function localizeMtbAttackReport(report, units = 'metric', lang = currentLang) {
  if (!report) return report;
  const l = normalizeLang(lang) || 'en';
  if (l === 'en') return report;
  const copy = ATTACK_COPY[l];
  if (!copy) return report;
  return {
    ...report,
    headline: copy[report.tier] || tScoreHeadline(report.tier, l) || report.headline,
    flatGroundNote: copy.note,
    checks: (report.checks || []).map((c) => {
      const fn = copy[c.id];
      if (!fn) return c;
      const patch = fn(c.params || {}, units);
      return { ...c, ...patch, detail: patch.detail || patch.advice || c.detail };
    })
  };
}

export function localizeRearFinding(finding, units = 'metric', lang = currentLang) {
  if (!finding) return finding;
  const l = normalizeLang(lang) || 'en';
  const p = finding.params || {};
  const deg = p.deg ?? '';
  const valMm = p.mm ?? 0;
  const tolTxt = formatMm(18, units);
  const lowTxt = formatMmRange(3, 5, units);
  const bigTxt = formatMmRange(4, 8, units);
  const spacerTxt = formatMm(2, units, { signed: true });
  const absMmTxt = formatMm(Math.abs(valMm), units);

  const tables = {
    en: {
      REAR_ROCK_HIGH: {
        title: `High Lateral Pelvic Rocking (${deg}° > 7° Red)`,
        detail: `Hips rock noticeably side-to-side — strong sign of a saddle ${bigTxt} too high (drives lumbar strain & saddle sores). Lower in ${lowTxt} stages.`
      },
      REAR_ROCK_AMBER: {
        title: `Borderline Pelvic Rocking (${deg}° · 4°–7° Amber)`,
        detail: `Mild hip drop detected. Test lowering saddle ${formatMm(3, units)} and compare with side-view peak extension.`
      },
      REAR_ROCK_OK: {
        title: `Stable Pelvis (${deg}° < 4° Green)`,
        detail: 'Pelvic rocking stays under 4° — hips remain level and stable on the saddle.'
      },
      REAR_VALGUS: {
        title: `Inward Knee Collapse / Valgus (+${absMmTxt} toward frame)`,
        detail: 'Knee dives inward relative to ankle plumb line (often near TDC). Check arch-support insoles, narrow Q-factor & cleat rotation.'
      },
      REAR_VARUS: {
        title: `Outward Knee Bow / Varus (-${absMmTxt} away from frame)`,
        detail: `Knee tracks outward beyond ±${tolTxt}. Check for tight TDC hip impingement, wide stance, or ${spacerTxt} pedal spacers.`
      },
      REAR_SYMMETRIC: {
        title: `Clean Vertical Knee Tracking (Within ±${tolTxt})`,
        detail: 'Both knees track cleanly over the ankle vertical line without excessive valgus collapse or varus bow.'
      }
    },
    nl: {
      REAR_ROCK_HIGH: {
        title: `Sterke bekkenwieg (${deg}° > 7° Rood)`,
        detail: `Je heupen schommelen zichtbaar opzij — duidelijk teken dat het zadel ${bigTxt} te hoog staat. Verlaag in stapjes van ${lowTxt}.`
      },
      REAR_ROCK_AMBER: {
        title: `Grensgeval bekkenwieg (${deg}° · 4°–7° Oranje)`,
        detail: `Lichte heupbeweging gemeten. Test ${formatMm(3, units)} zadelverlaging en vergelijk met de zij-opname.`
      },
      REAR_ROCK_OK: {
        title: `Stabiel bekken (${deg}° < 4° Groen)`,
        detail: 'Bekkenschommeling blijft onder 4° — heupen blijven mooi horizontaal.'
      },
      REAR_VALGUS: {
        title: `Knie zakt naar binnen / Valgus (+${absMmTxt} naar frame)`,
        detail: 'Knie valt naar binnen t.o.v. de enkel. Controleer steunzolen, Q-factor en schoenplaatjes.'
      },
      REAR_VARUS: {
        title: `Knie wijkt naar buiten / Varus (-${absMmTxt} van frame af)`,
        detail: `Knie stuurt buiten ±${tolTxt}. Controleer krappe heup bovenin of gebruik evt. ${spacerTxt} pedaalspacers.`
      },
      REAR_SYMMETRIC: {
        title: `Rechte verticale kniesporing (Binnen ±${tolTxt})`,
        detail: 'Beide knieën sporen netjes verticaal boven de enkel zonder valgus of varus.'
      }
    },
    de: {
      REAR_ROCK_HIGH: {
        title: `Starkes Beckenwippen (${deg}° > 7° Rot)`,
        detail: `Deutliches seitliches Kippen — starker Hinweis auf ${bigTxt} zu hohen Sattel. In ${lowTxt}-Schritten senken.`
      },
      REAR_ROCK_AMBER: {
        title: `Leichtes Beckenwippen (${deg}° · 4°–7° Gelb)`,
        detail: `Mildes Hüftkippen erkannt. Teste ${formatMm(3, units)} tieferen Sattel.`
      },
      REAR_ROCK_OK: {
        title: `Stabiles Becken (${deg}° < 4° Grün)`,
        detail: 'Beckenbewegung bleibt unter 4° — Hüfte sitzt ruhig auf dem Sattel.'
      },
      REAR_VALGUS: {
        title: `Knie fällt nach innen / Valgus (+${absMmTxt} zum Rahmen)`,
        detail: 'Knie weicht über der Knöchellinie nach innen ab. Einlegesohlen und Cleat-Drehung prüfen.'
      },
      REAR_VARUS: {
        title: `Knie weicht nach außen / Varus (-${absMmTxt} vom Rahmen)`,
        detail: `Knie läuft außerhalb ±${tolTxt}. Hüftfreiheit oben oder ${spacerTxt} Pedalspacer prüfen.`
      },
      REAR_SYMMETRIC: {
        title: `Saubere Knieführung (Innerhalb ±${tolTxt})`,
        detail: 'Beide Knie laufen sauber senkrecht über der Knöchelachse.'
      }
    },
    fr: {
      REAR_ROCK_HIGH: {
        title: `Fort déhanchement (${deg}° > 7° Rouge)`,
        detail: `Le bassin bascule nettement d’un côté à l’autre — selle probablement ${bigTxt} trop haute. Baissez par paliers de ${lowTxt}.`
      },
      REAR_ROCK_AMBER: {
        title: `Déhanchement modéré (${deg}° · 4°–7° Ambre)`,
        detail: `Légère bascule détectée. Testez de baisser la selle de ${formatMm(3, units)}.`
      },
      REAR_ROCK_OK: {
        title: `Bassin stable (${deg}° < 4° Vert)`,
        detail: 'La bascule reste sous 4° — hanches stables sur la selle.'
      },
      REAR_VALGUS: {
        title: `Genou vers l’intérieur / Valgus (+${absMmTxt})`,
        detail: 'Le genou rentre vers le cadre au-dessus de la cheville. Vérifiez semelles de soutien et orientation des cales.'
      },
      REAR_VARUS: {
        title: `Genou vers l’extérieur / Varus (-${absMmTxt})`,
        detail: `Le genou sort au-delà de ±${tolTxt}. Vérifiez la hanche au PMH ou des entretoises ${spacerTxt}.`
      },
      REAR_SYMMETRIC: {
        title: `Alignement vertical propre (±${tolTxt})`,
        detail: 'Les deux genoux restent alignés verticalement au-dessus des chevilles.'
      }
    },
    es: {
      REAR_ROCK_HIGH: {
        title: `Balanceo pélvico alto (${deg}° > 7° Rojo)`,
        detail: `La cadera oscila lateralmente — señal de sillín ${bigTxt} muy alto. Baja en pasos de ${lowTxt}.`
      },
      REAR_ROCK_AMBER: {
        title: `Balanceo leve de cadera (${deg}° · 4°–7° Ámbar)`,
        detail: `Ligera caída de cadera. Prueba bajar ${formatMm(3, units)} y reevalúa de perfil.`
      },
      REAR_ROCK_OK: {
        title: `Pelvis estable (${deg}° < 4° Verde)`,
        detail: 'Oscilación por debajo de 4° — cadera firme sobre el sillín.'
      },
      REAR_VALGUS: {
        title: `Rodilla hacia dentro / Valgo (+${absMmTxt})`,
        detail: 'La rodilla cae hacia el cuadro respecto al tobillo. Revisa plantillas y rotación de calas.'
      },
      REAR_VARUS: {
        title: `Rodilla hacia fuera / Varo (-${absMmTxt})`,
        detail: `La rodilla sale más allá de ±${tolTxt}. Revisa cierre de cadera o espaciadores ${spacerTxt}.`
      },
      REAR_SYMMETRIC: {
        title: `Alineación vertical limpia (Dentro de ±${tolTxt})`,
        detail: 'Ambas rodillas siguen la línea vertical sobre el tobillo.'
      }
    }
  };

  const entry = tables[l]?.[finding.code];
  if (!entry) return finding;
  return { ...finding, ...entry };
}
