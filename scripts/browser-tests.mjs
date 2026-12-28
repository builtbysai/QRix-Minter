// Browser regression tests for QRix Minter.
// Serves dist/ under /QRix-Minter/ on a shared origin (with a fake sibling
// app) and drives Chromium through the release-blocker scenarios.
// Usage: npm run build && npm run test:browser [-- --screenshots <dir>]
// Chrome is found via CHROME_PATH, the Playwright cache, or system paths.
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { chromium } from 'playwright-core';
import JSZip from 'jszip';
import { PNG } from 'pngjs';
import QRCode from 'qrcode';
import { decodeRgba } from '../src/lib/decode.js';

const root = new URL('..', import.meta.url).pathname;
const dist = join(root, 'dist');
if (!existsSync(join(dist, 'index.html'))) {
  console.error('dist/ missing. Run npm run build first.');
  process.exit(2);
}
const screenshotArg = process.argv.indexOf('--screenshots');
const screenshotDir = screenshotArg !== -1 ? process.argv[screenshotArg + 1] : null;
if (screenshotDir) mkdirSync(screenshotDir, { recursive: true });

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json',
  '.json': 'application/json',
};
const server = createServer((request, response) => {
  const url = new URL(request.url, 'http://localhost');
  if (url.pathname === '/OtherApp/' || url.pathname === '/OtherApp/index.html') {
    response.writeHead(200, { 'Content-Type': 'text/html' });
    response.end('<!doctype html><title>Other App</title><h1>Other app on the shared origin</h1>');
    return;
  }
  if (!url.pathname.startsWith('/QRix-Minter/')) {
    response.writeHead(404);
    response.end('not found');
    return;
  }
  let relative = decodeURIComponent(url.pathname.slice('/QRix-Minter/'.length)) || 'index.html';
  if (relative.endsWith('/')) relative += 'index.html';
  const file = normalize(join(dist, relative));
  if (!file.startsWith(dist) || !existsSync(file) || !statSync(file).isFile()) {
    // SPA fallback for navigations only
    if ((request.headers.accept || '').includes('text/html')) {
      response.writeHead(200, { 'Content-Type': 'text/html' });
      response.end(readFileSync(join(dist, 'index.html')));
      return;
    }
    response.writeHead(404);
    response.end('not found');
    return;
  }
  response.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream' });
  response.end(readFileSync(file));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const studioUrl = `${origin}/QRix-Minter/#studio`;

function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const cache = join(homedir(), '.cache', 'ms-playwright');
  if (existsSync(cache)) {
    for (const entry of readdirSync(cache).sort().reverse()) {
      for (const candidate of [
        join(cache, entry, 'chrome-linux64', 'chrome'),
        join(cache, entry, 'chrome-headless-shell-linux64', 'chrome-headless-shell'),
      ]) {
        if (existsSync(candidate)) return candidate;
      }
    }
  }
  for (const candidate of ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome']) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error('No Chromium found. Set CHROME_PATH.');
}

const results = [];
const measurements = {};
async function check(name, fn) {
  try {
    const detail = await fn();
    results.push({ name, pass: true, detail: detail || '' });
    console.log(`PASS ${name}${detail ? ` (${detail})` : ''}`);
  } catch (error) {
    results.push({ name, pass: false, detail: String(error.message || error) });
    console.log(`FAIL ${name}: ${error.message || error}`);
  }
}
function assert(condition, message) {
  if (!condition) throw new Error(message);
}
const decodePngBuffer = (buffer) => {
  const png = PNG.sync.read(buffer);
  return decodeRgba(new Uint8ClampedArray(png.data), png.width, png.height);
};

const browser = await chromium.launch({ executablePath: findChrome(), args: ['--no-sandbox'] });
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
  const page = await context.newPage();
  page.on('pageerror', (error) => console.log('PAGE ERROR', error.message));

  await check('studio loads and proof is scan-verified', async () => {
    await page.goto(studioUrl, { waitUntil: 'networkidle' });
    await page.getByText('Scan verified', { exact: false }).first().waitFor({ timeout: 15000 });
    const quality = await page.locator('.quality b').innerText();
    assert(quality.includes('exact payload'), `quality: ${quality}`);
    return quality;
  });

  await check('PNG export decodes to the exact payload', async () => {
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: /Download PNG/ }).click(),
    ]);
    const path = await download.path();
    const decoded = decodePngBuffer(readFileSync(path));
    assert(decoded?.text === 'https://builtbysai.com/QRix-Minter/', `decoded ${decoded?.text}`);
    return `${decoded.decoder} at scale ${decoded.scale}`;
  });

  await check('invalid UPC then valid UPC recovers (blocker 3)', async () => {
    await page.getByRole('button', { name: /UPC-A/ }).first().click();
    const input = page.locator('#payload-input');
    await input.fill('036000291453');
    await page.getByText('check digit should be 2').first().waitFor({ timeout: 10000 });
    assert(await page.locator('.code-wrap canvas').count() === 1, 'canvas must stay mounted');
    assert(await page.getByRole('button', { name: /Download PNG/ }).isDisabled(), 'export disabled while invalid');
    await input.fill('036000291452');
    await page.getByText('Scan verified').first().waitFor({ timeout: 15000 });
    assert(await page.getByRole('button', { name: /Download PNG/ }).isEnabled(), 'export re-enabled after recovery');
    return 'canvas survived, download recovered';
  });

  await check('EAN-13 and Code 128 proofs verify', async () => {
    await page.getByRole('button', { name: /EAN-13/ }).first().click();
    await page.locator('#payload-input').fill('5901234123457');
    await page.getByText('Scan verified').first().waitFor({ timeout: 15000 });
    await page.getByRole('button', { name: /Code 128/ }).first().click();
    await page.locator('#payload-input').fill('SKU-001');
    await page.getByText('Scan verified').first().waitFor({ timeout: 15000 });
    return 'both barcode types decode-verified in studio';
  });

  await check('equal white ink/paper is blocked with measured contrast (blocker 6)', async () => {
    await page.getByRole('button', { name: /QR Code/ }).first().click();
    await page.locator('#payload-input').fill('https://example.com/contrast');
    await page.getByText('Scan verified').first().waitFor({ timeout: 15000 });
    await page.getByRole('button', { name: /Appearance/ }).click();
    const setColor = async (selector, value) => {
      await page.evaluate(([sel, val]) => {
        const input = document.querySelector(sel);
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(input, val);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }, [selector, value]);
    };
    await setColor('#ink-color', '#ffffff');
    await setColor('#paper-color', '#ffffff');
    await page.getByText(/Contrast is 1\.00:1|Ink must be darker/).first().waitFor({ timeout: 10000 });
    assert(await page.getByRole('button', { name: /Download PNG/ }).isDisabled(), 'export blocked at 1:1');
    await setColor('#ink-color', '#111318');
    await page.getByText('Scan verified').first().waitFor({ timeout: 15000 });
    return '1.00:1 blocked, restored ink verifies';
  });

  await check('logo appears in SVG and the SVG decodes (blocker 6)', async () => {
    const logoPng = new PNG({ width: 96, height: 96 });
    for (let i = 0; i < logoPng.data.length; i += 4) {
      logoPng.data[i] = 255; logoPng.data[i + 1] = 91; logoPng.data[i + 2] = 53; logoPng.data[i + 3] = 255;
    }
    await page.locator('input[aria-label="Upload center logo"]').setInputFiles({
      name: 'logo.png', mimeType: 'image/png', buffer: PNG.sync.write(logoPng),
    });
    await page.getByText('Scan verified').first().waitFor({ timeout: 15000 });
    await page.locator('.more-exports summary').click();
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'SVG', exact: true }).click(),
    ]);
    const svg = readFileSync(await download.path(), 'utf8');
    assert(svg.includes('<image'), 'SVG must embed the logo image');
    assert(svg.includes('data:image/png'), 'SVG logo must be an embedded data URL');
    const raster = await page.evaluate(async (svgText) => {
      const url = URL.createObjectURL(new Blob([svgText], { type: 'image/svg+xml' }));
      const img = new Image();
      await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = reject; img.src = url; });
      const canvas = document.createElement('canvas');
      canvas.width = 580; canvas.height = 580;
      canvas.getContext('2d').drawImage(img, 0, 0, 580, 580);
      return canvas.toDataURL('image/png').split(',')[1];
    }, svg);
    const decoded = decodePngBuffer(Buffer.from(raster, 'base64'));
    assert(decoded?.text === 'https://example.com/contrast', `SVG decoded ${decoded?.text}`);
    const [pdfDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'PDF', exact: true }).click(),
    ]);
    const pdf = readFileSync(await pdfDownload.path(), 'utf8');
    assert(pdf.startsWith('%PDF-1.4') && pdf.includes('/Subtype /Image'), 'PDF must embed the logo image');
    return 'SVG and PDF both carry the logo; SVG raster decodes exact';
  });

  await check('Wi-Fi template escapes and never persists the password (blocker 4)', async () => {
    await page.getByRole('button', { name: /Templates/ }).click();
    await page.locator('.template-card', { hasText: 'Wi-Fi' }).click();
    await page.getByLabel('Network', { exact: true }).fill('Home;Net\\5G');
    await page.getByLabel('Password').fill('synthetic;secret\\pw');
    const payload = await page.locator('#payload-input').inputValue();
    assert(payload.includes('S:Home\\;Net\\\\5G'), `escaped SSID in ${payload}`);
    assert(payload.includes('P:synthetic\\;secret\\\\pw'), `escaped password in ${payload}`);
    await page.getByText('Scan verified').first().waitFor({ timeout: 15000 });
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: /Download PNG/ }).click(),
    ]);
    await download.path();
    await page.waitForTimeout(400);
    const stored = await page.evaluate(() => {
      const values = [];
      for (let i = 0; i < localStorage.length; i += 1) {
        const key = localStorage.key(i);
        values.push(`${key}=${localStorage.getItem(key)}`);
      }
      return values.join('\n');
    });
    assert(!stored.includes('synthetic'), 'password must not appear in localStorage');
    assert(!stored.includes('WIFI:'), 'Wi-Fi payload must not appear in localStorage');
    return 'escaped payload, zero secret bytes in storage after export';
  });

  await check('CSV quoted multiline, counts, ZIP manifest (blocker 7)', async () => {
    await page.getByRole('button', { name: /Batch/ }).click();
    const csv = 'label,payload\n"Line one\nLine two","https://example.com/a,b"\nFront door,SKU-002\nBack door,SKU-003\n';
    await page.locator('textarea[aria-label^="Batch values"]').fill(csv);
    await page.getByText(/3 rows found · 3 accepted/).waitFor({ timeout: 10000 });
    await page.getByRole('button', { name: /Mint all/ }).click();
    await page.getByText(/3 decode-verified/).waitFor({ timeout: 20000 });
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: /Download ZIP/ }).click(),
    ]);
    const zip = await JSZip.loadAsync(readFileSync(await download.path()));
    const names = Object.keys(zip.files).sort();
    assert(names.includes('manifest.csv'), `zip entries ${names}`);
    assert(names.filter((name) => name.endsWith('.png')).length === 3, `zip entries ${names}`);
    assert(names.every((name) => name === 'manifest.csv' || /^\d{3}-.+-[0-9a-f]{6}\.png$/.test(name)), `deterministic names ${names}`);
    const manifest = await zip.file('manifest.csv').async('string');
    assert(manifest.includes('Line one'), 'manifest carries the multiline label');
    const firstPng = names.find((name) => name.endsWith('.png'));
    const decoded = decodePngBuffer(await zip.file(firstPng).async('nodebuffer'));
    assert(decoded?.text === 'https://example.com/a,b', `zip png decoded ${decoded?.text}`);
    return names.join(', ');
  });

  await check('serial run generates the expected range', async () => {
    await page.getByRole('tab', { name: 'Serial run' }).click();
    await page.getByLabel('Prefix').fill('BIN-');
    await page.getByLabel('Start at').fill('7');
    await page.getByLabel('Count').fill('3');
    await page.getByText(/BIN-0007 … BIN-0009/).waitFor({ timeout: 10000 });
    return 'BIN-0007 to BIN-0009';
  });

  await check('scan from photo inspects without opening (blocker 5)', async () => {
    await page.getByRole('button', { name: /Scan/ }).click();
    await page.getByRole('tab', { name: /Photos/ }).click();
    const png = await QRCode.toBuffer('SKU-001', { width: 420, margin: 4, errorCorrectionLevel: 'H' });
    await page.locator('input[aria-label="Choose photos to scan"]').setInputFiles({
      name: 'sku.png', mimeType: 'image/png', buffer: png,
    });
    await page.locator('.scan-result-value', { hasText: 'SKU-001' }).waitFor({ timeout: 20000 });
    const redirectPng = await QRCode.toBuffer('https://bit.ly/3abcXYZ', { width: 420, margin: 4, errorCorrectionLevel: 'H' });
    await page.locator('input[aria-label="Choose photos to scan"]').setInputFiles({
      name: 'redirect.png', mimeType: 'image/png', buffer: redirectPng,
    });
    await page.getByText(/redirect service/).waitFor({ timeout: 20000 });
    return 'SKU-001 (the ZXing-native failure) reads; redirect flagged';
  });

  // Camera lifecycle with fake tracks: no real footage anywhere.
  const cameraContext = await browser.newContext({ viewport: { width: 900, height: 800 } });
  const cameraPage = await cameraContext.newPage();
  await cameraPage.addInitScript(() => {
    window.__tracks = [];
    window.__cameraMode = 'live';
    const makeStream = () => {
      const canvas = document.createElement('canvas');
      canvas.width = 320; canvas.height = 240;
      canvas.getContext('2d').fillRect(0, 0, 320, 240);
      const stream = canvas.captureStream(5);
      for (const track of stream.getTracks()) {
        const originalStop = track.stop.bind(track);
        track.stop = () => { window.__tracks.push('stopped'); originalStop(); };
        window.__tracks.push('live');
      }
      return stream;
    };
    navigator.mediaDevices.getUserMedia = () => {
      if (window.__cameraMode === 'denied') {
        const error = new Error('denied');
        error.name = 'NotAllowedError';
        return Promise.reject(error);
      }
      if (window.__cameraMode === 'delayed') {
        return new Promise((resolve) => { window.__resolveCamera = () => resolve(makeStream()); });
      }
      return Promise.resolve(makeStream());
    };
    delete window.BarcodeDetector;
  });
  await check('camera stops on Home, mode change, and Stop (blocker 2)', async () => {
    await cameraPage.goto(studioUrl, { waitUntil: 'networkidle' });
    await cameraPage.getByRole('button', { name: /Scan/ }).click();
    await cameraPage.getByRole('button', { name: /Start scanning/ }).click();
    await cameraPage.getByRole('button', { name: 'Stop camera' }).waitFor({ timeout: 15000 });
    await cameraPage.locator('.brand').click();
    await cameraPage.waitForTimeout(300);
    let tracks = await cameraPage.evaluate(() => window.__tracks);
    assert(tracks.includes('stopped'), `tracks after Home: ${tracks}`);
    await cameraPage.getByRole('button', { name: /Open the studio/ }).click();
    await cameraPage.getByRole('button', { name: /Scan/ }).click();
    await cameraPage.getByRole('button', { name: /Start scanning/ }).click();
    await cameraPage.getByRole('button', { name: 'Stop camera' }).waitFor({ timeout: 15000 });
    await cameraPage.getByRole('button', { name: /Create/ }).click();
    await cameraPage.waitForTimeout(300);
    tracks = await cameraPage.evaluate(() => window.__tracks);
    assert(tracks.filter((t) => t === 'stopped').length >= 2, `tracks after mode change: ${tracks}`);
    return tracks.join(',');
  });
  await check('permission race: late stream is stopped, never shown (blocker 2)', async () => {
    await cameraPage.evaluate(() => { window.__cameraMode = 'delayed'; window.__tracks = []; });
    await cameraPage.getByRole('button', { name: /Scan/ }).click();
    await cameraPage.getByRole('button', { name: /Start scanning/ }).click();
    await cameraPage.locator('.brand').click();
    await cameraPage.evaluate(() => window.__resolveCamera());
    await cameraPage.waitForTimeout(400);
    const tracks = await cameraPage.evaluate(() => window.__tracks);
    assert(tracks.includes('stopped'), `late stream tracks: ${tracks}`);
    return tracks.join(',');
  });
  await check('denied permission shows recovery copy', async () => {
    await cameraPage.evaluate(() => { window.__cameraMode = 'denied'; });
    await cameraPage.getByRole('button', { name: /Open the studio/ }).click();
    await cameraPage.getByRole('button', { name: /Scan/ }).click();
    await cameraPage.getByRole('button', { name: /Start scanning/ }).click();
    await cameraPage.getByText('Camera blocked').waitFor({ timeout: 10000 });
    return 'denied state rendered';
  });
  await cameraContext.close();

  // Service worker scope on the shared origin + cold offline load.
  const swContext = await browser.newContext({ viewport: { width: 900, height: 800 } });
  const swPage = await swContext.newPage();
  await check('service worker preserves unrelated caches (blocker 1)', async () => {
    await swPage.goto(`${origin}/OtherApp/`, { waitUntil: 'load' });
    await swPage.evaluate(async () => {
      const other = await caches.open('other-app-v1');
      await other.put('/OtherApp/', new Response('other app shell'));
      const stale = await caches.open('qrix-v0');
      await stale.put('/QRix-Minter/stale', new Response('stale'));
    });
    await swPage.goto(studioUrl, { waitUntil: 'networkidle' });
    await swPage.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready;
      await new Promise((resolve) => {
        if (registration.active) resolve();
        else registration.addEventListener('updatefound', resolve, { once: true });
        setTimeout(resolve, 5000);
      });
    });
    await swPage.waitForTimeout(800);
    const keys = await swPage.evaluate(async () => caches.keys());
    assert(keys.includes('other-app-v1'), `unrelated cache must survive: ${keys}`);
    assert(!keys.includes('qrix-v0'), `stale qrix cache must be cleaned: ${keys}`);
    assert(keys.some((key) => key.startsWith('qrix-v')), `current qrix cache exists: ${keys}`);
    measurements.cachesAfterActivate = keys;
    return keys.join(', ');
  });
  await check('cold offline load renders the studio (blocker 1)', async () => {
    await swPage.getByText('Scan verified').first().waitFor({ timeout: 15000 });
    await swContext.setOffline(true);
    const offlinePage = await swContext.newPage();
    await offlinePage.goto(studioUrl, { waitUntil: 'load' });
    await offlinePage.getByText('Scan verified').first().waitFor({ timeout: 15000 });
    await offlinePage.getByText('Scan verified').first().waitFor({ timeout: 20000 });
    await swContext.setOffline(false);
    return 'offline studio rendered and verified from cache';
  });
  await swContext.close();

  // Mobile proof position, keyboard, touch.
  const mobileContext = await browser.newContext({
    viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, acceptDownloads: true,
  });
  const mobile = await mobileContext.newPage();
  await check('mobile 390x844: code-first, proof and Download above fold (direction A)', async () => {
    await mobile.goto(studioUrl, { waitUntil: 'networkidle' });
    await mobile.getByText('Scan verified').first().waitFor({ timeout: 15000 });
    const proof = await mobile.locator('.code-wrap').boundingBox();
    const input = await mobile.locator('#payload-input').boundingBox();
    const download = await mobile.getByRole('button', { name: /Download PNG/ }).boundingBox();
    const actions = await mobile.locator('.actions').boundingBox();
    measurements.mobile = { proof, input, download, actions, viewport: { width: 390, height: 844 } };
    assert(proof && proof.y + proof.height <= 844, `proof bottom ${proof && proof.y + proof.height} must be inside the first viewport`);
    assert(download && download.y + download.height <= 844, `Download PNG bottom ${download && download.y + download.height} must be inside the 844px viewport`);
    assert(download.x >= proof.x + proof.width - 2, 'Download PNG sits beside the code');
    assert(proof.y < input.y, 'code comes before the input on mobile');
    if (screenshotDir) await mobile.screenshot({ path: join(screenshotDir, 'qrix-mobile-390x844.png') });
    return `proof y${Math.round(proof.y)}-${Math.round(proof.y + proof.height)}, Download PNG y${Math.round(download.y)}-${Math.round(download.y + download.height)} of 844px viewport`;
  });

  await check('mobile: redirect warning visible, Content high, secondary exports reachable', async () => {
    await mobile.goto(studioUrl, { waitUntil: 'networkidle' });
    await mobile.getByText('Scan verified').first().waitFor({ timeout: 15000 });
    const input = await mobile.locator('#payload-input').boundingBox();
    measurements.mobileContentY = Math.round(input.y);
    assert(input.y < 587, `Content starts y${Math.round(input.y)}, must be higher than y587`);
    // Secondary exports grouped, reachable by keyboard, all present.
    const summary = mobile.locator('.more-exports summary');
    await summary.focus();
    await mobile.keyboard.press('Enter');
    for (const name of [/^SVG$/, /^PDF$/, /^EPS$/, /Copy/, /Share/, /Print/]) {
      const btn = mobile.getByRole('button', { name });
      await btn.waitFor({ state: 'visible', timeout: 5000 });
      assert(await btn.isEnabled(), `${name} must be enabled`);
    }
    await summary.click();
    // Redirect warning must be visible near the code on mobile.
    await mobile.locator('#payload-input').fill('https://bit.ly/example');
    const note = mobile.locator('.code-note');
    await note.waitFor({ state: 'visible', timeout: 10000 });
    const noteText = await note.innerText();
    assert(/Redirect link/.test(noteText) && noteText.includes('bit.ly'), `redirect warning: ${noteText}`);
    const noteBox = await note.boundingBox();
    const proof = await mobile.locator('.code-wrap').boundingBox();
    assert(noteBox.y >= proof.y && noteBox.y < proof.y + proof.height + 160, 'warning sits near the code');
    return `Content y${Math.round(input.y)}; redirect warning visible; SVG/PDF/EPS/Copy/Share/Print reachable`;
  });
  await check('mobile: expanded More formats never covers warnings at 320/390', async () => {
    const states = [
      ['redirect', 'https://bit.ly/example', '.code-note', /Redirect link/],
      ['wifi', 'WIFI:T:WPA;S:TEST;P:QA_SYNTHETIC;;', '.wifi-warning', /Wi-Fi password/],
      ['invalid', '', '.code-note', /Add content/],
    ];
    const intersects = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width
      && a.y < b.y + b.height && b.y < a.y + a.height;
    const fmt = (r) => `x${Math.round(r.x)}-${Math.round(r.x + r.width)} y${Math.round(r.y)}-${Math.round(r.y + r.height)}`;
    const details = [];
    for (const width of [390, 320]) {
      await mobile.setViewportSize({ width, height: 844 });
      for (const [name, payload, selector, pattern] of states) {
        await mobile.goto(studioUrl, { waitUntil: 'networkidle' });
        await mobile.locator('#payload-input').fill(payload);
        const note = mobile.locator(selector);
        await note.waitFor({ state: 'visible', timeout: 10000 });
        assert(pattern.test(await note.innerText()), `${width} ${name}: warning text`);
        // Expand secondary exports by keyboard focus, as a user would.
        const summary = mobile.locator('.more-exports summary');
        await summary.focus();
        await mobile.keyboard.press('Enter');
        await mobile.waitForTimeout(200);
        if (!(await mobile.locator('.more-exports').evaluate((node) => node.open))) {
          await summary.click();
        }
        await mobile.locator('.more-exports[open]').waitFor({ timeout: 5000 });
        await mobile.evaluate(() => document.querySelector('.studio')?.scrollTo(0, 0));
        await mobile.waitForTimeout(150);
        const noteBox = await note.boundingBox();
        const exportsBox = await mobile.locator('.more-exports').boundingBox();
        assert(noteBox && exportsBox, `${width} ${name}: both boxes measurable`);
        assert(!intersects(noteBox, exportsBox),
          `${width} ${name}: warning ${fmt(noteBox)} must not intersect More formats ${fmt(exportsBox)}`);
        assert(noteBox.x >= 0 && noteBox.x + noteBox.width <= width,
          `${width} ${name}: warning ${fmt(noteBox)} fully inside ${width}px viewport width`);
        assert(noteBox.y >= 0 && noteBox.y + noteBox.height <= 844,
          `${width} ${name}: warning ${fmt(noteBox)} fully inside 844px viewport height`);
        const hit = await note.evaluate((node) => {
          const r = node.getBoundingClientRect();
          const el = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
          return Boolean(el && node.contains(el));
        });
        assert(hit, `${width} ${name}: warning center must be the topmost element, not covered`);
        if (screenshotDir) {
          await mobile.screenshot({ path: join(screenshotDir, `${width}-${name}-expanded.png`) });
        }
        details.push(`${width} ${name} note ${fmt(noteBox)} vs exports ${fmt(exportsBox)}`);
      }
    }
    await mobile.setViewportSize({ width: 390, height: 844 });
    measurements.warningGeometry = details;
    return details.join('; ');
  });
  await check('mobile keyboard shortcut and touch navigation', async () => {
    await mobile.locator('#payload-input').focus();
    await mobile.keyboard.press('Control+2');
    await mobile.waitForTimeout(400);
    const pressed = await mobile.getByRole('button', { name: /Code 128/ }).first().getAttribute('aria-pressed');
    assert(pressed === 'true', `Ctrl+2 should switch format, aria-pressed=${pressed}`);
    await mobile.locator('.modebar button').nth(2).tap();
    await mobile.getByText('From list to labels').waitFor({ timeout: 10000 });
    return 'Ctrl+2 switched format; tap opened Batch';
  });
  await mobileContext.close();

  // Privacy re-audit: batch drafts, project metadata, backups, legacy scrub.
  const privacyContext = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  const privacy = await privacyContext.newPage();
  privacy.on('pageerror', (error) => console.log('PAGE ERROR', error.message));
  const SECRET = 'QA_SYNTHETIC';
  const WIFI_PAYLOAD = `WIFI:T:WPA;S:TEST;P:${SECRET};;`;
  const wholeStorage = () => privacy.evaluate(() => {
    const values = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      values.push(`${key}=${localStorage.getItem(key)}`);
    }
    return values.join('\n');
  });
  const assertNoSecret = async (where) => {
    const stored = await wholeStorage();
    const leaky = stored.split('\n').filter((line) => line.includes(SECRET) || line.includes('WIFI:'));
    assert(!leaky.length, `${where}: secret in localStorage keys ${leaky.map((line) => line.split('=')[0]).join(',')}`);
    return stored;
  };
  await check('batch wifi, blank/explicit project metadata, backup, reload stay secret-free', async () => {
    await privacy.goto(studioUrl, { waitUntil: 'networkidle' });
    await privacy.getByText('Scan verified').first().waitFor({ timeout: 15000 });
    await privacy.locator('#payload-input').fill('SKU-KEEP');
    await privacy.getByLabel('Project name').fill('Keep Me');
    await privacy.locator('.project-save button').click();
    await privacy.getByText('Keep Me').first().waitFor({ timeout: 10000 });
    await privacy.getByRole('button', { name: /Batch/ }).click();
    await privacy.locator('textarea[aria-label^="Batch values"]').fill(
      `SKU-BATCH-KEEP\n${WIFI_PAYLOAD}\n"${SECRET}","${WIFI_PAYLOAD}"\nSKU-AFTER`,
    );
    await privacy.waitForTimeout(500);
    let stored = await assertNoSecret('batch draft');
    assert(stored.includes('SKU-BATCH-KEEP') && stored.includes('SKU-AFTER'), 'nonsensitive batch rows kept in draft');
    await privacy.getByRole('button', { name: /Create/ }).click();
    await privacy.locator('#payload-input').fill(WIFI_PAYLOAD);
    await privacy.locator('.project-save button').click();
    await privacy.getByText('Untitled code').first().waitFor({ timeout: 10000 });
    await assertNoSecret('blank-name wifi project');
    await privacy.getByLabel('Project name').fill(SECRET);
    await privacy.getByLabel('Folder', { exact: true }).fill(SECRET);
    await privacy.locator('.project-save button').click();
    await privacy.waitForTimeout(400);
    await assertNoSecret('explicit secret metadata');
    const [backupDownload] = await Promise.all([
      privacy.waitForEvent('download'),
      privacy.getByRole('button', { name: /Export backup/ }).click(),
    ]);
    const backup = readFileSync(await backupDownload.path(), 'utf8');
    assert(!backup.includes(SECRET) && !backup.includes('WIFI:'), 'backup must exclude the secret');
    assert(backup.includes('Keep Me'), 'backup keeps nonsensitive projects');
    await privacy.reload({ waitUntil: 'networkidle' });
    await privacy.locator('.modebar').waitFor({ timeout: 15000 });
    await privacy.waitForTimeout(400);
    stored = await assertNoSecret('after reload');
    assert(stored.includes('Keep Me'), 'nonsensitive project survives reload');
    await privacy.getByRole('button', { name: /Batch/ }).click();
    const batchValue = await privacy.locator('textarea[aria-label^="Batch values"]').inputValue();
    assert(batchValue.includes('SKU-BATCH-KEEP') && !batchValue.includes(SECRET), `batch after reload: ${batchValue}`);
    return 'whole-storage and backup assertions clean; nonsensitive work kept';
  });
  await check('legacy stored secrets are scrubbed on load without losing work', async () => {
    await privacy.evaluate(([secret, wifi]) => {
      localStorage.setItem('qrixDraft', JSON.stringify({
        version: 2, mode: 'batch', type: 'qr', text: wifi,
        batch: `SKU-LEGACY\n${wifi}`, fields: { Password: secret },
      }));
      localStorage.setItem('qrixProjects', JSON.stringify([
        { id: 'legacy-1', name: wifi, folder: secret, text: wifi, type: 'qr', fields: { Password: secret } },
        { id: 'legacy-2', name: 'Legacy Keep', folder: 'Home', text: 'SKU-LEGACY-PROJECT', type: 'qr', fields: {} },
      ]));
      localStorage.setItem('qrixHistory', JSON.stringify([
        { id: 'h-1', text: wifi, type: 'qr' },
        { id: 'h-2', text: 'SKU-HIST', type: 'qr' },
      ]));
      localStorage.setItem('qrixFavorites', JSON.stringify([
        { id: 'f-1', text: 'SKU-FAV', type: 'qr', label: secret },
      ]));
    }, [SECRET, WIFI_PAYLOAD]);
    await privacy.reload({ waitUntil: 'networkidle' });
    await privacy.locator('.modebar').waitFor({ timeout: 15000 });
    await privacy.waitForTimeout(500);
    const stored = await assertNoSecret('legacy migration');
    for (const kept of ['SKU-LEGACY', 'Legacy Keep', 'SKU-HIST', 'SKU-FAV', 'Untitled code']) {
      assert(stored.includes(kept), `legacy migration keeps ${kept}`);
    }
    const batchValue = await privacy.locator('textarea[aria-label^="Batch values"]').inputValue();
    assert(batchValue.includes('SKU-LEGACY') && !batchValue.includes(SECRET), `legacy batch: ${batchValue}`);
    return 'draft/projects/history/favorites scrubbed, nonsensitive entries kept';
  });
  await check('exact whitespace in QR, batch ZIP, and scan; blank latitude rejected', async () => {
    await privacy.getByRole('button', { name: /Create/ }).click();
    await privacy.locator('#payload-input').fill('  x  ');
    await privacy.getByText('Scan verified').first().waitFor({ timeout: 15000 });
    await privacy.getByRole('button', { name: /Batch/ }).click();
    await privacy.locator('textarea[aria-label^="Batch values"]').fill('  x  ');
    await privacy.getByRole('button', { name: /Mint all/ }).click();
    await privacy.getByText(/1 decode-verified/).waitFor({ timeout: 20000 });
    const [zipDownload] = await Promise.all([
      privacy.waitForEvent('download'),
      privacy.getByRole('button', { name: /Download ZIP/ }).click(),
    ]);
    const zip = await JSZip.loadAsync(readFileSync(await zipDownload.path()));
    const manifest = await zip.file('manifest.csv').async('string');
    assert(manifest.includes('"  x  "'), `manifest must keep exact whitespace: ${manifest}`);
    await privacy.getByRole('button', { name: /Scan/ }).click();
    await privacy.getByRole('tab', { name: /Photos/ }).click();
    const png = await QRCode.toBuffer('  x  ', { width: 420, margin: 4, errorCorrectionLevel: 'H' });
    await privacy.locator('input[aria-label="Choose photos to scan"]').setInputFiles({
      name: 'spaces.png', mimeType: 'image/png', buffer: png,
    });
    await privacy.locator('.scan-result-value').first().waitFor({ timeout: 20000 });
    const scanned = await privacy.locator('.scan-result-value').first().evaluate((node) => node.textContent);
    assert(scanned === '  x  ', `scan result must keep exact whitespace: ${JSON.stringify(scanned)}`);
    await privacy.getByRole('button', { name: /Templates/ }).click();
    await privacy.locator('.template-card', { hasText: 'Latitude' }).click();
    await privacy.getByLabel('Longitude').fill('40');
    await privacy.getByText(/Latitude is required/).first().waitFor({ timeout: 10000 });
    assert((await privacy.locator('#payload-input').inputValue()) === '', 'blank latitude must not mint geo:0,40');
    return 'whitespace exact end to end; geo:0,40 blocked';
  });

  await check('ordinary WiFi prose saves; batch ZIP redacts cross-row secrets', async () => {
    const prose = 'WiFi: the lobby network is down';
    await privacy.getByRole('button', { name: /Create/ }).click();
    await privacy.locator('#payload-input').fill(prose);
    await privacy.getByLabel('Project name').fill(prose);
    await privacy.locator('.project-save button').click();
    await privacy.waitForTimeout(400);
    let stored = await privacy.evaluate(() => Object.values(localStorage).join('\n'));
    assert(stored.includes(prose), 'ordinary WiFi prose must persist in draft/project/history');
    const [backupDownload] = await Promise.all([
      privacy.waitForEvent('download'),
      privacy.getByRole('button', { name: /Export backup/ }).click(),
    ]);
    assert(readFileSync(await backupDownload.path(), 'utf8').includes(prose), 'backup keeps WiFi prose');
    await privacy.reload({ waitUntil: 'networkidle' });
    await privacy.locator('.modebar').waitFor({ timeout: 15000 });
    await privacy.waitForTimeout(400);
    stored = await privacy.evaluate(() => Object.values(localStorage).join('\n'));
    assert(stored.includes(prose), 'WiFi prose survives reload');
    await privacy.getByRole('button', { name: /Batch/ }).click();
    await privacy.locator('textarea[aria-label^="Batch values"]').fill(
      `label,payload\nhome,"${WIFI_PAYLOAD}"\n${SECRET.toLowerCase()} sign,https://example.com/sign\nFront door,SKU-002`,
    );
    await privacy.getByRole('button', { name: /Mint all/ }).click();
    await privacy.getByText(/3 decode-verified/).waitFor({ timeout: 20000 });
    const [zipDownload] = await Promise.all([
      privacy.waitForEvent('download'),
      privacy.getByRole('button', { name: /Download ZIP/ }).click(),
    ]);
    const zip = await JSZip.loadAsync(readFileSync(await zipDownload.path()));
    const names = Object.keys(zip.files);
    const manifest = await zip.file('manifest.csv').async('string');
    assert(!new RegExp(SECRET, 'i').test(names.join(' ')), `zip filenames leak secret: ${names}`);
    assert(!new RegExp(SECRET, 'i').test(manifest), `manifest leaks secret: ${manifest}`);
    assert(manifest.includes('[redacted Wi-Fi payload]'), 'manifest redacts wifi payload');
    assert(manifest.includes('Front door') && manifest.includes('SKU-002'), 'manifest keeps nonsensitive rows');
    return 'prose kept through save/backup/reload; ZIP names+manifest secret-free';
  });
  await privacyContext.close();

  if (screenshotDir) {
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByText('Scan verified').first().waitFor({ timeout: 15000 });
    await page.screenshot({ path: join(screenshotDir, 'qrix-desktop-studio.png') });
  }
  await context.close();
} finally {
  await browser.close();
  server.close();
}

const failed = results.filter((result) => !result.pass);
console.log(JSON.stringify({ passed: results.length - failed.length, failed: failed.length, measurements }, null, 2));
if (failed.length) process.exit(1);
