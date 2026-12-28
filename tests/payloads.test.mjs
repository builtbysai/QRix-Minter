import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assessContrast,
  batchFilename,
  buildSerialItems,
  buildTemplate,
  containsSensitive,
  inspectPayload,
  parseBatchInput,
  parseCsv,
  isSensitivePayload,
  redactBatchExport,
  redactForStorage,
  validateBarcode,
} from '../src/lib/payloads.js';
import { integerRenderSize, qrToEps, qrToPdf, qrToSvg } from '../src/lib/qr.js';

test('wifi template escapes delimiters', () => {
  const { payload, errors } = buildTemplate('wifi', {
    Network: 'Home;Net\\5G',
    Password: 'p@ss;word:with\\chars,"x"',
    Security: 'WPA',
  });
  assert.deepEqual(errors, []);
  assert.equal(payload, 'WIFI:T:WPA;S:Home\\;Net\\\\5G;P:p@ss\\;word\\:with\\\\chars\\,\\"x\\";;');
});

test('wifi open network omits password and validates WPA length', () => {
  assert.equal(
    buildTemplate('wifi', { Network: 'Cafe', Password: 'ignored', Security: 'nopass' }).payload,
    'WIFI:T:nopass;S:Cafe;;',
  );
  const short = buildTemplate('wifi', { Network: 'Home', Password: 'short', Security: 'WPA' });
  assert.match(short.errors.join(' '), /8 to 63/);
});

test('vcard escapes commas, semicolons, and newlines with CRLF', () => {
  const { payload } = buildTemplate('contact', {
    Name: 'Doe; Jane, Dr.',
    Company: 'Acme\nLabs',
    Phone: '+1 555 010 2030',
    Email: 'jane@example.com',
  });
  assert.ok(payload.includes('FN:Doe\\; Jane\\, Dr.'));
  assert.ok(payload.includes('ORG:Acme\\nLabs'));
  assert.ok(payload.includes('\r\n'));
  assert.ok(!/(?<!\r)\n/.test(payload.replace(/\\n/g, '')));
});

test('calendar template wraps VEVENT in VCALENDAR and validates order', () => {
  const ok = buildTemplate('event', {
    Title: 'Launch; party',
    Start: '2026-12-31T19:00',
    End: '2026-12-31T21:30',
    Location: 'Hall, Room 2',
  });
  assert.deepEqual(ok.errors, []);
  assert.ok(ok.payload.startsWith('BEGIN:VCALENDAR'));
  assert.ok(ok.payload.includes('DTSTART:20261231T190000'));
  assert.ok(ok.payload.includes('SUMMARY:Launch\\; party'));
  assert.ok(ok.payload.includes('LOCATION:Hall\\, Room 2'));
  const bad = buildTemplate('event', { Title: 'X', Start: '2026-12-31T21:00', End: '2026-12-31T19:00' });
  assert.match(bad.errors.join(' '), /end must be after/);
});

test('uri templates validate and encode', () => {
  assert.equal(buildTemplate('url', { URL: 'example.com/menu' }).payload, 'https://example.com/menu');
  assert.match(buildTemplate('url', { URL: 'javascript:alert(1)' }).errors.join(' '), /http/);
  assert.equal(
    buildTemplate('email', { Email: 'a@example.com', Subject: 'Hi there', Message: 'Line 1\nLine 2' }).payload,
    'mailto:a@example.com?subject=Hi+there&body=Line+1%0ALine+2',
  );
  assert.equal(buildTemplate('sms', { Phone: '+1 (555) 010-2030', Message: 'on my way' }).payload, 'sms:+15550102030?body=on%20my%20way');
  assert.match(buildTemplate('geo', { Latitude: '91', Longitude: '0' }).errors.join(' '), /Latitude/);
  assert.equal(buildTemplate('geo', { Latitude: '39.95', Longitude: '-75.16' }).payload, 'geo:39.95,-75.16');
});

test('upc and ean check digits validate and recover', () => {
  assert.equal(validateBarcode('upc', '036000291453').valid, false);
  assert.match(validateBarcode('upc', '036000291453').message, /should be 2/);
  assert.equal(validateBarcode('upc', '036000291452').valid, true);
  assert.equal(validateBarcode('upc', '03600029145').normalized, '036000291452');
  assert.equal(validateBarcode('ean13', '5901234123457').valid, true);
  assert.equal(validateBarcode('ean13', '590123412345').normalized, '5901234123457');
  assert.equal(validateBarcode('ean13', '5901234123450').valid, false);
  assert.equal(validateBarcode('code128', 'SKU-001').valid, true);
});

test('contrast blocks equal and inverted colors, warns in between', () => {
  assert.equal(assessContrast('#ffffff', '#ffffff').verdict, 'blocked');
  assert.equal(assessContrast('#ffffff', '#111318').verdict, 'blocked');
  assert.equal(assessContrast('#111318', '#ffffff').verdict, 'good');
  const mid = assessContrast('#8a8a8a', '#ffffff');
  assert.ok(mid.ratio > 3 && mid.ratio < 4.5, `ratio ${mid.ratio}`);
  assert.equal(mid.verdict, 'warn');
});

test('sensitive wifi payloads are redacted from storage shapes', () => {
  const entry = { text: 'WIFI:T:WPA;S:Home;P:secret;;', fields: { Network: 'Home', Password: 'secret' } };
  assert.equal(containsSensitive(entry), true);
  const redacted = redactForStorage(entry);
  assert.equal(redacted.text, '');
  assert.equal(redacted.fields.Password, '');
  assert.equal(redacted.fields.Network, 'Home');
});

test('csv parser handles quoted multiline fields and doubled quotes', () => {
  const rows = parseCsv('label,payload\n"Line one\nLine two","https://example.com/a,b"\n"He said ""hi""",SKU-002\n');
  assert.deepEqual(rows, [
    ['label', 'payload'],
    ['Line one\nLine two', 'https://example.com/a,b'],
    ['He said "hi"', 'SKU-002'],
  ]);
});

test('batch input picks payload column and reports the limit honestly', () => {
  const parsed = parseBatchInput('name,url,notes\nA,https://a.example,x\nB,https://b.example,y\n');
  assert.equal(parsed.hasHeader, true);
  assert.deepEqual(parsed.items, [
    { payload: 'https://a.example', label: 'A' },
    { payload: 'https://b.example', label: 'B' },
  ]);
  const big = parseBatchInput(Array.from({ length: 520 }, (_, i) => `SKU-${i}`).join('\n'));
  assert.equal(big.total, 520);
  assert.equal(big.accepted, 500);
  assert.equal(big.overLimit, 20);
  const plain = parseBatchInput('https://a.example\nSKU-001\n');
  assert.equal(plain.items.length, 2);
  assert.equal(plain.hasHeader, false);
});

test('serial items and deterministic filenames', () => {
  assert.deepEqual(buildSerialItems({ prefix: 'BIN-', start: 7, count: 3, pad: 3, suffix: '-A' }).map((i) => i.payload), [
    'BIN-007-A',
    'BIN-008-A',
    'BIN-009-A',
  ]);
  const name = batchFilename({ payload: 'https://example.com/x', label: 'Front Door!' }, 0);
  assert.match(name, /^001-front-door-[0-9a-f]{6}\.png$/);
  assert.equal(name, batchFilename({ payload: 'https://example.com/x', label: 'Front Door!' }, 0));
  assert.notEqual(name, batchFilename({ payload: 'https://example.com/y', label: 'Front Door!' }, 0));
});

test('scan inspection flags redirect services and never auto-opens', () => {
  const redirect = inspectPayload('https://bit.ly/3abcXYZ');
  assert.equal(redirect.redirectDependent, true);
  assert.match(redirect.warning, /redirect service/);
  const direct = inspectPayload('https://builtbysai.com/QRix-Minter/');
  assert.equal(direct.redirectDependent, false);
  assert.equal(direct.openUrl, 'https://builtbysai.com/QRix-Minter/');
  assert.equal(inspectPayload('javascript:alert(1)').openUrl, null);
  assert.equal(inspectPayload('WIFI:T:WPA;S:Home\\;Net;P:x;;').summary, 'Network "Home;Net"');
});

test('integer render size is an exact module multiple', () => {
  const { total, scale, pixels } = integerRenderSize(420, 21);
  assert.equal(total, 29);
  assert.equal(pixels, total * scale);
  assert.ok(Math.abs(pixels - 420) <= total);
});

test('svg export embeds the logo and pdf/eps are vector documents', () => {
  const logo = 'data:image/png;base64,iVBORw0KGgo=';
  const svg = qrToSvg('https://example.com', { logo, logoSize: 18 });
  assert.ok(svg.includes('<image'));
  assert.ok(svg.includes(logo));
  const pdf = qrToPdf('https://example.com', {});
  assert.ok(pdf.startsWith('%PDF-1.4'));
  assert.ok(pdf.includes('/MediaBox'));
  const eps = qrToEps('https://example.com', {});
  assert.ok(eps.startsWith('%!PS-Adobe-3.0 EPSF-3.0'));
  assert.ok(eps.includes('rectfill'));
});

const SECRET = 'QA_SYNTHETIC';
const WIFI_PAYLOAD = `WIFI:T:WPA;S:TEST;P:${SECRET};;`;

test('batch draft redaction removes wifi rows and keeps nonsensitive rows', () => {
  const draft = {
    text: 'SKU-KEEP',
    batch: `SKU-KEEP\n${WIFI_PAYLOAD}\nSKU-AFTER`,
    fields: {},
  };
  const redacted = redactForStorage(draft);
  assert.ok(!JSON.stringify(redacted).includes(SECRET));
  assert.ok(!JSON.stringify(redacted).includes('WIFI:'));
  assert.ok(redacted.batch.includes('SKU-KEEP'));
  assert.ok(redacted.batch.includes('SKU-AFTER'));
  assert.equal(redacted.text, 'SKU-KEEP');
});

test('quoted and multiline csv batch secrets are redacted, labels included', () => {
  const batch = [
    'label,payload',
    `"${SECRET}","${WIFI_PAYLOAD}"`,
    `"multi\nline","WIFI:T:WPA;S:X;P:${SECRET}\ncontinued;;"`,
    'Front door,SKU-002',
  ].join('\n');
  const redacted = redactForStorage({ batch });
  assert.ok(!JSON.stringify(redacted).includes(SECRET));
  assert.ok(!JSON.stringify(redacted).includes('continued'));
  assert.ok(!JSON.stringify(redacted).includes('WIFI:'));
  assert.ok(redacted.batch.includes('Front door,SKU-002'));
});

test('project name and folder never carry the secret, explicit or derived', () => {
  const derived = redactForStorage({
    id: '1', name: WIFI_PAYLOAD.slice(0, 42), folder: 'Unfiled', text: '', fields: {},
  });
  assert.equal(derived.name, 'Untitled code');
  const explicit = redactForStorage({
    id: '2', name: SECRET, folder: SECRET, text: WIFI_PAYLOAD,
    fields: { Network: 'TEST', Password: SECRET },
  });
  assert.equal(explicit.name, 'Untitled code');
  assert.equal(explicit.folder, 'Unfiled');
  assert.equal(explicit.text, '');
  assert.equal(explicit.fields.Password, '');
  assert.ok(!JSON.stringify(explicit).includes(SECRET));
  const kept = redactForStorage({ id: '3', name: 'Front door', folder: 'Home', text: 'SKU-001', fields: {} });
  assert.deepEqual(kept, { id: '3', name: 'Front door', folder: 'Home', text: 'SKU-001', fields: {} });
});

test('whole backup shape contains no clear secret anywhere', () => {
  const backup = {
    app: 'QRix Minter',
    projects: [
      { id: 'a', name: WIFI_PAYLOAD, folder: SECRET, text: WIFI_PAYLOAD, fields: { Password: SECRET } },
      { id: 'b', name: 'Keep me', folder: 'Home', text: 'SKU-KEEP', fields: {} },
    ],
    favorites: [{ id: 'c', text: WIFI_PAYLOAD, type: 'qr' }],
    history: [{ id: 'd', text: 'SKU-HIST', type: 'qr', label: SECRET }],
    draft: { batch: WIFI_PAYLOAD, text: WIFI_PAYLOAD },
  };
  const redacted = redactForStorage(backup);
  const serialized = JSON.stringify(redacted);
  assert.ok(!serialized.includes(SECRET), serialized);
  assert.ok(!serialized.includes('WIFI:'), serialized);
  assert.equal(redacted.projects[1].name, 'Keep me');
  assert.equal(redacted.history[0].text, 'SKU-HIST');
  assert.equal(containsSensitive(backup), true);
  assert.equal(containsSensitive(redacted), false);
});

test('escaped wifi password forms are scrubbed from metadata', () => {
  const entry = {
    name: 'synthetic\\;secret\\\\pw',
    text: 'WIFI:T:WPA;S:Home;P:synthetic\\;secret\\\\pw;;',
    fields: { Password: 'synthetic;secret\\pw' },
  };
  const redacted = redactForStorage(entry);
  assert.ok(!JSON.stringify(redacted).includes('synthetic'));
  assert.equal(redacted.name, 'Untitled code');
});

test('batch filename never slugifies a wifi secret', () => {
  const name = batchFilename({ payload: WIFI_PAYLOAD, label: SECRET }, 0);
  assert.match(name, /^001-wifi-code-[0-9a-f]{6}\.png$/);
  assert.ok(!name.toLowerCase().includes('qa_synthetic'));
  assert.ok(!name.toLowerCase().includes('qa-synthetic'));
});

test('exact whitespace survives batch, csv, barcode validation, and scan inspection', () => {
  assert.deepEqual(parseBatchInput('  x  \nSKU-002').items[0], { payload: '  x  ', label: '' });
  assert.deepEqual(parseCsv('label,payload\n  A  ,  x  '), [['label', 'payload'], ['  A  ', '  x  ']]);
  assert.equal(parseBatchInput('label,payload\n  A  ,  x  ').items[0].payload, '  x  ');
  assert.equal(validateBarcode('qr', '  x  ').normalized, '  x  ');
  assert.equal(validateBarcode('code128', '  x  ').valid, true);
  assert.equal(validateBarcode('code128', '  x  ').normalized, '  x  ');
  assert.equal(validateBarcode('qr', '   ').valid, true);
  assert.equal(validateBarcode('qr', '').valid, false);
  assert.equal(inspectPayload('  x  ').summary, '  x  ');
  // Digit symbologies still validate against a normalized representation.
  assert.equal(validateBarcode('upc', ' 03600029145 ').normalized, '036000291452');
});

test('geo requires both coordinates and rejects malformed values', () => {
  const blankLat = buildTemplate('geo', { Latitude: '', Longitude: '40' });
  assert.equal(blankLat.payload, '');
  assert.match(blankLat.errors.join(' '), /Latitude is required/);
  const blankLng = buildTemplate('geo', { Latitude: '40', Longitude: ' ' });
  assert.equal(blankLng.payload, '');
  assert.match(blankLng.errors.join(' '), /Longitude is required/);
  for (const bad of ['abc', '12abc', 'NaN', 'Infinity', '0x10', '91', '-90.1']) {
    const result = buildTemplate('geo', { Latitude: bad, Longitude: '0' });
    assert.equal(result.payload, '', bad);
    assert.match(result.errors.join(' '), /Latitude/);
  }
  assert.match(buildTemplate('geo', { Latitude: '0', Longitude: '181' }).errors.join(' '), /Longitude/);
  assert.equal(buildTemplate('geo', { Latitude: '0', Longitude: '40' }).payload, 'geo:0,40');
  assert.deepEqual(buildTemplate('geo', { Latitude: '', Longitude: '' }), { payload: '', errors: [] });
});

test('known secrets scrub metadata in entries that no longer carry the payload', () => {
  const project = redactForStorage(
    { id: 'x', name: SECRET, folder: SECRET, text: '', fields: {} },
    [SECRET],
  );
  assert.equal(project.name, 'Untitled code');
  assert.equal(project.folder, 'Unfiled');
  const favorites = redactForStorage([{ id: 'f', text: 'SKU-FAV', label: SECRET }], [SECRET]);
  assert.ok(!JSON.stringify(favorites).includes(SECRET));
  assert.equal(favorites[0].text, 'SKU-FAV');
});

test('ordinary text mentioning WiFi: is not a credential and survives storage', () => {
  const prose = 'WiFi: the lobby network is down; ask at the desk';
  assert.equal(isSensitivePayload(prose), false);
  assert.equal(isSensitivePayload('WiFi: password is on the card'), false);
  const kept = redactForStorage({
    name: prose, folder: 'Home', text: prose, label: prose,
    history: [{ text: prose }], backup: { projects: [{ name: prose, text: prose }] },
  });
  assert.equal(JSON.stringify(kept).includes(prose), true);
  assert.equal(kept.text, prose);
  // Semantic payloads, any case, truncated or escaped, still redact.
  for (const payload of [
    'WIFI:T:WPA;S:Home;P:Hunter2;;',
    'wifi:t:wpa;s:Home;p:Hunter2;;',
    'WIFI:P:Hunter2',
    'prefix WIFI:T:WPA;S:Home;P:Hun\\;ter2;; suffix',
  ]) {
    assert.equal(isSensitivePayload(payload), true, payload);
    assert.equal(/hunter2/i.test(JSON.stringify(redactForStorage({ text: payload, name: payload }))), false, payload);
  }
});

test('batch export redacts secrets across rows in filenames and manifest', () => {
  const rows = redactBatchExport([
    { payload: 'WIFI:T:WPA;S:Home;P:Hunter2;;', label: 'home' },
    { payload: 'https://example.com/sign', label: 'hunter2 sign' },
    { payload: 'HUNTER2', label: 'plain' },
    { payload: 'https://example.com/ok', label: 'Front door' },
    { payload: 'WIFI:T:WPA;S:Cafe;P:p\\;ss word;;', label: 'cafe' },
    { payload: 'https://example.com/x', label: 'p;ss word here' },
  ]);
  const whole = JSON.stringify(rows);
  assert.equal(/hunter2/i.test(whole), false);
  assert.equal(whole.includes('p;ss word'), false);
  assert.equal(whole.includes('p\\;ss'), false);
  assert.equal(rows[0].payload, '[redacted Wi-Fi payload]');
  assert.equal(rows[3].label, 'Front door');
  assert.equal(rows[3].payload, 'https://example.com/ok');
  assert.match(rows[1].filename, /^002-wifi-code-[0-9a-f]{6}\.png$/);
  assert.match(rows[3].filename, /^004-front-door-[0-9a-f]{6}\.png$/);
});
