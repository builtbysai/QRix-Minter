// Pure payload, validation, CSV, and inspection logic for QRix.
// Everything here runs locally and is unit-tested with node:test.

export const BATCH_LIMIT = 500;

const clean = (value) => String(value ?? '').trim();

// --- Escaping -------------------------------------------------------------

// Wi-Fi QR payloads (WIFI:T:...;S:...;P:...;;) escape \ ; , : and " with a
// backslash. This is the de-facto standard used by Android and iOS scanners.
export const escapeWifi = (value) =>
  String(value ?? '').replace(/([\\;,:"])/g, '\\$1');

// vCard 3.0 / iCalendar text values escape backslash, semicolon, comma, and
// newlines.
export const escapeCardText = (value) =>
  String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');

const foldLine = (line) => {
  // RFC 6350/5545: fold long lines at 75 octets with CRLF + one space.
  const encoder = new TextEncoder();
  if (encoder.encode(line).length <= 75) return line;
  let out = '';
  let current = '';
  let bytes = 0;
  for (const char of line) {
    const size = encoder.encode(char).length;
    const limit = out ? 74 : 75;
    if (bytes + size > limit) {
      out += (out ? '\r\n ' : '') + current;
      current = '';
      bytes = 0;
    }
    current += char;
    bytes += size;
  }
  return out + (out ? '\r\n ' : '') + current;
};

const cardLines = (lines) => lines.filter(Boolean).map(foldLine).join('\r\n');

// --- Templates ------------------------------------------------------------
// Each builder returns { payload, errors }. An empty payload with errors
// means the input cannot produce a valid code yet.

const WIFI_SECURITY = ['WPA', 'WEP', 'nopass'];

export function buildTemplate(id, fields = {}) {
  const errors = [];
  switch (id) {
    case 'url': {
      const raw = clean(fields.URL);
      if (!raw) return { payload: '', errors: [] };
      const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`;
      let url;
      try {
        url = new URL(withScheme);
      } catch {
        return { payload: '', errors: ['Enter a valid website address.'] };
      }
      if (!['http:', 'https:'].includes(url.protocol)) {
        return { payload: '', errors: ['Website codes must start with http:// or https://.'] };
      }
      if (!url.hostname.includes('.') && url.hostname !== 'localhost') {
        errors.push('That host name looks incomplete.');
      }
      return { payload: url.href, errors };
    }
    case 'wifi': {
      const network = String(fields.Network ?? '');
      const security = WIFI_SECURITY.includes(fields.Security) ? fields.Security : 'WPA';
      const password = String(fields.Password ?? '');
      if (!network) return { payload: '', errors: [] };
      if (security !== 'nopass' && !password) {
        errors.push('Add the Wi-Fi password, or choose an open network.');
      }
      if (security === 'WPA' && password && (password.length < 8 || password.length > 63)) {
        errors.push('WPA passwords are 8 to 63 characters.');
      }
      const hidden = fields.Hidden === 'true' || fields.Hidden === true;
      const parts = [
        `T:${security}`,
        `S:${escapeWifi(network)}`,
        security === 'nopass' ? null : `P:${escapeWifi(password)}`,
        hidden ? 'H:true' : null,
      ].filter(Boolean);
      return { payload: `WIFI:${parts.join(';')};;`, errors };
    }
    case 'contact': {
      const name = clean(fields.Name);
      if (!name && !clean(fields.Phone) && !clean(fields.Email)) return { payload: '', errors: [] };
      if (!name) errors.push('Add a name for the contact card.');
      const email = clean(fields.Email);
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.push('That email address looks invalid.');
      const phone = clean(fields.Phone);
      if (phone && !/^[+()\-.\s\d]{3,}$/.test(phone)) errors.push('That phone number looks invalid.');
      const payload = cardLines([
        'BEGIN:VCARD',
        'VERSION:3.0',
        name ? `FN:${escapeCardText(name)}` : null,
        name ? `N:${escapeCardText(name)};;;;` : null,
        clean(fields.Company) ? `ORG:${escapeCardText(clean(fields.Company))}` : null,
        phone ? `TEL;TYPE=CELL:${escapeCardText(phone)}` : null,
        email ? `EMAIL:${escapeCardText(email)}` : null,
        'END:VCARD',
      ]);
      return { payload, errors };
    }
    case 'event': {
      const title = clean(fields.Title);
      const start = clean(fields.Start);
      const end = clean(fields.End);
      if (!title && !start) return { payload: '', errors: [] };
      if (!title) errors.push('Add an event title.');
      const formatDate = (value) => {
        // datetime-local gives YYYY-MM-DDTHH:mm. Emit floating local time,
        // which calendar apps read in the scanner's own time zone.
        const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value);
        if (!match) return null;
        const [, y, mo, d, h, mi, s = '00'] = match;
        const date = new Date(+y, +mo - 1, +d, +h, +mi, +s);
        if (Number.isNaN(date.getTime())) return null;
        return { stamp: `${y}${mo}${d}T${h}${mi}${s}`, date };
      };
      const startValue = start ? formatDate(start) : null;
      const endValue = end ? formatDate(end) : null;
      if (start && !startValue) errors.push('That start date is not valid.');
      if (end && !endValue) errors.push('That end date is not valid.');
      if (startValue && endValue && endValue.date <= startValue.date) {
        errors.push('The end must be after the start.');
      }
      if (!start) errors.push('Add a start date and time.');
      const uidValue = `qrix-${startValue ? startValue.stamp : 'event'}-${Math.abs(
        [...title].reduce((sum, ch) => (sum * 31 + ch.charCodeAt(0)) | 0, 7),
      )}@qrix.local`;
      const payload = cardLines([
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//QRix Minter//Local//EN',
        'BEGIN:VEVENT',
        `UID:${uidValue}`,
        startValue ? `DTSTART:${startValue.stamp}` : null,
        endValue ? `DTEND:${endValue.stamp}` : null,
        title ? `SUMMARY:${escapeCardText(title)}` : null,
        clean(fields.Location) ? `LOCATION:${escapeCardText(clean(fields.Location))}` : null,
        'END:VEVENT',
        'END:VCALENDAR',
      ]);
      return { payload, errors };
    }
    case 'email': {
      const email = clean(fields.Email);
      if (!email) return { payload: '', errors: [] };
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return { payload: '', errors: ['That email address looks invalid.'] };
      }
      const params = new URLSearchParams();
      if (clean(fields.Subject)) params.set('subject', fields.Subject);
      if (clean(fields.Message)) params.set('body', fields.Message);
      const query = params.toString();
      return { payload: `mailto:${email}${query ? `?${query}` : ''}`, errors };
    }
    case 'sms': {
      const phone = clean(fields.Phone).replace(/[\s().-]/g, '');
      if (!phone) return { payload: '', errors: [] };
      if (!/^\+?\d{3,15}$/.test(phone)) {
        return { payload: '', errors: ['That phone number looks invalid.'] };
      }
      const body = clean(fields.Message);
      return {
        payload: `sms:${phone}${body ? `?body=${encodeURIComponent(fields.Message)}` : ''}`,
        errors,
      };
    }
    case 'geo': {
      const latRaw = clean(fields.Latitude);
      const lngRaw = clean(fields.Longitude);
      if (!latRaw && !lngRaw) return { payload: '', errors: [] };
      // Both coordinates are required: a blank field is never converted
      // to 0, and only plain decimal notation is accepted.
      const decimal = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;
      if (!latRaw) errors.push('Latitude is required. Add both latitude and longitude.');
      else if (!decimal.test(latRaw) || !Number.isFinite(Number(latRaw)) || Number(latRaw) < -90 || Number(latRaw) > 90) {
        errors.push('Latitude must be a number between -90 and 90.');
      }
      if (!lngRaw) errors.push('Longitude is required. Add both latitude and longitude.');
      else if (!decimal.test(lngRaw) || !Number.isFinite(Number(lngRaw)) || Number(lngRaw) < -180 || Number(lngRaw) > 180) {
        errors.push('Longitude must be a number between -180 and 180.');
      }
      if (errors.length) return { payload: '', errors };
      return { payload: `geo:${Number(latRaw)},${Number(lngRaw)}`, errors };
    }
    default:
      return { payload: '', errors: [] };
  }
}

// --- Barcode validation ---------------------------------------------------

export function upcCheckDigit(elevenDigits) {
  const digits = [...elevenDigits].map(Number);
  const sum = digits.reduce((total, digit, index) => total + digit * (index % 2 === 0 ? 3 : 1), 0);
  return String((10 - (sum % 10)) % 10);
}

export function ean13CheckDigit(twelveDigits) {
  const digits = [...twelveDigits].map(Number);
  const sum = digits.reduce((total, digit, index) => total + digit * (index % 2 === 0 ? 1 : 3), 0);
  return String((10 - (sum % 10)) % 10);
}

// Returns { valid, normalized, message }. normalized is the full digit string
// a scanner will report, including the check digit.
export function validateBarcode(type, rawValue) {
  // Exact whitespace is payload data for QR and Code 128. Only the digit
  // symbologies (UPC/EAN) validate against a separately normalized value.
  const exact = String(rawValue ?? '');
  const value = type === 'upc' || type === 'ean13' ? clean(rawValue) : exact;
  if (type === 'upc') {
    if (!/^\d+$/.test(value)) return { valid: false, normalized: value, message: 'UPC-A uses digits only.' };
    if (value.length === 11) {
      return { valid: true, normalized: value + upcCheckDigit(value), message: '' };
    }
    if (value.length === 12) {
      const expected = upcCheckDigit(value.slice(0, 11));
      return value[11] === expected
        ? { valid: true, normalized: value, message: '' }
        : {
            valid: false,
            normalized: value,
            message: `UPC-A check digit should be ${expected}, not ${value[11]}.`,
          };
    }
    return { valid: false, normalized: value, message: 'Enter 11 digits, or 12 including the check digit.' };
  }
  if (type === 'ean13') {
    if (!/^\d+$/.test(value)) return { valid: false, normalized: value, message: 'EAN-13 uses digits only.' };
    if (value.length === 12) {
      return { valid: true, normalized: value + ean13CheckDigit(value), message: '' };
    }
    if (value.length === 13) {
      const expected = ean13CheckDigit(value.slice(0, 12));
      return value[12] === expected
        ? { valid: true, normalized: value, message: '' }
        : {
            valid: false,
            normalized: value,
            message: `EAN-13 check digit should be ${expected}, not ${value[12]}.`,
          };
    }
    return { valid: false, normalized: value, message: 'Enter 12 digits, or 13 including the check digit.' };
  }
  if (type === 'code128') {
    if (!value) return { valid: false, normalized: value, message: 'Add content to mint your code.' };
    if (/[^\x20-\x7e]/.test(value)) {
      return { valid: false, normalized: value, message: 'Code 128 here supports printable ASCII characters.' };
    }
    return { valid: true, normalized: value, message: '' };
  }
  if (!value) return { valid: false, normalized: value, message: 'Add content to mint your code.' };
  return { valid: true, normalized: value, message: '' };
}

// --- Contrast -------------------------------------------------------------

export function parseHexColor(value) {
  const match = /^#?([0-9a-f]{6})$/i.exec(clean(value));
  if (!match) return null;
  const int = parseInt(match[1], 16);
  return { r: (int >> 16) & 255, g: (int >> 8) & 255, b: int & 255 };
}

export function relativeLuminance({ r, g, b }) {
  const channel = (v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

// Ink must be darker than paper for reliable scanning. Returns the WCAG
// contrast ratio plus a verdict: 'blocked' (< 3:1 or inverted),
// 'warn' (3:1 to 4.5:1), or 'good' (>= 4.5:1).
export function assessContrast(fg, bg) {
  const ink = parseHexColor(fg);
  const paper = parseHexColor(bg);
  if (!ink || !paper) return { ratio: 0, verdict: 'blocked', message: 'Pick valid ink and paper colors.' };
  const inkLum = relativeLuminance(ink);
  const paperLum = relativeLuminance(paper);
  const ratio = (Math.max(inkLum, paperLum) + 0.05) / (Math.min(inkLum, paperLum) + 0.05);
  if (inkLum >= paperLum) {
    return {
      ratio,
      verdict: 'blocked',
      message: 'Ink must be darker than the paper. Inverted codes fail on many scanners.',
    };
  }
  if (ratio < 3) {
    return {
      ratio,
      verdict: 'blocked',
      message: `Contrast is ${ratio.toFixed(2)}:1. Scanners need at least 3:1; darken the ink or lighten the paper.`,
    };
  }
  if (ratio < 4.5) {
    return {
      ratio,
      verdict: 'warn',
      message: `Contrast is ${ratio.toFixed(2)}:1. It may scan, but 4.5:1 or higher is safer for print.`,
    };
  }
  return { ratio, verdict: 'good', message: `Contrast ${ratio.toFixed(2)}:1.` };
}

// --- Sensitive payloads ---------------------------------------------------
//
// A Wi-Fi payload is a credential. It must never reach persistent local
// state (draft, history, favorites, projects) or a backup export, no matter
// which content-bearing input carried it: the single-code text, a template
// password field, a pasted/imported batch list or CSV (quoted, multiline, or
// plain), or metadata derived from it (a project name/folder/label the user
// typed or that defaulted from the payload). Redaction is therefore deep:
// collect every secret in the entry first, then scrub the whole WIFI
// payload and every occurrence of each secret from every string and key.

// Semantic Wi-Fi payload recognition: WIFI: immediately followed by
// KEY:value; fields (T/S/P/H...), not ordinary prose mentioning "WiFi:".
// "WiFi: the lobby network is down" is text and must survive saving;
// "WIFI:T:WPA;S:Home;P:secret;;" (or a truncated copy of one) is a credential.
export function wifiSegments(value) {
  const text = String(value ?? '');
  const segments = [];
  for (const match of text.matchAll(/WIFI:/gi)) {
    let i = match.index + 5;
    // A quoted CSV field can carry a newline inside the payload; only
    // cross lines when a ;; terminator exists later, so a truncated copy
    // in a multiline draft does not swallow the lines after it.
    const crossesLines = text.slice(i).includes(';;');
    const fields = {};
    let valid = true;
    while (valid) {
      const key = /^([A-Za-z]):/.exec(text.slice(i));
      if (!key) { valid = false; break; }
      i += 2;
      let fieldValue = '';
      let terminated = false;
      while (i < text.length) {
        const char = text[i];
        if (char === '\\' && i + 1 < text.length) { fieldValue += text.slice(i, i + 2); i += 2; continue; }
        if (char === ';') { terminated = true; i += 1; break; }
        if (char === '\n' && !crossesLines) break;
        fieldValue += char; i += 1;
      }
      fields[key[1].toUpperCase()] = fieldValue;
      if (!terminated) break; // truncated payload copy, still a credential
      if (text[i] === ';') { i += 1; break; } // the ;; terminator
      if (!/^[A-Za-z]:/.test(text.slice(i))) break;
    }
    if (valid && Object.keys(fields).length) {
      segments.push({ start: match.index, end: i, fields });
    }
  }
  return segments;
}

export const isSensitivePayload = (value) => wifiSegments(value).length > 0;

const PASSWORD_KEY = /password/i;
const NEUTRAL_NAME = 'Untitled code';
const NEUTRAL_FOLDER = 'Unfiled';

// Remove each semantic WIFI payload segment. Ordinary text that merely
// mentions WiFi: is preserved exactly.
function scrubWifiSegments(value) {
  const segments = wifiSegments(value);
  if (!segments.length) return value;
  let out = '';
  let cursor = 0;
  for (const segment of segments) {
    if (segment.start < cursor) continue;
    out += value.slice(cursor, segment.start);
    cursor = segment.end;
  }
  return out + value.slice(cursor);
}

const unescapeWifi = (value) => value.replace(/\\(.)/g, '$1');

// Every clear secret an entry carries: password fields at any depth and the
// P: value of every WIFI payload in any string, in raw and unescaped form.
export function collectSensitiveValues(entry) {
  const secrets = new Set();
  const add = (value) => {
    if (typeof value !== 'string' || value === '') return;
    secrets.add(value);
    secrets.add(unescapeWifi(value));
    secrets.add(escapeWifi(value));
  };
  const walk = (value, key) => {
    if (typeof value === 'string') {
      if (key && PASSWORD_KEY.test(key)) add(value);
      // P: values only count inside a semantic WIFI payload segment, so
      // ordinary text mentioning WiFi: or containing ";P:" is untouched.
      for (const segment of wifiSegments(value)) {
        if (segment.fields.P) add(segment.fields.P);
      }
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((item) => walk(item, key));
      return;
    }
    if (value && typeof value === 'object') {
      for (const [childKey, child] of Object.entries(value)) walk(child, childKey);
    }
  };
  walk(entry, '');
  return [...secrets].filter(Boolean);
}

function scrubString(value, secrets) {
  let out = scrubWifiSegments(value);
  for (const secret of secrets) {
    if (secret.length >= 4) {
      // Case-insensitive: a label typed in different case still leaks it.
      out = out.replace(new RegExp(secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '');
    } else if (out.trim().toLowerCase() === secret.toLowerCase()) {
      // Very short secrets only scrub a whole-value match, so a password
      // like "x" cannot erase that letter from unrelated saved work.
      out = '';
    }
  }
  return out;
}

// Strip anything that must never be written to local storage or a backup.
// Nonsensitive content is preserved exactly, including whitespace; metadata
// left empty by scrubbing falls back to a neutral default.
export function redactForStorage(entry, knownSecrets = []) {
  // knownSecrets covers a secret the entry itself no longer carries, such
  // as a project name typed to match the current Wi-Fi password after the
  // payload text was cleared, or a legacy label in a different store.
  const secrets = [...new Set([
    ...collectSensitiveValues(entry),
    ...knownSecrets.flatMap((secret) => [secret, unescapeWifi(String(secret)), escapeWifi(String(secret))]),
  ])].filter(Boolean);
  const walk = (value, key) => {
    if (typeof value === 'string') {
      if (key && PASSWORD_KEY.test(key)) return '';
      const scrubbed = scrubString(value, secrets);
      if (scrubbed.trim() === '' && value.trim() !== '') {
        if (/^(name|title|label)$/i.test(key || '')) return NEUTRAL_NAME;
        if (/^folder$/i.test(key || '')) return NEUTRAL_FOLDER;
      }
      if (/^(name|title)$/i.test(key || '') && scrubbed.trim() === '') return NEUTRAL_NAME;
      if (/^folder$/i.test(key || '') && scrubbed.trim() === '') return NEUTRAL_FOLDER;
      return scrubbed;
    }
    if (Array.isArray(value)) return value.map((item) => walk(item, key));
    if (value && typeof value === 'object') {
      const copy = {};
      for (const [childKey, child] of Object.entries(value)) {
        copy[scrubString(childKey, secrets)] = walk(child, childKey);
      }
      return copy;
    }
    return value;
  };
  return walk(entry, '');
}

export function containsSensitive(entry) {
  let found = false;
  const walk = (value, key) => {
    if (found) return;
    if (typeof value === 'string') {
      if ((key && PASSWORD_KEY.test(key) && value !== '') || isSensitivePayload(value)) found = true;
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((item) => walk(item, key));
      return;
    }
    if (value && typeof value === 'object') {
      for (const [childKey, child] of Object.entries(value)) walk(child, childKey);
    }
  };
  walk(entry, '');
  return found;
}

// --- CSV ------------------------------------------------------------------

// RFC 4180 parser: quoted fields, embedded commas/newlines, doubled quotes,
// CRLF or LF rows, optional BOM.
export function parseCsv(text) {
  const source = String(text ?? '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  const pushField = () => {
    // Exact whitespace is payload data, quoted or not. Header matching
    // normalizes separately; field values are never trimmed here.
    row.push(field);
    field = '';
  };
  const pushRow = () => {
    pushField();
    rows.push(row);
    row = [];
  };
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    if (inQuotes) {
      if (char === '"') {
        if (source[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
    } else if (char === '"' && field === '') {
      inQuotes = true;
    } else if (char === ',') {
      pushField();
    } else if (char === '\n') {
      pushRow();
    } else if (char === '\r') {
      if (source[i + 1] === '\n') i += 1;
      pushRow();
    } else {
      field += char;
    }
  }
  if (field !== '' || row.length) pushRow();
  return rows.filter((cells) => cells.some((cell) => cell !== ''));
}

const PAYLOAD_HEADERS = ['payload', 'value', 'code', 'url', 'text', 'content', 'data', 'sku', 'id'];
const LABEL_HEADERS = ['label', 'name', 'title', 'description'];

// Interpret batch input. Plain one-per-line lists still work; CSV with a
// header row picks the payload column (and label column when present).
// Returns { items: [{payload, label}], total, accepted, overLimit, columns,
// payloadColumn, hasHeader } where items is capped at BATCH_LIMIT and
// overLimit counts rows that were NOT accepted, so nothing truncates silently.
export function parseBatchInput(text, { payloadColumn = null } = {}) {
  const rows = parseCsv(text);
  if (!rows.length) {
    return { items: [], total: 0, accepted: 0, overLimit: 0, columns: [], payloadColumn: 0, hasHeader: false };
  }
  const firstRow = rows[0].map((cell) => clean(cell).toLowerCase());
  const headerPayloadIndex = firstRow.findIndex((cell) => PAYLOAD_HEADERS.includes(cell));
  const hasHeader = headerPayloadIndex !== -1 || firstRow.some((cell) => LABEL_HEADERS.includes(cell));
  const columns = hasHeader ? rows[0].map((cell) => clean(cell)) : rows[0].map((_, i) => `Column ${i + 1}`);
  const chosenColumn =
    payloadColumn !== null && payloadColumn >= 0 && payloadColumn < columns.length
      ? payloadColumn
      : headerPayloadIndex !== -1
        ? headerPayloadIndex
        : 0;
  const labelIndex = hasHeader ? firstRow.findIndex((cell) => LABEL_HEADERS.includes(cell)) : -1;
  const dataRows = hasHeader ? rows.slice(1) : rows;
  const all = dataRows
    .map((cells) => ({
      payload: cells[chosenColumn] ?? '',
      label: labelIndex !== -1 ? (cells[labelIndex] ?? '') : '',
    }))
    .filter((item) => item.payload !== '');
  const items = all.slice(0, BATCH_LIMIT);
  return {
    items,
    total: all.length,
    accepted: items.length,
    overLimit: all.length - items.length,
    columns,
    payloadColumn: chosenColumn,
    hasHeader,
  };
}

// --- Serial batches -------------------------------------------------------

export function buildSerialItems({ prefix = '', start = 1, count = 10, pad = 3, suffix = '' } = {}) {
  const total = Math.max(0, Math.min(BATCH_LIMIT, Math.floor(Number(count) || 0)));
  const first = Math.floor(Number(start) || 0);
  const width = Math.max(0, Math.min(12, Math.floor(Number(pad) || 0)));
  return Array.from({ length: total }, (_, index) => {
    const number = String(first + index).padStart(width, '0');
    const payload = `${prefix}${number}${suffix}`;
    return { payload, label: payload };
  });
}

// --- Filenames ------------------------------------------------------------

export function shortHash(value) {
  let hash = 0x811c9dc5;
  for (const char of String(value)) {
    hash ^= char.codePointAt(0);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0').slice(0, 6);
}

// Deterministic, collision-resistant batch filenames:
// 001-label-or-payload-slug-a1b2c3.png
export function batchFilename(item, index, extension = 'png', knownSecrets = []) {
  // A filename is metadata: a Wi-Fi payload, or a label/payload carrying
  // any secret from anywhere in the batch (another row included, any
  // case, escaped or not), must never slugify into one.
  const secrets = [...new Set([
    ...collectSensitiveValues(item),
    ...knownSecrets.flatMap((secret) => [String(secret), unescapeWifi(String(secret)), escapeWifi(String(secret))]),
  ])].filter((secret) => secret.length >= 4);
  const carries = (value) => {
    const text = String(value ?? '');
    return isSensitivePayload(text)
      || secrets.some((secret) => text.toLowerCase().includes(secret.toLowerCase()));
  };
  if (carries(item.payload) || carries(item.label)) {
    return `${String(index + 1).padStart(3, '0')}-wifi-code-${shortHash(item.payload)}.${extension}`;
  }
  const base = clean(item.label || item.payload)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'code';
  return `${String(index + 1).padStart(3, '0')}-${base}-${shortHash(item.payload)}.${extension}`;
}

// Batch-wide export redaction for ZIP filenames + manifest.csv: secrets
// are collected from every row first, then scrubbed from every row's
// filename, label, and payload. A Wi-Fi payload itself is never written
// to the manifest; nonsensitive rows keep their exact label and payload.
export function redactBatchExport(items) {
  const secrets = collectSensitiveValues(items);
  return items.map((item, index) => {
    const label = scrubString(String(item.label ?? ''), secrets);
    const payload = isSensitivePayload(item.payload)
      ? '[redacted Wi-Fi payload]'
      : scrubString(String(item.payload ?? ''), secrets);
    return {
      ...item,
      filename: batchFilename(item, index, 'png', secrets),
      label,
      payload,
    };
  });
}

// --- Scanned payload inspection ------------------------------------------

const REDIRECT_HOSTS = new Set([
  'bit.ly', 'tinyurl.com', 't.co', 'goo.gl', 'ow.ly', 'buff.ly', 'rb.gy',
  'cutt.ly', 'shorturl.at', 'is.gd', 'v.gd', 'rebrand.ly', 'bl.ink',
  'qrco.de', 'qrtiger.com', 'qrcode-tiger.com', 'flowcode.com', 'uniqode.com',
  'qrcodechimp.com', 'me-qr.com', 'qr.io', 'scanova.io', 'hovercode.com',
]);

// Classify a scanned payload without opening anything. Redirect-dependent
// codes are flagged so the user sees the true destination host first.
export function inspectPayload(rawValue) {
  const exact = String(rawValue ?? '');
  const value = clean(rawValue);
  if (wifiSegments(value).some((segment) => segment.start === 0)) {
    const ssid = /S:((?:\\.|[^;])*)/i.exec(value)?.[1]?.replace(/\\(.)/g, '$1') || '';
    return {
      kind: 'wifi',
      label: 'Wi-Fi network',
      summary: ssid ? `Network "${ssid}"` : 'Wi-Fi credentials',
      warning: 'This code contains a Wi-Fi password. Only join networks you trust.',
      openUrl: null,
      redirectDependent: false,
    };
  }
  if (/^BEGIN:VCARD/i.test(value)) {
    return { kind: 'contact', label: 'Contact card', summary: 'vCard contact', warning: '', openUrl: null, redirectDependent: false };
  }
  if (/BEGIN:VEVENT/i.test(value)) {
    return { kind: 'event', label: 'Calendar event', summary: 'Calendar event', warning: '', openUrl: null, redirectDependent: false };
  }
  if (/^mailto:/i.test(value)) {
    return { kind: 'email', label: 'Email', summary: value.replace(/^mailto:/i, '').split('?')[0], warning: '', openUrl: value, redirectDependent: false };
  }
  if (/^sms:/i.test(value)) {
    return { kind: 'sms', label: 'Text message', summary: value.replace(/^sms:/i, '').split('?')[0], warning: '', openUrl: value, redirectDependent: false };
  }
  if (/^tel:/i.test(value)) {
    return { kind: 'phone', label: 'Phone number', summary: value.replace(/^tel:/i, ''), warning: '', openUrl: value, redirectDependent: false };
  }
  if (/^geo:/i.test(value)) {
    return { kind: 'geo', label: 'Location', summary: value.replace(/^geo:/i, ''), warning: '', openUrl: null, redirectDependent: false };
  }
  let url = null;
  try {
    url = new URL(value);
  } catch {
    url = null;
  }
  if (url && ['http:', 'https:'].includes(url.protocol)) {
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    const redirectDependent = REDIRECT_HOSTS.has(host);
    return {
      kind: 'url',
      label: redirectDependent ? 'Redirect link' : 'Website',
      summary: url.href,
      host: url.hostname,
      warning: redirectDependent
        ? `This code points at ${url.hostname}, a redirect service. The final destination can change or stop working if that service or subscription ends.`
        : '',
      openUrl: url.href,
      redirectDependent,
    };
  }
  if (url && url.protocol !== 'http:' && url.protocol !== 'https:') {
    return {
      kind: 'uri',
      label: `${url.protocol.replace(':', '').toUpperCase()} link`,
      summary: exact,
      warning: 'This code uses an app-specific link scheme. QRix will not open it for you.',
      openUrl: null,
      redirectDependent: false,
    };
  }
  return { kind: 'text', label: 'Text', summary: exact, warning: '', openUrl: null, redirectDependent: false };
}

// --- Label sheets ---------------------------------------------------------

export const LABEL_SHEETS = [
  { id: 'plain', name: 'Plain sheet', columns: 3, rows: 4, labelWidthIn: 2.5, labelHeightIn: 2.5, pageWidthIn: 8.5, pageHeightIn: 11, marginTopIn: 0.5, marginLeftIn: 0.5, gapXIn: 0, gapYIn: 0 },
  { id: 'avery-5160', name: 'Avery 5160 (30-up, 1" x 2-5/8")', columns: 3, rows: 10, labelWidthIn: 2.625, labelHeightIn: 1, pageWidthIn: 8.5, pageHeightIn: 11, marginTopIn: 0.5, marginLeftIn: 0.1875, gapXIn: 0.125, gapYIn: 0 },
  { id: 'avery-5163', name: 'Avery 5163 (10-up, 2" x 4")', columns: 2, rows: 5, labelWidthIn: 4, labelHeightIn: 2, pageWidthIn: 8.5, pageHeightIn: 11, marginTopIn: 0.5, marginLeftIn: 0.15625, gapXIn: 0.1875, gapYIn: 0 },
  { id: 'avery-5164', name: 'Avery 5164 (6-up, 3-1/3" x 4")', columns: 2, rows: 3, labelWidthIn: 4, labelHeightIn: 3.333, pageWidthIn: 8.5, pageHeightIn: 11, marginTopIn: 0.5, marginLeftIn: 0.15625, gapXIn: 0.1875, gapYIn: 0 },
  { id: 'avery-22806', name: 'Avery 22806 (12-up, 2" square)', columns: 3, rows: 4, labelWidthIn: 2, labelHeightIn: 2, pageWidthIn: 8.5, pageHeightIn: 11, marginTopIn: 0.75, marginLeftIn: 0.75, gapXIn: 0.5, gapYIn: 0.5 },
];
