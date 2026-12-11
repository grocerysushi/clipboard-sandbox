const DIRECTIONALS = new Map([
  ['north', 'n'],
  ['south', 's'],
  ['east', 'e'],
  ['west', 'w'],
  ['northeast', 'ne'],
  ['northwest', 'nw'],
  ['southeast', 'se'],
  ['southwest', 'sw'],
]);

const STREET_SUFFIXES = new Map([
  ['street', 'st'],
  ['str', 'st'],
  ['avenue', 'ave'],
  ['av', 'ave'],
  ['road', 'rd'],
  ['drive', 'dr'],
  ['drv', 'dr'],
  ['boulevard', 'blvd'],
  ['lane', 'ln'],
  ['court', 'ct'],
  ['circle', 'cir'],
  ['place', 'pl'],
  ['parkway', 'pkwy'],
  ['highway', 'hwy'],
  ['pike', 'pk'],
  ['trail', 'trl'],
  ['terrace', 'ter'],
  ['way', 'way'],
  ['square', 'sq'],
  ['saint', 'st'],
]);

const NAME_SYNONYMS = new Map([
  ['rehab', 'rehabilitation'],
  ['centre', 'center'],
  ['ctr', 'center'],
  ['&', 'and'],
  ['hlth', 'health'],
]);

const CARE_OFFERING_TO_CRM = new Map([
  ['assisted living', 'Assisted Living'],
  ['short-term rehabilitation & nursing', 'Skilled Nursing'],
  ['short-term rehabilitation and nursing', 'Skilled Nursing'],
  ['skilled nursing', 'Skilled Nursing'],
  ['memory support', 'Memory Care'],
  ['memory care', 'Memory Care'],
  ['independent living', 'Independent Living'],
]);

export function decodeHtml(str = '') {
  return String(str)
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&mdash;/g, '—')
    .replace(/&ndash;/g, '–')
    .replace(/&larr;/g, '←')
    .replace(/&rarr;/g, '→')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isPoBox(street = '') {
  return /^\s*p\.?\s*o\.?\s*box\b/i.test(String(street));
}

export function normalizeStreet(street = '') {
  if (!street) return '';
  const cleaned = String(street)
    .toLowerCase()
    .replace(/[.,#]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (isPoBox(cleaned)) {
    return cleaned.replace(/^p\s*o\s*box/, 'po box');
  }

  const tokens = cleaned.split(' ').map((tok) => {
    if (DIRECTIONALS.has(tok)) return DIRECTIONALS.get(tok);
    if (STREET_SUFFIXES.has(tok)) return STREET_SUFFIXES.get(tok);
    return tok;
  });
  return tokens.join(' ');
}

export function extractStreetNumber(street = '') {
  if (isPoBox(street)) return '';
  const m = String(street).trim().match(/^(\d+[a-z]?)\b/i);
  return m ? m[1].toLowerCase() : '';
}

export function normalizeCity(city = '') {
  return String(city).toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

export function normalizeState(state = '') {
  return String(state).trim().toUpperCase();
}

export function normalizeZip(zip = '') {
  const m = String(zip).match(/\d{5}/);
  return m ? m[0] : '';
}

export function normalizeAddressKey(street, city, state) {
  const ns = normalizeStreet(street);
  const nc = normalizeCity(city);
  const nst = normalizeState(state);
  if (!ns || !nc || !nst || isPoBox(ns)) return '';
  return `${ns}|${nc}|${nst}`;
}

export function normalizePhone(phone = '') {
  const digits = String(phone).replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('1')) return digits.slice(1);
  return digits;
}

export function normalizePersonName(name = '') {
  return String(name).toLowerCase().replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

export function normalizeFacilityName(name = '') {
  const cleaned = String(name)
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/health\s+care/g, 'healthcare')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const tokens = cleaned
    .split(' ')
    .filter(Boolean)
    .map((t) => NAME_SYNONYMS.get(t) || t);

  if (tokens[0] === 'the') tokens.shift();
  return tokens.join(' ');
}

export function tokenizeFacilityName(name = '') {
  const stop = new Set(['the', 'of', 'at', 'in', 'and', 'for']);
  return normalizeFacilityName(name)
    .split(' ')
    .filter((t) => t && !stop.has(t));
}

export function tokenJaccard(nameA, nameB) {
  const a = new Set(tokenizeFacilityName(nameA));
  const b = new Set(tokenizeFacilityName(nameB));
  if (a.size === 0 && b.size === 0) return 1;
  if (a.size === 0 || b.size === 0) return 0;
  let intersect = 0;
  for (const tok of a) {
    if (b.has(tok)) intersect++;
  }
  const union = new Set([...a, ...b]).size;
  return union === 0 ? 0 : intersect / union;
}

export function levenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const prev = new Array(n + 1);
  const curr = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= n; j++) prev[j] = curr[j];
  }
  return prev[n];
}

export function nameSimilarity(nameA, nameB) {
  const na = normalizeFacilityName(nameA);
  const nb = normalizeFacilityName(nameB);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const jaccard = tokenJaccard(na, nb);
  const maxLen = Math.max(na.length, nb.length);
  const levSim = maxLen === 0 ? 0 : 1 - levenshtein(na, nb) / maxLen;
  return Number((0.6 * jaccard + 0.4 * levSim).toFixed(4));
}

export function mapCareOfferingsToCrmType(careOfferings = []) {
  for (const offering of careOfferings) {
    const key = String(offering).toLowerCase().trim();
    if (CARE_OFFERING_TO_CRM.has(key)) {
      return CARE_OFFERING_TO_CRM.get(key);
    }
  }
  return careOfferings[0] || '';
}
