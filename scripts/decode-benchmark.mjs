// Decode benchmark: renders QR matrices to pixels exactly as the studio
// does (integer module scale, 4-module quiet zone) and reads them back with
// the production decoder (jsQR + multi-scale ZXing). Also reports what
// ZXing alone at native size would have done, which is the fallback Fox
// audited. Run: npm run benchmark:decode
import { writeFileSync } from 'node:fs';
import {
  BarcodeFormat,
  BinaryBitmap,
  DecodeHintType,
  HybridBinarizer,
  MultiFormatReader,
  RGBLuminanceSource,
} from '@zxing/library';
import { decodeRgba } from '../src/lib/decode.js';
import { createQrMatrix, QUIET_ZONE_MODULES } from '../src/lib/qr.js';
import { parseHexColor } from '../src/lib/payloads.js';

function renderRgba(payload, { scale = 10, fg = '#111318', bg = '#ffffff', ec = 'H', logoPercent = 0 } = {}) {
  const matrix = createQrMatrix(payload, ec);
  const total = matrix.size + QUIET_ZONE_MODULES * 2;
  const size = total * scale;
  const rgba = new Uint8ClampedArray(size * size * 4);
  const ink = parseHexColor(fg);
  const paper = parseHexColor(bg);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const moduleX = Math.floor(x / scale) - QUIET_ZONE_MODULES;
      const moduleY = Math.floor(y / scale) - QUIET_ZONE_MODULES;
      const dark =
        moduleX >= 0 && moduleY >= 0 && moduleX < matrix.size && moduleY < matrix.size
          ? matrix.data[moduleY * matrix.size + moduleX]
          : 0;
      const color = dark ? ink : paper;
      const offset = (y * size + x) * 4;
      rgba[offset] = color.r;
      rgba[offset + 1] = color.g;
      rgba[offset + 2] = color.b;
      rgba[offset + 3] = 255;
    }
  }
  if (logoPercent > 0) {
    const side = Math.round((size * logoPercent) / 100);
    const origin = Math.round((size - side) / 2);
    for (let y = origin; y < origin + side; y += 1) {
      for (let x = origin; x < origin + side; x += 1) {
        const offset = (y * size + x) * 4;
        rgba[offset] = 255;
        rgba[offset + 1] = 91;
        rgba[offset + 2] = 53;
        rgba[offset + 3] = 255;
      }
    }
  }
  return { rgba, width: size, height: size, modules: matrix.size };
}

function rotate90(rgba, width, height, turns) {
  let current = { rgba, width, height };
  for (let turn = 0; turn < turns; turn += 1) {
    const next = new Uint8ClampedArray(current.rgba.length);
    for (let y = 0; y < current.height; y += 1) {
      for (let x = 0; x < current.width; x += 1) {
        const from = (y * current.width + x) * 4;
        const to = (x * current.height + (current.height - 1 - y)) * 4;
        next.set(current.rgba.subarray(from, from + 4), to);
      }
    }
    current = { rgba: next, width: current.height, height: current.width };
  }
  return current;
}

function zxingNativeOnly(rgba, width, height) {
  const luminance = new Uint8ClampedArray(width * height);
  for (let i = 0; i < luminance.length; i += 1) {
    const offset = i * 4;
    luminance[i] = (rgba[offset] * 299 + rgba[offset + 1] * 587 + rgba[offset + 2] * 114) / 1000;
  }
  const reader = new MultiFormatReader();
  const hints = new Map();
  hints.set(DecodeHintType.POSSIBLE_FORMATS, [BarcodeFormat.QR_CODE]);
  hints.set(DecodeHintType.TRY_HARDER, true);
  reader.setHints(hints);
  try {
    const bitmap = new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(luminance, width, height)));
    return reader.decode(bitmap).getText();
  } catch {
    return null;
  }
}

const payloads = [
  'SKU-001',
  'A',
  'https://builtbysai.com/QRix-Minter/',
  'WIFI:T:WPA;S:Home\\;Net;P:synthetic-pass;;',
  'BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Jane Doe\r\nEND:VCARD',
  'https://example.com/a/fairly/long/path?campaign=spring&source=poster&medium=print',
  'BIN-0042-A',
  'geo:39.9526,-75.1652',
];

const cases = [];
for (const payload of payloads) {
  for (const scale of [4, 8, 14]) {
    cases.push({ name: `payload scale ${scale}`, payload, render: { scale } });
  }
  cases.push({ name: 'rotation 90', payload, render: { scale: 10 }, rotate: 1 });
  cases.push({ name: 'rotation 180', payload, render: { scale: 10 }, rotate: 2 });
  cases.push({ name: 'rotation 270', payload, render: { scale: 10 }, rotate: 3 });
  cases.push({ name: 'ocean contrast', payload, render: { scale: 10, fg: '#075985', bg: '#f0f9ff' } });
  cases.push({ name: 'low contrast 3.5:1', payload, render: { scale: 10, fg: '#8a8a8a', bg: '#ffffff' } });
  cases.push({ name: 'logo 18%', payload, render: { scale: 12, logoPercent: 18 } });
  cases.push({ name: 'ec L', payload, render: { scale: 10, ec: 'L' } });
}

let productionPass = 0;
let zxingNativePass = 0;
const failures = [];
const started = Date.now();
for (const testCase of cases) {
  const rendered = renderRgba(testCase.payload, testCase.render);
  const image = testCase.rotate
    ? rotate90(rendered.rgba, rendered.width, rendered.height, testCase.rotate)
    : rendered;
  const decoded = decodeRgba(image.rgba, image.width, image.height);
  const native = zxingNativeOnly(image.rgba, image.width, image.height);
  const ok = decoded?.text === testCase.payload;
  if (ok) productionPass += 1;
  else failures.push({ ...testCase, render: undefined, decoded: decoded?.text ?? null });
  if (native === testCase.payload) zxingNativePass += 1;
}
const elapsedMs = Date.now() - started;
const report = {
  generatedAt: new Date().toISOString(),
  cases: cases.length,
  productionDecoder: { passed: productionPass, failed: cases.length - productionPass },
  zxingNativeSizeOnly: { passed: zxingNativePass, failed: cases.length - zxingNativePass },
  elapsedMs,
  failures,
};
console.log(JSON.stringify(report, null, 2));
if (process.argv.includes('--write')) {
  writeFileSync(new URL('../docs/decode-benchmark.json', import.meta.url), `${JSON.stringify(report, null, 2)}\n`);
}
if (productionPass !== cases.length) process.exitCode = 1;
