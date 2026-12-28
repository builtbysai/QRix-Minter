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
