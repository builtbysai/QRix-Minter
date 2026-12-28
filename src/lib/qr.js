// QR matrix access and lossless vector exports (SVG, PDF, EPS).
// All formats draw the same modules, quiet zone, colors, and center logo,
// so what the proof shows is what every export contains.
import QRCode from 'qrcode';

export const QUIET_ZONE_MODULES = 4;

export function createQrMatrix(payload, errorCorrectionLevel = 'H') {
  const created = QRCode.create(payload, { errorCorrectionLevel });
  return { size: created.modules.size, data: created.modules.data };
}

// Integer module scaling: the exported pixel size is always an exact
// multiple of (modules + quiet zone), so modules never land on half pixels.
export function integerRenderSize(requestedSize, moduleCount) {
  const total = moduleCount + QUIET_ZONE_MODULES * 2;
  const scale = Math.max(2, Math.round(requestedSize / total));
  return { total, scale, pixels: total * scale };
}

const escapeXml = (value) =>
  String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function moduleRuns(matrix) {
  // Merge horizontal runs of dark modules to keep vector files small.
  const runs = [];
  for (let row = 0; row < matrix.size; row += 1) {
    let start = -1;
    for (let col = 0; col <= matrix.size; col += 1) {
      const dark = col < matrix.size && matrix.data[row * matrix.size + col];
      if (dark && start === -1) start = col;
      if (!dark && start !== -1) {
        runs.push({ row, col: start, length: col - start });
        start = -1;
      }
    }
  }
  return runs;
}

function logoBox(total, logoSizePercent) {
  const side = (total * logoSizePercent) / 100;
  const pad = Math.max(0.6, total * 0.018);
  const origin = (total - side) / 2;
  return { side, pad, origin };
}

export function qrToSvg(payload, { fg = '#111318', bg = '#ffffff', ec = 'H', logo = null, logoSize = 18 } = {}) {
  const matrix = createQrMatrix(payload, ec);
  const total = matrix.size + QUIET_ZONE_MODULES * 2;
  const path = moduleRuns(matrix)
    .map(({ row, col, length }) => `M${col + QUIET_ZONE_MODULES} ${row + QUIET_ZONE_MODULES}h${length}v1h-${length}z`)
    .join('');
  let logoMarkup = '';
  if (logo) {
    const { side, pad, origin } = logoBox(total, logoSize);
    logoMarkup =
      `<rect x="${(origin - pad).toFixed(3)}" y="${(origin - pad).toFixed(3)}" width="${(side + pad * 2).toFixed(3)}" height="${(side + pad * 2).toFixed(3)}" fill="${escapeXml(bg)}"/>` +
      `<image x="${origin.toFixed(3)}" y="${origin.toFixed(3)}" width="${side.toFixed(3)}" height="${side.toFixed(3)}" preserveAspectRatio="xMidYMid slice" href="${escapeXml(logo)}"/>`;
  }
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${total * 16}" height="${total * 16}" role="img" aria-label="QR code">` +
    `<rect width="${total}" height="${total}" fill="${escapeXml(bg)}"/>` +
    `<path d="${path}" fill="${escapeXml(fg)}"/>${logoMarkup}</svg>`
  );
}

const hexToRgb01 = (hex) => {
  const int = parseInt(String(hex).replace('#', ''), 16);
  return [((int >> 16) & 255) / 255, ((int >> 8) & 255) / 255, (int & 255) / 255];
};

const fmt = (value) => Number(value.toFixed(4)).toString();

// Print-quality vector PDF. Page is a square at the requested physical size;
// modules are filled rectangles, so the file scales without rasterizing.
// A center logo is embedded as a raster image XObject (logoRaster:
// { width, height, rgb: Uint8Array }) inside the same cleared window the
// PNG and SVG exports use, so no format silently drops it.
export function qrToPdf(payload, { fg = '#111318', bg = '#ffffff', ec = 'H', sizeInches = 2, logoRaster = null, logoSize = 18 } = {}) {
  const matrix = createQrMatrix(payload, ec);
  const total = matrix.size + QUIET_ZONE_MODULES * 2;
  const page = Math.round(sizeInches * 72 * 100) / 100;
  const unit = page / total;
  const [fr, fgG, fb] = hexToRgb01(fg);
  const [br, bgG, bb] = hexToRgb01(bg);
  const ops = [`${fmt(br)} ${fmt(bgG)} ${fmt(bb)} rg`, `0 0 ${fmt(page)} ${fmt(page)} re f`, `${fmt(fr)} ${fmt(fgG)} ${fmt(fb)} rg`];
  for (const { row, col, length } of moduleRuns(matrix)) {
    const x = (col + QUIET_ZONE_MODULES) * unit;
    const y = page - (row + QUIET_ZONE_MODULES + 1) * unit;
    ops.push(`${fmt(x)} ${fmt(y)} ${fmt(length * unit)} ${fmt(unit)} re f`);
  }
  let logoObject = '';
  if (logoRaster) {
    const { side, pad, origin } = logoBox(total, logoSize);
    const clearX = (origin - pad) * unit;
    const clearY = page - (origin + side + pad) * unit;
    const clearSide = (side + pad * 2) * unit;
    const imgX = origin * unit;
    const imgY = page - (origin + side) * unit;
    const imgSide = side * unit;
    ops.push(`${fmt(br)} ${fmt(bgG)} ${fmt(bb)} rg`, `${fmt(clearX)} ${fmt(clearY)} ${fmt(clearSide)} ${fmt(clearSide)} re f`);
    ops.push('q', `${fmt(imgSide)} 0 0 ${fmt(imgSide)} ${fmt(imgX)} ${fmt(imgY)} cm`, '/Im1 Do', 'Q');
    const hex = [...logoRaster.rgb].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    logoObject = `<< /Type /XObject /Subtype /Image /Width ${logoRaster.width} /Height ${logoRaster.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /ASCIIHexDecode /Length ${hex.length + 1} >>\nstream\n${hex}>\nendstream`;
  }
  const stream = ops.join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${fmt(page)} ${fmt(page)}] /Contents 4 0 R /Resources ${logoObject ? '<< /XObject << /Im1 5 0 R >> >>' : '<< >>'} >>`,
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  if (logoObject) objects.push(logoObject);
  let pdf = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((body, index) => {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefStart = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return pdf;
}

export function qrToEps(payload, { fg = '#111318', bg = '#ffffff', ec = 'H', sizeInches = 2, logoRaster = null, logoSize = 18 } = {}) {
  const matrix = createQrMatrix(payload, ec);
  const total = matrix.size + QUIET_ZONE_MODULES * 2;
  const page = Math.round(sizeInches * 72 * 100) / 100;
  const unit = page / total;
  const [fr, fgG, fb] = hexToRgb01(fg);
  const [br, bgG, bb] = hexToRgb01(bg);
  const lines = [
    '%!PS-Adobe-3.0 EPSF-3.0',
    `%%BoundingBox: 0 0 ${Math.ceil(page)} ${Math.ceil(page)}`,
    '%%Title: QRix Minter QR code',
    '%%EndComments',
    `${fmt(br)} ${fmt(bgG)} ${fmt(bb)} setrgbcolor`,
    `0 0 ${fmt(page)} ${fmt(page)} rectfill`,
    `${fmt(fr)} ${fmt(fgG)} ${fmt(fb)} setrgbcolor`,
  ];
  for (const { row, col, length } of moduleRuns(matrix)) {
    const x = (col + QUIET_ZONE_MODULES) * unit;
    const y = page - (row + QUIET_ZONE_MODULES + 1) * unit;
    lines.push(`${fmt(x)} ${fmt(y)} ${fmt(length * unit)} ${fmt(unit)} rectfill`);
  }
  if (logoRaster) {
    const { side, pad, origin } = logoBox(total, logoSize);
    const clearX = (origin - pad) * unit;
    const clearY = page - (origin + side + pad) * unit;
    const clearSide = (side + pad * 2) * unit;
    const imgX = origin * unit;
    const imgY = page - (origin + side) * unit;
    const imgSide = side * unit;
    lines.push(`${fmt(br)} ${fmt(bgG)} ${fmt(bb)} setrgbcolor`);
    lines.push(`${fmt(clearX)} ${fmt(clearY)} ${fmt(clearSide)} ${fmt(clearSide)} rectfill`);
    lines.push('gsave', `${fmt(imgX)} ${fmt(imgY)} translate`, `${fmt(imgSide)} ${fmt(imgSide)} scale`);
    lines.push(`${logoRaster.width} ${logoRaster.height} 8 [${logoRaster.width} 0 0 -${logoRaster.height} 0 ${logoRaster.height}]`);
    lines.push('{ currentfile /ASCIIHexDecode filter } false 3 colorimage');
    const hex = [...logoRaster.rgb].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    for (let i = 0; i < hex.length; i += 72) lines.push(hex.slice(i, i + 72));
    lines.push('>', 'grestore');
  }
  lines.push('showpage', '%%EOF');
  return lines.join('\n');
}
