// Multi-scale, dual-decoder reading.
//
// Benchmarking Fox's report showed the encoder was not the problem: clean
// default-size QR PNGs that ZXing missed at native resolution decoded at
// half and quarter scale, and jsQR read them at every size. Certain module
// patterns trip ZXing's detector at large module sizes. So every decode here
// tries several scales with ZXing and, for QR, an independent jsQR pass.
// A code is only called scan-ready when a decoder returns the exact payload.
import jsQR from 'jsqr';
import {
  BarcodeFormat,
  BinaryBitmap,
  DecodeHintType,
  GlobalHistogramBinarizer,
  HybridBinarizer,
  MultiFormatReader,
  RGBLuminanceSource,
} from '@zxing/library';

export const ZXING_FORMATS = [
  BarcodeFormat.QR_CODE,
  BarcodeFormat.CODE_128,
  BarcodeFormat.EAN_13,
  BarcodeFormat.UPC_A,
];

export const zxingType = (format) =>
  format === BarcodeFormat.CODE_128
    ? 'code128'
    : format === BarcodeFormat.EAN_13
      ? 'ean13'
      : format === BarcodeFormat.UPC_A
        ? 'upc'
        : 'qr';

export const zxingLabel = (format) =>
  format === BarcodeFormat.CODE_128
    ? 'CODE 128'
    : format === BarcodeFormat.EAN_13
      ? 'EAN-13'
      : format === BarcodeFormat.UPC_A
        ? 'UPC-A'
        : 'QR';

function makeReader() {
  const reader = new MultiFormatReader();
  const hints = new Map();
  hints.set(DecodeHintType.POSSIBLE_FORMATS, ZXING_FORMATS);
  hints.set(DecodeHintType.TRY_HARDER, true);
  reader.setHints(hints);
  return reader;
}

// rgba: Uint8ClampedArray, width, height. Returns { text, type, format,
// decoder, scale } or null.
export function decodeRgba(rgba, width, height, { qrOnly = false } = {}) {
  if (!rgba || !width || !height) return null;
  // jsQR first for QR: it was the reliable reader at native export sizes.
  try {
    const found = jsQR(rgba, width, height, { inversionAttempts: 'attemptBoth' });
    if (found?.data) {
      return { text: found.data, type: 'qr', format: 'QR', decoder: 'jsQR', scale: 1 };
    }
  } catch {
    // fall through to ZXing
  }
  if (qrOnly) {
    // Still try ZXing below; qrOnly only skips nothing yet, kept for callers
    // that want QR semantics if jsQR misses.
  }
  const luminance = new Uint8ClampedArray(width * height);
  for (let i = 0; i < luminance.length; i += 1) {
    const offset = i * 4;
    luminance[i] = (rgba[offset] * 299 + rgba[offset + 1] * 587 + rgba[offset + 2] * 114) / 1000;
  }
  const reader = makeReader();
  const scales = [1, 0.5, 0.25, 0.75];
  for (const scale of scales) {
    const scaledWidth = Math.max(1, Math.round(width * scale));
    const scaledHeight = Math.max(1, Math.round(height * scale));
    if (scaledWidth < 40 || scaledHeight < 20) continue;
    let pixels = luminance;
    if (scale !== 1) {
      pixels = new Uint8ClampedArray(scaledWidth * scaledHeight);
      for (let y = 0; y < scaledHeight; y += 1) {
        const sourceY = Math.min(height - 1, Math.floor(y / scale));
        for (let x = 0; x < scaledWidth; x += 1) {
          const sourceX = Math.min(width - 1, Math.floor(x / scale));
          pixels[y * scaledWidth + x] = luminance[sourceY * width + sourceX];
        }
      }
    }
    for (const Binarizer of [HybridBinarizer, GlobalHistogramBinarizer]) {
      try {
        const source = new RGBLuminanceSource(pixels, scaledWidth, scaledHeight);
        const bitmap = new BinaryBitmap(new Binarizer(source));
        const result = reader.decode(bitmap);
        const format = result.getBarcodeFormat();
        return {
          text: result.getText(),
          type: zxingType(format),
          format: zxingLabel(format),
          decoder: 'ZXing',
          scale,
        };
      } catch {
        // try the next binarizer / scale
      }
    }
    // jsQR also gets a downscaled attempt for large camera frames.
    if (scale === 0.5) {
      try {
        const small = new Uint8ClampedArray(scaledWidth * scaledHeight * 4);
        for (let y = 0; y < scaledHeight; y += 1) {
          const sourceY = Math.min(height - 1, Math.floor(y / scale));
          for (let x = 0; x < scaledWidth; x += 1) {
            const sourceX = Math.min(width - 1, Math.floor(x / scale));
            const from = (sourceY * width + sourceX) * 4;
            const to = (y * scaledWidth + x) * 4;
            small[to] = rgba[from];
            small[to + 1] = rgba[from + 1];
            small[to + 2] = rgba[from + 2];
            small[to + 3] = 255;
          }
        }
        const found = jsQR(small, scaledWidth, scaledHeight, { inversionAttempts: 'attemptBoth' });
        if (found?.data) {
          return { text: found.data, type: 'qr', format: 'QR', decoder: 'jsQR', scale };
        }
      } catch {
        // continue with ZXing scales
      }
    }
  }
  return null;
}

// Decode a canvas element in the browser. Returns the decodeRgba result.
export function decodeCanvas(canvas) {
  if (!canvas || !canvas.width || !canvas.height) return null;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return decodeRgba(image.data, canvas.width, canvas.height);
}
