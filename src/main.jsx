import React, { Component, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import JsBarcode from 'jsbarcode';
import JSZip from 'jszip';
import {
  AlertTriangle, ArrowRight, BarChart3, Barcode, CalendarDays, Camera, Check,
  ChevronDown, Code2, Command, Contact, Copy, Download, ExternalLink,
  FileArchive, FolderOpen, History, Image as ImageIcon, ImagePlus, Layers3,
  Mail, MapPin, MessageSquare, Moon, Palette, Plus, Printer, QrCode,
  RefreshCw, ScanLine, Share2, ShieldCheck, Star, Sun, Trash2, Undo2,
  Redo2, Upload, Wifi, WifiOff, X, Zap,
} from 'lucide-react';
import './styles.css';
import {
  BATCH_LIMIT, LABEL_SHEETS, assessContrast, batchFilename, buildSerialItems,
  buildTemplate, collectSensitiveValues, inspectPayload, isSensitivePayload,
  parseBatchInput, redactBatchExport, redactForStorage, validateBarcode,
} from './lib/payloads.js';
import { QUIET_ZONE_MODULES, createQrMatrix, integerRenderSize, qrToEps, qrToPdf, qrToSvg } from './lib/qr.js';
// The decoders (jsQR + ZXing) load as a separate chunk on first use so the
// studio shell paints before the verification engine arrives.
let decoderPromise = null;
const loadDecoder = () => {
  if (!decoderPromise) decoderPromise = import('./lib/decode.js');
  return decoderPromise;
};

const TYPES = [
  ['qr', 'QR Code', QrCode],
  ['code128', 'Code 128', Barcode],
  ['upc', 'UPC-A', Barcode],
  ['ean13', 'EAN-13', Barcode],
];
const PRESETS = [
  ['Obsidian', '#101114', '#ffffff'],
  ['Ocean', '#075985', '#f0f9ff'],
  ['Forest', '#14532d', '#f0fdf4'],
  ['Violet', '#5b21b6', '#faf5ff'],
  ['Coral', '#be123c', '#fff1f2'],
];
const NATIVE_SCAN_FORMATS = ['qr_code', 'code_128', 'ean_13', 'upc_a'];
const SCAN_TYPE = { qr_code: 'qr', code_128: 'code128', ean_13: 'ean13', upc_a: 'upc' };
const SCAN_LABEL = { qr_code: 'QR', code_128: 'CODE 128', ean_13: 'EAN-13', upc_a: 'UPC-A' };

const TEMPLATES = [
  { id: 'url', name: 'Website', icon: QrCode, fields: [{ name: 'URL', type: 'url', placeholder: 'example.com/menu' }] },
  {
    id: 'wifi', name: 'Wi-Fi', icon: Wifi,
    fields: [
      { name: 'Network', type: 'text', autoComplete: 'off' },
      { name: 'Password', type: 'password', autoComplete: 'new-password', hint: 'Never saved on this device.' },
      { name: 'Security', type: 'select', options: [['WPA', 'WPA / WPA2 / WPA3'], ['WEP', 'WEP (legacy)'], ['nopass', 'Open network']] },
      { name: 'Hidden', type: 'checkbox', label: 'Hidden network' },
    ],
  },
  {
    id: 'contact', name: 'Contact', icon: Contact,
    fields: [
      { name: 'Name', type: 'text', autoComplete: 'name' },
      { name: 'Phone', type: 'tel', autoComplete: 'tel' },
      { name: 'Email', type: 'email', autoComplete: 'email' },
      { name: 'Company', type: 'text', autoComplete: 'organization' },
    ],
  },
  {
    id: 'event', name: 'Event', icon: CalendarDays,
    fields: [
      { name: 'Title', type: 'text' },
      { name: 'Start', type: 'datetime-local' },
      { name: 'End', type: 'datetime-local' },
      { name: 'Location', type: 'text' },
    ],
  },
  {
    id: 'email', name: 'Email', icon: Mail,
    fields: [
      { name: 'Email', type: 'email', autoComplete: 'email' },
      { name: 'Subject', type: 'text' },
      { name: 'Message', type: 'text' },
    ],
  },
  {
    id: 'sms', name: 'SMS', icon: MessageSquare,
    fields: [
      { name: 'Phone', type: 'tel', autoComplete: 'tel' },
      { name: 'Message', type: 'text' },
    ],
  },
  {
    id: 'geo', name: 'Location', icon: MapPin,
    fields: [
      { name: 'Latitude', type: 'text', inputMode: 'decimal', placeholder: '39.9526' },
      { name: 'Longitude', type: 'text', inputMode: 'decimal', placeholder: '-75.1652' },
    ],
  },
];

const uid = () => crypto.randomUUID?.() || String(Date.now() + Math.random());
const safeStore = (key) => {
  try {
    const value = JSON.parse(localStorage.getItem(key) || 'null');
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
};
const safeDraft = () => {
  try {
    const value = JSON.parse(localStorage.getItem('qrixDraft') || 'null');
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
};
// Legacy migration: collect secrets across every store first, so a secret
// stored in one place (a project payload) also scrubs metadata that only
// repeats it in another (a favorite label), then redact each store whole.
const loadInitialStores = () => {
  const rawDraft = safeDraft();
  const rawHistory = safeStore('qrixHistory');
  const rawFavorites = safeStore('qrixFavorites');
  const rawProjects = safeStore('qrixProjects');
  const knownSecrets = collectSensitiveValues({
    draft: rawDraft, history: rawHistory, favorites: rawFavorites, projects: rawProjects,
  });
  const keepEntry = (entry) => entry && typeof entry.text === 'string' && entry.text !== '';
  return {
    draft: redactForStorage(rawDraft, knownSecrets),
    history: redactForStorage(rawHistory, knownSecrets).filter(keepEntry),
    favorites: redactForStorage(rawFavorites, knownSecrets).filter(keepEntry),
    projects: redactForStorage(rawProjects, knownSecrets),
  };
};
const safeTheme = () => {
  try {
    return localStorage.getItem('qrixTheme') || 'dark';
  } catch {
    return 'dark';
  }
};
const safeSet = (key, value) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // storage full or unavailable; the studio keeps working in memory
  }
};
const download = (url, name, revoke = false) => {
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  if (revoke) setTimeout(() => URL.revokeObjectURL(url), 1000);
};
const downloadBlob = (blob, name) => download(URL.createObjectURL(blob), name, true);

// Clipboard with a fallback for browsers that block the async API.
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const area = document.createElement('textarea');
      area.value = text;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand('copy');
      area.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

function QrixSpark() {
  return (
    <span className="qrix-spark" aria-hidden="true">
      <i /><i /><i /><i />
    </span>
  );
}

class AppBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { failed: false };
  }
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error) {
    console.error('QRix recovered from an interface error', error);
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="recovery">
        <div className="mark"><QrCode /></div>
        <span className="kicker">SAFE RECOVERY</span>
        <h1>QRix hit a snag.</h1>
        <p>Your saved work is still on this device. Reload the studio to continue.</p>
        <button className="primary" onClick={() => location.reload()}>
          <RefreshCw /> Reload QRix
        </button>
      </main>
    );
  }
}

const makeNativeDetector = async () => {
  if (!('BarcodeDetector' in globalThis)) return null;
  try {
    const supported = await globalThis.BarcodeDetector.getSupportedFormats?.();
    const formats = Array.isArray(supported)
      ? NATIVE_SCAN_FORMATS.filter((format) => supported.includes(format))
      : NATIVE_SCAN_FORMATS;
    return formats.length ? new globalThis.BarcodeDetector({ formats }) : null;
  } catch {
    return null;
  }
};

// Draw a QR matrix with integer module scaling so exported pixels are crisp.
function drawQrCanvas(canvas, payload, { size, ec, fg, bg }) {
  const matrix = createQrMatrix(payload, ec);
  const { total, scale, pixels } = integerRenderSize(size, matrix.size);
  canvas.width = pixels;
  canvas.height = pixels;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, pixels, pixels);
  ctx.fillStyle = fg;
  for (let row = 0; row < matrix.size; row += 1) {
    for (let col = 0; col < matrix.size; col += 1) {
      if (matrix.data[row * matrix.size + col]) {
        ctx.fillRect((col + QUIET_ZONE_MODULES) * scale, (row + QUIET_ZONE_MODULES) * scale, scale, scale);
      }
    }
  }
  return { modules: matrix.size, total, scale, pixels };
}

function drawBarcodeCanvas(canvas, payload, type, { fg, bg }) {
  JsBarcode(canvas, payload, {
    format: type === 'upc' ? 'UPC' : type === 'ean13' ? 'EAN13' : 'CODE128',
    lineColor: fg,
    background: bg,
    width: 3,
    height: 150,
    margin: 24,
    displayValue: true,
    font: 'Inter, system-ui, sans-serif',
    fontSize: 22,
  });
}

async function logoRasterFromDataUrl(dataUrl, side = 256) {
  const img = new Image();
  await new Promise((resolve, reject) => {
    img.onload = resolve;
    img.onerror = reject;
    img.src = dataUrl;
  });
  const canvas = document.createElement('canvas');
  canvas.width = side;
  canvas.height = side;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, side, side);
  const scale = Math.max(side / img.width, side / img.height);
  const width = img.width * scale;
  const height = img.height * scale;
  ctx.drawImage(img, (side - width) / 2, (side - height) / 2, width, height);
  const { data } = ctx.getImageData(0, 0, side, side);
  const rgb = new Uint8Array(side * side * 3);
  for (let i = 0; i < side * side; i += 1) {
    rgb[i * 3] = data[i * 4];
    rgb[i * 3 + 1] = data[i * 4 + 1];
    rgb[i * 3 + 2] = data[i * 4 + 2];
  }
  return { width: side, height: side, rgb };
}

function App() {
  const initialStores = useRef(loadInitialStores()).current;
  const { draft } = initialStores;
  const [theme, setTheme] = useState(safeTheme);
  const [page, setPage] = useState(location.hash === '#studio' ? 'studio' : 'home');
  const [installPrompt, setInstallPrompt] = useState(null);
  const [commandOpen, setCommandOpen] = useState(false);
  const [mode, setMode] = useState(['single', 'templates', 'batch', 'scan'].includes(draft.mode) ? draft.mode : 'single');
  const [type, setType] = useState(TYPES.some(([id]) => id === draft.type) ? draft.type : 'qr');
  const [text, setText] = useState(draft.text ?? 'https://builtbysai.com/QRix-Minter/');
  const [fg, setFg] = useState(draft.fg || '#111318');
  const [bg, setBg] = useState(draft.bg || '#ffffff');
  const [size, setSize] = useState(draft.size || 420);
  const [ec, setEc] = useState(['L', 'M', 'Q', 'H'].includes(draft.ec) ? draft.ec : 'H');
  const [logo, setLogo] = useState(draft.logo || null);
  const [logoSize, setLogoSize] = useState(draft.logoSize || 18);
  const [template, setTemplate] = useState(() => TEMPLATES.find((t) => t.id === draft.templateId) || null);
  const [fields, setFields] = useState(draft.fields || {});
  const [history, setHistory] = useState(initialStores.history);
  const [favorite, setFavorite] = useState(initialStores.favorites);
  const [projects, setProjects] = useState(initialStores.projects);
  const [projectName, setProjectName] = useState('');
  const [projectFolder, setProjectFolder] = useState('');
  const [batch, setBatch] = useState(draft.batch ?? 'https://builtbysai.com/QRix-Minter/\nSKU-001\nSKU-002');
  const [batchColumn, setBatchColumn] = useState(null);
  const [batchSource, setBatchSource] = useState('list');
  const [serial, setSerial] = useState({ prefix: 'BIN-', start: 1, count: 24, pad: 4, suffix: '' });
  const [labelSheetId, setLabelSheetId] = useState('plain');
  const [batchResults, setBatchResults] = useState([]);
  const [batchBusy, setBatchBusy] = useState(false);
  const [toast, setToast] = useState('');
  const [scanMethod, setScanMethod] = useState(draft.scanMethod === 'upload' ? 'upload' : 'camera');
  const [scanStatus, setScanStatus] = useState('idle');
  const [customize, setCustomize] = useState(Boolean(draft.customize));
  const [historyOpen, setHistoryOpen] = useState(Boolean(draft.historyOpen));
  const [compare, setCompare] = useState(Boolean(draft.compare));
  const [stack, setStack] = useState([]);
  const [redo, setRedo] = useState([]);
  const [scanResults, setScanResults] = useState([]);
  const [scanPulse, setScanPulse] = useState(false);
  const [torchAvailable, setTorchAvailable] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [quality, setQuality] = useState({ status: 'idle', message: '', details: '' });

  const canvasRef = useRef(null);
  const svgRef = useRef('');
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const scanTimerRef = useRef(null);
  const scanGenerationRef = useRef(0);
  const scanHitTimerRef = useRef(null);
  const lastSeenRef = useRef(new Map());
  const renderTokenRef = useRef(0);
  const toastTimerRef = useRef(null);

  const notify = useCallback((message) => {
    clearTimeout(toastTimerRef.current);
    setToast(message);
    toastTimerRef.current = setTimeout(() => setToast(''), 2600);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    safeSet('qrixTheme', theme);
  }, [theme]);
  // Whole-collection redaction with the secrets known from the live inputs,
  // so metadata repeating the current Wi-Fi password cannot persist either.
  useEffect(() => {
    const knownSecrets = collectSensitiveValues({ text, fields, batch });
    safeSet('qrixHistory', JSON.stringify(redactForStorage(history, knownSecrets).filter((entry) => entry.text !== '')));
  }, [history, text, fields, batch]);
  useEffect(() => {
    const knownSecrets = collectSensitiveValues({ text, fields, batch });
    safeSet('qrixFavorites', JSON.stringify(redactForStorage(favorite, knownSecrets).filter((entry) => entry.text !== '')));
  }, [favorite, text, fields, batch]);
  useEffect(() => {
    const knownSecrets = collectSensitiveValues({ text, fields, batch });
    safeSet('qrixProjects', JSON.stringify(redactForStorage(projects, knownSecrets)));
  }, [projects, text, fields, batch]);

  // Drafts never persist Wi-Fi payloads or template passwords.
  useEffect(() => {
    const next = redactForStorage({
      version: 2, mode, type, text, fg, bg, size, ec, logo, logoSize,
      templateId: template?.id || null, fields, batch, scanMethod,
      customize, historyOpen, compare, savedAt: Date.now(),
    });
    try {
      localStorage.setItem('qrixDraft', JSON.stringify(next));
    } catch {
      try {
        localStorage.setItem('qrixDraft', JSON.stringify({ ...next, logo: null }));
      } catch {
        // keep working without a draft
      }
    }
  }, [mode, type, text, fg, bg, size, ec, logo, logoSize, template, fields, batch, scanMethod, customize, historyOpen, compare]);

  useEffect(() => {
    const onHash = () => setPage(location.hash === '#studio' ? 'studio' : 'home');
    const onPrompt = (event) => {
      event.preventDefault();
      setInstallPrompt(event);
    };
    addEventListener('hashchange', onHash);
    addEventListener('beforeinstallprompt', onPrompt);
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {});
    }
    return () => {
      removeEventListener('hashchange', onHash);
      removeEventListener('beforeinstallprompt', onPrompt);
    };
  }, []);

  const goStudio = () => {
    location.hash = 'studio';
    setPage('studio');
    scrollTo({ top: 0, behavior: 'smooth' });
  };
  const goHome = () => {
    window.history.replaceState(null, '', location.pathname);
    setPage('home');
    scrollTo({ top: 0, behavior: 'smooth' });
  };
  const install = async () => {
    if (installPrompt) {
      await installPrompt.prompt();
      setInstallPrompt(null);
    } else {
      notify('Use your browser menu and choose "Install app"');
    }
  };

  const templateResult = useMemo(
    () => (template ? buildTemplate(template.id, fields) : { payload: '', errors: [] }),
    [template, fields],
  );
  useEffect(() => {
    if (template) setText(templateResult.payload);
  }, [template, templateResult.payload]);

  const barcodeCheck = useMemo(() => validateBarcode(type, text), [type, text]);
  const contrast = useMemo(() => assessContrast(fg, bg), [fg, bg]);
  const sensitive = isSensitivePayload(text) || template?.id === 'wifi';
  const payloadInspect = useMemo(() => (text ? inspectPayload(text) : null), [text]);

  const inputProblem = useMemo(() => {
    if (template && templateResult.errors.length) return templateResult.errors[0];
    if (text === '') return template ? 'Fill in the template to mint your code.' : 'Add content to mint your code.';
    if (!barcodeCheck.valid) return barcodeCheck.message;
    if (contrast.verdict === 'blocked') return contrast.message;
    return '';
  }, [template, templateResult.errors, text, barcodeCheck, contrast]);

  // Render + verify. The canvas stays mounted for the whole studio session;
  // render state is separate, so an invalid payload can never strand the
  // studio without a canvas. A code is only "ready" after a decoder reads
  // back the exact expected payload from the rendered pixels.
  useEffect(() => {
    if (page !== 'studio' || mode !== 'single') return undefined;
    const token = ++renderTokenRef.current;
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    if (inputProblem) {
      svgRef.current = '';
      const ctx = canvas.getContext('2d');
      canvas.width = 420;
      canvas.height = 420;
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, 420, 420);
      setQuality({ status: 'invalid', message: inputProblem, details: '' });
      return undefined;
    }
    let cancelled = false;
    const render = async () => {
      setQuality((current) => ({ ...current, status: 'rendering', message: 'Rendering and verifying…' }));
      try {
        let modules = null;
        let modulePx = null;
        if (type === 'qr') {
          const drawn = drawQrCanvas(canvas, text, { size, ec, fg, bg });
          modules = drawn.modules;
          modulePx = drawn.scale;
          svgRef.current = qrToSvg(text, { fg, bg, ec, logo, logoSize });
          if (logo) {
            await new Promise((resolve, reject) => {
              const img = new Image();
              img.onload = () => {
                try {
                  const ctx = canvas.getContext('2d');
                  const side = (canvas.width * logoSize) / 100;
                  const origin = (canvas.width - side) / 2;
                  const pad = Math.max(6, canvas.width * 0.018);
                  ctx.fillStyle = bg;
                  ctx.fillRect(origin - pad, origin - pad, side + pad * 2, side + pad * 2);
                  ctx.drawImage(img, origin, origin, side, side);
                  resolve();
                } catch (error) {
                  reject(error);
                }
              };
              img.onerror = reject;
              img.src = logo;
            });
          }
        } else {
          drawBarcodeCanvas(canvas, type === 'code128' ? text : barcodeCheck.normalized, type, { fg, bg });
          svgRef.current = '';
        }
        if (cancelled || token !== renderTokenRef.current) return;
        const expected = type === 'qr' || type === 'code128' ? text : barcodeCheck.normalized;
        const { decodeCanvas } = await loadDecoder();
        if (cancelled || token !== renderTokenRef.current) return;
        const decoded = decodeCanvas(canvas);
        if (cancelled || token !== renderTokenRef.current) return;
        const details = [
          type === 'qr' ? `${modules} modules · ${modulePx}px per module · ${QUIET_ZONE_MODULES}-module quiet zone · ${ec} recovery` : 'Printed value included',
          `contrast ${contrast.ratio.toFixed(2)}:1`,
        ].join(' · ');
        if (decoded && decoded.text === expected) {
          setQuality({
            status: contrast.verdict === 'warn' ? 'warn' : 'ready',
            message:
              contrast.verdict === 'warn'
                ? `${contrast.message} Decode verified with ${decoded.decoder}.`
                : `Scan verified: ${decoded.decoder} read back the exact payload.`,
            details,
          });
        } else {
          setQuality({
            status: 'unverified',
            message:
              'This proof did not decode back to the exact payload, so export is blocked. ' +
              (logo ? 'Shrink the logo, raise recovery, or increase contrast.' : 'Increase contrast or output size.'),
            details,
          });
        }
      } catch (error) {
        if (cancelled || token !== renderTokenRef.current) return;
        svgRef.current = '';
        setQuality({
          status: 'error',
          message:
            type === 'qr'
              ? 'This payload is too large for a QR code at this recovery level. Shorten it or lower recovery.'
              : 'This payload could not be rendered as the selected barcode.',
          details: '',
        });
      }
    };
    render();
    return () => {
      cancelled = true;
    };
  }, [page, mode, text, type, fg, bg, size, ec, logo, logoSize, inputProblem, barcodeCheck.normalized, contrast]);

  const canExport = page === 'studio' && mode === 'single' && (quality.status === 'ready' || quality.status === 'warn');

  const mutate = (next) => {
    setStack((current) => [...current.slice(-19), { text, type, fg, bg, size, ec }]);
    setRedo([]);
    next();
  };
  const applySnapshot = (snapshot) => {
    setText(snapshot.text);
    setType(snapshot.type);
    setFg(snapshot.fg);
    setBg(snapshot.bg);
    setSize(snapshot.size);
    setEc(snapshot.ec);
  };
  const undo = () => {
    if (!stack.length) return;
    const previous = stack.at(-1);
    setRedo((current) => [{ text, type, fg, bg, size, ec }, ...current]);
    setStack((current) => current.slice(0, -1));
    applySnapshot(previous);
  };
  const redoIt = () => {
    if (!redo.length) return;
    setStack((current) => [...current, { text, type, fg, bg, size, ec }]);
    const next = redo[0];
    setRedo((current) => current.slice(1));
    applySnapshot(next);
  };

  const record = useCallback(() => {
    if (sensitive) return; // Wi-Fi codes are never written to history.
    setHistory((current) =>
      [{ id: uid(), text, type, at: Date.now() }, ...current.filter((x) => !(x.text === text && x.type === type))].slice(0, 50),
    );
  }, [sensitive, text, type]);

  const canvasBlob = () =>
    new Promise((resolve, reject) => {
      if (!canvasRef.current) {
        reject(new Error('Image unavailable'));
        return;
      }
      canvasRef.current.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error('Image unavailable'))),
        'image/png',
      );
    });

  const exportPng = async () => {
    if (!canExport) {
      notify('Finish a scan-verified code first');
      return;
    }
    try {
      const blob = await canvasBlob();
      record();
      downloadBlob(blob, `qrix-${type}-${Date.now()}.png`);
      notify('PNG downloaded');
    } catch {
      notify('Download failed. Please try again.');
    }
  };
  const exportSvg = () => {
    if (!canExport) {
      notify('Finish a scan-verified code first');
      return;
    }
    let svg = svgRef.current;
    if (type !== 'qr') {
      const node = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      try {
        JsBarcode(node, type === 'code128' ? text : barcodeCheck.normalized, {
          format: type === 'upc' ? 'UPC' : type === 'ean13' ? 'EAN13' : 'CODE128',
          lineColor: fg, background: bg, width: 3, height: 150, margin: 24,
          displayValue: true, font: 'Inter, system-ui, sans-serif', fontSize: 22,
        });
        svg = new XMLSerializer().serializeToString(node);
      } catch {
        svg = '';
      }
    }
    if (!svg) {
      notify('SVG is not ready yet');
      return;
    }
    record();
    downloadBlob(new Blob([svg], { type: 'image/svg+xml' }), `qrix-${type}-${Date.now()}.svg`);
    notify('SVG downloaded');
  };
  const exportVector = async (format) => {
    if (!canExport || type !== 'qr') {
      notify('PDF and EPS are available for scan-verified QR codes');
      return;
    }
    try {
      const logoRaster = logo ? await logoRasterFromDataUrl(logo) : null;
      const content =
        format === 'pdf'
          ? qrToPdf(text, { fg, bg, ec, logoRaster, logoSize })
          : qrToEps(text, { fg, bg, ec, logoRaster, logoSize });
      record();
      downloadBlob(
        new Blob([content], { type: format === 'pdf' ? 'application/pdf' : 'application/postscript' }),
        `qrix-${Date.now()}.${format}`,
      );
      notify(`${format.toUpperCase()} downloaded`);
    } catch {
      notify(`${format.toUpperCase()} export failed. Please try again.`);
    }
  };
  const copyImage = async () => {
    if (!canExport) {
      notify('Finish a scan-verified code first');
      return;
    }
    try {
      const blob = await canvasBlob();
      if (navigator.clipboard?.write && window.ClipboardItem) {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        notify('Image copied');
        return;
      }
      throw new Error('clipboard image unsupported');
    } catch {
      notify((await copyText(text)) ? 'Payload copied' : 'Copy is blocked by this browser');
    }
  };
  const share = async () => {
    if (!canExport) {
      notify('Finish a scan-verified code first');
      return;
    }
    try {
      const blob = await canvasBlob();
      const file = new File([blob], `qrix-${type}.png`, { type: 'image/png' });
      if (navigator.share && navigator.canShare?.({ files: [file] })) {
        await navigator.share({ title: 'QRix Minter code', text: 'Created with QRix Minter', files: [file] });
        notify('Share sheet opened');
      } else if (navigator.share) {
        await navigator.share({ title: 'QRix Minter code', text });
        notify('Share sheet opened');
      } else {
        await copyImage();
      }
    } catch (error) {
      if (error?.name !== 'AbortError') notify('Sharing is unavailable right now');
    }
  };

  const applyTemplate = (nextTemplate) => {
    setTemplate(nextTemplate);
    setFields(nextTemplate.id === 'wifi' ? { Security: 'WPA' } : {});
    setType('qr');
  };

  // --- Batch -------------------------------------------------------------
  const parsedBatch = useMemo(
    () => parseBatchInput(batch, { payloadColumn: batchColumn }),
    [batch, batchColumn],
  );
  const batchItems = batchSource === 'serial' ? buildSerialItems(serial) : parsedBatch.items;
  const labelSheet = LABEL_SHEETS.find((sheet) => sheet.id === labelSheetId) || LABEL_SHEETS[0];

  const generateBatch = async () => {
    if (batchBusy) return;
    if (contrast.verdict === 'blocked') {
      notify(contrast.message);
      return;
    }
    setBatchBusy(true);
    try {
      const { decodeCanvas } = await loadDecoder();
      const results = [];
      const batchSecrets = collectSensitiveValues(batchItems);
      for (const [index, item] of batchItems.entries()) {
        const check = validateBarcode(type, item.payload);
        if (!check.valid) {
          results.push({ ...item, index, error: check.message, filename: batchFilename(item, index, 'png', batchSecrets) });
          continue;
        }
        const canvas = document.createElement('canvas');
        try {
          if (type === 'qr') drawQrCanvas(canvas, item.payload, { size: 360, ec, fg, bg });
          else drawBarcodeCanvas(canvas, type === 'code128' ? item.payload : check.normalized, type, { fg, bg });
          const expected = type === 'qr' || type === 'code128' ? item.payload : check.normalized;
          const { decodeCanvas } = await loadDecoder();
          const decoded = decodeCanvas(canvas);
          const verified = Boolean(decoded && decoded.text === expected);
          results.push({
            ...item,
            index,
            url: canvas.toDataURL('image/png'),
            filename: batchFilename(item, index, 'png', batchSecrets),
            verified,
            error: verified ? '' : 'Did not decode back to the exact payload.',
          });
        } catch (error) {
          results.push({
            ...item, index,
            error: `Could not render this payload (${error?.message || 'unknown error'}).`,
            filename: batchFilename(item, index, 'png', batchSecrets),
          });
        }
        if (index % 40 === 39) await new Promise((resolve) => setTimeout(resolve, 0));
      }
      setBatchResults(results);
      const ok = results.filter((result) => result.url && result.verified).length;
      notify(`${ok} of ${results.length} codes minted and decode-verified`);
    } finally {
      setBatchBusy(false);
    }
  };

  const zipAll = async () => {
    const items = batchResults.filter((result) => result.url && result.verified);
    if (!items.length) {
      notify('There are no verified codes to export');
      return;
    }
    try {
      const zip = new JSZip();
      const fixedDate = new Date(2026, 0, 1);
      // Batch-wide redaction before any filename/manifest is written:
      // a secret from one row must not leak through another row.
      const exportRows = redactBatchExport(batchResults);
      for (const item of items) {
        zip.file(exportRows[item.index].filename, item.url.split(',')[1], { base64: true, date: fixedDate });
      }
      const csvCell = (value) => `"${String(value ?? '').replace(/"/g, '""')}"`;
      const manifest = [
        'index,filename,label,payload,decode_verified',
        ...exportRows.map((item) =>
          [item.index + 1, item.filename, csvCell(item.label || ''), csvCell(item.payload), item.verified ? 'yes' : 'no'].join(','),
        ),
      ].join('\n');
      zip.file('manifest.csv', manifest, { date: fixedDate });
      downloadBlob(await zip.generateAsync({ type: 'blob' }), 'qrix-batch.zip');
      notify(`ZIP downloaded: ${items.length} verified codes plus manifest.csv`);
    } catch {
      notify('ZIP export failed. Please try again.');
    }
  };

  // --- Projects, backup, clear -------------------------------------------
  const saveProject = () => {
    const name = projectName.trim() || (sensitive ? 'Untitled code' : text.slice(0, 42)) || 'Untitled code';
    const project = redactForStorage(
      {
        id: uid(), name, folder: projectFolder.trim() || 'Unfiled',
        text: sensitive ? '' : text, type, fg, bg, size, ec, logo, logoSize,
        templateId: template?.id || null, fields, at: Date.now(),
      },
      collectSensitiveValues({ text, fields, batch }),
    );
    setProjects((current) => [project, ...current].slice(0, 200));
    setProjectName('');
    notify(sensitive ? 'Project saved without the Wi-Fi password' : 'Project saved on this device');
  };
  const loadProject = (project) => {
    setType(project.type || 'qr');
    setFg(project.fg || '#111318');
    setBg(project.bg || '#ffffff');
    setSize(project.size || 420);
    setEc(project.ec || 'H');
    setLogo(project.logo || null);
    setLogoSize(project.logoSize || 18);
    const nextTemplate = TEMPLATES.find((t) => t.id === project.templateId) || null;
    setTemplate(nextTemplate);
    setFields(project.fields || {});
    if (!nextTemplate) setText(project.text || '');
    setMode('single');
    notify(`Loaded "${project.name}"`);
  };
  const exportBackup = () => {
    const redacted = redactForStorage(
      { projects, favorites: favorite, history },
      collectSensitiveValues({ text, fields, batch }),
    );
    const backup = {
      app: 'QRix Minter', version: 1, exportedAt: new Date().toISOString(),
      projects: redacted.projects,
      favorites: redacted.favorites.filter((entry) => entry.text !== ''),
      history: redacted.history.filter((entry) => entry.text !== ''),
    };
    downloadBlob(new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' }), 'qrix-backup.json');
    notify('Backup downloaded. Wi-Fi passwords are never included.');
  };
  const importBackup = async (file) => {
    try {
      const parsed = JSON.parse(await file.text());
      if (parsed?.app !== 'QRix Minter' || !Array.isArray(parsed.projects)) {
        notify('That file is not a QRix backup');
        return;
      }
      const redacted = redactForStorage(parsed, collectSensitiveValues({ text, fields, batch }));
      const imported = redacted.projects.filter((project) => project && project.id);
      setProjects((current) => {
        const known = new Set(current.map((project) => project.id));
        return [...imported.filter((project) => !known.has(project.id)), ...current].slice(0, 200);
      });
      if (Array.isArray(redacted.favorites)) {
        setFavorite((current) => [...redacted.favorites.filter((entry) => entry && entry.text !== ''), ...current].slice(0, 100));
      }
      notify(`Imported ${imported.length} projects`);
    } catch {
      notify('That backup could not be read');
    }
  };
  const clearLocalData = async () => {
    for (const key of ['qrixDraft', 'qrixHistory', 'qrixFavorites', 'qrixProjects', 'qrixTheme']) {
      try {
        localStorage.removeItem(key);
      } catch {
        // ignore
      }
    }
    if ('caches' in window) {
      const keys = await caches.keys();
      await Promise.all(keys.filter((key) => key.startsWith('qrix-')).map((key) => caches.delete(key)));
    }
    setHistory([]);
    setFavorite([]);
    setProjects([]);
    setScanResults([]);
    setBatchResults([]);
    setBatch('');
    setProjectName('');
    setProjectFolder('');
    setLogo(null);
    setFields({});
    setTemplate(null);
    setText('https://builtbysai.com/QRix-Minter/');
    setTheme('dark');
    notify('Local QRix data cleared from this device');
  };

  // --- Scanner -------------------------------------------------------------
  // One generation counter owns the camera. Every stop, page change, mode
  // change, source change, and unmount bumps it, so a getUserMedia promise
  // that resolves late (permission race) stops its tracks immediately and
  // never enables the camera without the explicit Start tap.
  const stopCamera = useCallback((nextStatus = 'idle') => {
    scanGenerationRef.current += 1;
    if (scanTimerRef.current) {
      clearTimeout(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      try {
        videoRef.current.pause();
      } catch {
        // ignore
      }
      videoRef.current.srcObject = null;
    }
    setTorchAvailable(false);
    setTorchOn(false);
    setScanStatus(nextStatus);
  }, []);

  const addScan = useCallback((value, scanType = 'qr', format = 'QR') => {
    const raw = String(value ?? '');
    if (raw === '') return false;
    const key = `${scanType}:${raw}`;
    const now = Date.now();
    const seen = lastSeenRef.current;
    const last = seen.get(key) || 0;
    for (const [seenKey, at] of seen) if (now - at > 10000) seen.delete(seenKey);
    seen.set(key, now);
    if (now - last < 1400) return false;
    setScanResults((current) =>
      [{ id: uid(), value: raw, type: scanType, format, at: now, inspect: inspectPayload(raw) }, ...current].slice(0, 100),
    );
    try {
      navigator.vibrate?.(30);
    } catch {
      // ignore
    }
    clearTimeout(scanHitTimerRef.current);
    setScanPulse(true);
    scanHitTimerRef.current = setTimeout(() => setScanPulse(false), 240);
    return true;
  }, []);

  const startCamera = async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      setScanStatus('unsupported');
      return;
    }
    stopCamera('starting');
    const generation = scanGenerationRef.current;
    const isCurrent = () => generation === scanGenerationRef.current;
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
        audio: false,
      });
    } catch (error) {
      if (isCurrent()) {
        setScanStatus(
          error?.name === 'NotAllowedError' || error?.name === 'PermissionDeniedError' ? 'denied' : 'unsupported',
        );
      }
      return;
    }
    if (!isCurrent() || !videoRef.current) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    streamRef.current = stream;
    videoRef.current.srcObject = stream;
    try {
      await videoRef.current.play();
    } catch {
      // playback can still start once frames arrive
    }
    if (!isCurrent()) {
      stream.getTracks().forEach((track) => track.stop());
      if (streamRef.current === stream) streamRef.current = null;
      return;
    }
    const track = stream.getVideoTracks()[0];
    const capabilities = track?.getCapabilities?.() || {};
    setTorchAvailable(Boolean(capabilities.torch));
    setScanStatus('scanning');
    const detector = await makeNativeDetector();
    if (!isCurrent()) return;
    const frameCanvas = document.createElement('canvas');
    const tick = async () => {
      if (!isCurrent()) return;
      const video = videoRef.current;
      if (video && video.readyState >= 2 && video.videoWidth > 0) {
        try {
          if (detector) {
            const found = await detector.detect(video);
            if (!isCurrent()) return;
            for (const item of found) {
              addScan(item.rawValue, SCAN_TYPE[item.format] || 'qr', SCAN_LABEL[item.format] || 'CODE');
            }
          } else {
            const scale = Math.min(1, 1280 / video.videoWidth);
            frameCanvas.width = Math.round(video.videoWidth * scale);
            frameCanvas.height = Math.round(video.videoHeight * scale);
            const ctx = frameCanvas.getContext('2d', { willReadFrequently: true });
            ctx.drawImage(video, 0, 0, frameCanvas.width, frameCanvas.height);
            const image = ctx.getImageData(0, 0, frameCanvas.width, frameCanvas.height);
            const { decodeRgba } = await loadDecoder();
            const decoded = decodeRgba(image.data, frameCanvas.width, frameCanvas.height);
            if (decoded && isCurrent()) addScan(decoded.text, decoded.type, decoded.format);
          }
        } catch {
          // a dropped frame is not an error; keep scanning
        }
      }
      if (isCurrent()) scanTimerRef.current = setTimeout(tick, 220);
    };
    tick();
  };

  const scanFile = async (event) => {
    const files = Array.from(event.target.files || []).slice(0, 24);
    event.target.value = '';
    if (!files.length) return;
    stopCamera('analyzing');
    let detected = 0;
    const detector = await makeNativeDetector();
    for (const file of files) {
      let bitmap = null;
      try {
        bitmap = await createImageBitmap(file);
        if (detector) {
          const found = await detector.detect(bitmap);
          if (found.length) {
            detected += found.length;
            for (const item of found) {
              addScan(item.rawValue, SCAN_TYPE[item.format] || 'qr', SCAN_LABEL[item.format] || 'CODE');
            }
            continue;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(bitmap, 0, 0);
        const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const { decodeRgba } = await loadDecoder();
        const decoded = decodeRgba(image.data, canvas.width, canvas.height);
        if (decoded) {
          detected += 1;
          addScan(decoded.text, decoded.type, decoded.format);
        }
      } catch {
        // unreadable image; counted as not found below
      } finally {
        bitmap?.close?.();
      }
    }
    setScanStatus(detected ? 'ready' : 'not-found');
  };

  // Stop the camera on every navigation away from the live scanner.
  useEffect(() => {
    if (page !== 'studio' || mode !== 'scan' || scanMethod !== 'camera') stopCamera();
  }, [page, mode, scanMethod, stopCamera]);
  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) stopCamera();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [stopCamera]);
  useEffect(
    () => () => {
      clearTimeout(scanHitTimerRef.current);
      stopCamera();
    },
    [stopCamera],
  );

  const openScanInStudio = (item) => {
    stopCamera();
    setTemplate(null);
    setFields({});
    setText(item.value);
    setType(item.type);
    setMode('single');
  };
  const copyScan = async (item) => {
    notify((await copyText(item.value)) ? 'Copied' : 'Copy is blocked by this browser');
  };
  const copyScanSession = async () => {
    if (!scanResults.length) return;
    const ok = await copyText([...scanResults].reverse().map((item) => item.value).join('\n'));
    notify(ok ? `${scanResults.length} scans copied` : 'Copy is blocked by this browser');
  };
  const clearScanSession = () => {
    setScanResults([]);
    lastSeenRef.current.clear();
  };
  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks?.()[0];
    if (!track) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({ advanced: [{ torch: next }] });
      setTorchOn(next);
    } catch {
      setTorchAvailable(false);
      setTorchOn(false);
    }
  };

  useEffect(() => {
    const onKey = (event) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      const key = event.key.toLowerCase();
      if (key === 'k') {
        event.preventDefault();
        setCommandOpen((value) => !value);
        return;
      }
      if (page !== 'studio') return;
      if (key === 'd') {
        event.preventDefault();
        if (mode === 'single') exportPng();
      }
      if (event.key === 'Enter' && mode === 'batch') {
        event.preventDefault();
        generateBatch();
      }
      if (['1', '2', '3', '4'].includes(event.key) && mode === 'single') {
        event.preventDefault();
        setType(TYPES[Number(event.key) - 1][0]);
      }
      if (key === 'z') {
        event.preventDefault();
        if (event.shiftKey) redoIt();
        else undo();
      }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  });

  const stats = useMemo(() => {
    const counts = history.reduce((acc, entry) => ((acc[entry.type] = (acc[entry.type] || 0) + 1), acc), {});
    return {
      total: history.length,
      top: Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] || '-',
      unique: new Set(history.map((entry) => entry.text)).size,
    };
  }, [history]);

  const projectFolders = useMemo(() => {
    const groups = new Map();
    for (const project of projects) {
      const folder = project.folder || 'Unfiled';
      if (!groups.has(folder)) groups.set(folder, []);
      groups.get(folder).push(project);
    }
    return [...groups.entries()];
  }, [projects]);

  return (
    <main className={page === 'studio' ? 'app-page' : 'landing-page'}>
      <div className="noise" />
      <header>
        <button className="brand" onClick={goHome} aria-label="QRix Minter home">
          <span className="mark"><QrCode /></span>
          <span>QRix <b>Minter</b></span>
        </button>
        <div className="header-actions">
          <span className="privacy"><ShieldCheck /> On-device &amp; private</span>
          {page === 'studio' && (
            <>
              <button className="icon" onClick={undo} disabled={!stack.length} aria-label="Undo"><Undo2 /></button>
              <button className="icon" onClick={redoIt} disabled={!redo.length} aria-label="Redo"><Redo2 /></button>
              <button className="command-trigger" onClick={() => setCommandOpen(true)} aria-label="Open keyboard shortcuts">
                <Command /><span>Shortcuts</span><kbd>⌘K</kbd>
              </button>
            </>
          )}
          <button className="install-head" onClick={install}><Download /> Install</button>
          <button className="icon" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')} aria-label="Toggle theme">
            {theme === 'dark' ? <Sun /> : <Moon />}
          </button>
        </div>
      </header>

      {page === 'home' ? (
        <Landing goStudio={goStudio} install={install} />
      ) : (
        <>

          <nav className="modebar" aria-label="Studio sections">
            {[
              ['single', QrCode, 'Create'],
              ['templates', Layers3, 'Templates'],
              ['batch', FileArchive, 'Batch'],
              ['scan', ScanLine, 'Scan'],
            ].map(([id, Icon, label]) => (
              <button
                key={id}
                className={mode === id ? 'active' : ''}
                aria-current={mode === id ? 'page' : undefined}
                onClick={() => setMode(id)}
              >
                <Icon /><span>{label}</span>
              </button>
            ))}
          </nav>

          {mode === 'templates' && (
            <section className="template-page">
              <div className="section-head">
                <div>
                  <span className="kicker">SMART PAYLOADS</span>
                  <h2>Start with intent, not syntax.</h2>
                  <p>Choose a format and QRix assembles the standards-friendly payload for you, with escaping and validation handled.</p>
                </div>
              </div>
              <div className="template-grid">
                {TEMPLATES.map((item) => (
                  <button
                    key={item.id}
                    className="template-card"
                    onClick={() => {
                      applyTemplate(item);
                      setMode('single');
                    }}
                  >
                    <span><item.icon /></span>
                    <b>{item.name}</b>
                    <small>{item.fields.map((field) => field.name).join(' · ')}</small>
                    <Plus />
                  </button>
                ))}
              </div>
            </section>
          )}

          {mode === 'scan' && (
            <section className="scan-page">
              <div className="scan-copy">
                <span className="kicker">SCAN &amp; INSPECT</span>
                <h2>Scan one.<br />Keep going.</h2>
                <p>
                  Every code is decoded on your device and shown before anything opens.
                  Redirect links are flagged with the service they point at, so you see
                  where a code really leads first.
                </p>
                <div className="scan-assurance">
                  <span><ShieldCheck /> Nothing auto-opens</span>
                  <span><WifiOff /> Works offline</span>
                </div>
              </div>
              <div className="scanner-shell">
                <div className="scan-tabs" role="tablist" aria-label="Scan source">
                  <button
                    role="tab"
                    aria-selected={scanMethod === 'camera'}
                    className={scanMethod === 'camera' ? 'active' : ''}
                    onClick={() => {
                      setScanMethod('camera');
                      setScanStatus('idle');
                    }}
                  >
                    <Camera /> Camera
                  </button>
                  <button
                    role="tab"
                    aria-selected={scanMethod === 'upload'}
                    className={scanMethod === 'upload' ? 'active' : ''}
                    onClick={() => {
                      stopCamera();
                      setScanMethod('upload');
                    }}
                  >
                    <ImageIcon /> Photos
                  </button>
                </div>
                {scanMethod === 'camera' ? (
                  <div className={`camera-stage ${scanStatus}${scanPulse ? ' scan-hit' : ''}`}>
                    <video ref={videoRef} muted playsInline aria-label="Camera preview" />
                    {scanStatus === 'scanning' && (
                      <>
                        <div className="finder" aria-hidden="true"><i /><i /><i /><i /></div>
                        <div className="scan-hud">
                          <span aria-live="polite">{scanResults.length} scanned</span>
                          <span className="scan-hud-actions">
                            {torchAvailable && (
                              <button className={torchOn ? 'on' : ''} onClick={toggleTorch} aria-label={torchOn ? 'Turn flashlight off' : 'Turn flashlight on'}>
                                <Zap />
                              </button>
                            )}
                            <button className="scan-stop" onClick={() => stopCamera()} aria-label="Stop camera">
                              <X />
                            </button>
                          </span>
                        </div>
                        <div className="scan-guide">{scanResults.length ? 'Aim at the next code' : 'Aim at a code'}</div>
                      </>
                    )}
                    {scanStatus !== 'scanning' && (
                      <div className="camera-empty">
                        <div><Camera /></div>
                        <b>
                          {scanStatus === 'starting'
                            ? 'Starting camera…'
                            : scanStatus === 'denied'
                              ? 'Camera blocked'
                              : scanStatus === 'unsupported'
                                ? 'Camera unavailable'
                                : 'Ready to scan'}
                        </b>
                        <p>
                          {scanStatus === 'denied'
                            ? 'Allow camera access in your browser, then try again.'
                            : scanStatus === 'unsupported'
                              ? 'This browser cannot open the camera. Use Photos instead.'
                              : 'The camera only starts when you tap Start, and stops the moment you leave this screen.'}
                        </p>
                        {scanStatus !== 'unsupported' && scanStatus !== 'starting' && (
                          <button className="primary" onClick={startCamera}>
                            {scanStatus === 'denied' ? <RefreshCw /> : <Camera />}
                            {scanStatus === 'denied' ? 'Try again' : 'Start scanning'}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                ) : (
                  <label className={`image-drop ${scanStatus}`}>
                    <input type="file" accept="image/*" multiple onChange={scanFile} aria-label="Choose photos to scan" />
                    <div><Upload /></div>
                    <b>
                      {scanStatus === 'analyzing'
                        ? 'Reading photos…'
                        : scanStatus === 'not-found'
                          ? 'No code found'
                          : scanStatus === 'ready'
                            ? 'Added to session'
                            : 'Scan saved images'}
                    </b>
                    <p>
                      {scanStatus === 'not-found'
                        ? 'Try a sharper image with the full code visible.'
                        : 'Choose one or more photos. Every code found joins this scan session.'}
                    </p>
                    <span className="choose-file">Choose photos</span>
                  </label>
                )}
                {scanResults.length > 0 && (
                  <div className="scan-session">
                    <div className="scan-session-head">
                      <div>
                        <b>{scanResults.length} scanned</b>
                        <span>Inspected on-device. Nothing opened.</span>
                      </div>
                      <div>
                        <button onClick={copyScanSession}><Copy /> Copy all</button>
                        <button onClick={clearScanSession}><Trash2 /> Clear</button>
                      </div>
                    </div>
                    <div className="scan-results">
                      {scanResults.map((item) => (
                        <article className="scan-result-card" key={item.id}>
                          <div className="scan-result-meta">
                            <span>{item.format}</span>
                            <span className={item.inspect.redirectDependent ? 'redirect-flag' : ''}>
                              {item.inspect.label}
                            </span>
                          </div>
                          <b className="scan-result-value">{item.value}</b>
                          {item.inspect.warning && (
                            <p className="scan-warning"><AlertTriangle /> {item.inspect.warning}</p>
                          )}
                          <div className="scan-result-actions">
                            <button onClick={() => copyScan(item)}><Copy /> Copy</button>
                            <button onClick={() => openScanInStudio(item)}><QrCode /> Open in studio</button>
                            {item.inspect.openUrl && (
                              <a href={item.inspect.openUrl} target="_blank" rel="noopener noreferrer">
                                <ExternalLink /> Open {item.inspect.host || 'link'}
                              </a>
                            )}
                          </div>
                        </article>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </section>
          )}

          {mode === 'single' && (
            <section className="studio">
              <aside className="controls controls-main">
                <div className="section-label" id="format-label">Code type</div>
                <div className="types" role="group" aria-labelledby="format-label">
                  {TYPES.map(([id, label, Icon], index) => (
                    <button
                      key={id}
                      onClick={() => mutate(() => setType(id))}
                      className={type === id ? 'active' : ''}
                      aria-pressed={type === id}
                    >
                      <Icon /><span>{label}</span><kbd>⌘{index + 1}</kbd>
                    </button>
                  ))}
                </div>

                {template && (
                  <div className="template-form">
                    <div className="row">
                      <div className="section-label">{template.name.toUpperCase()} TEMPLATE</div>
                      <button
                        className="text-btn"
                        onClick={() => {
                          setTemplate(null);
                          setFields({});
                        }}
                      >
                        Clear
                      </button>
                    </div>
                    {template.fields.map((field) => {
                      const fieldId = `template-${template.id}-${field.name}`;
                      if (field.type === 'select') {
                        return (
                          <label key={field.name} htmlFor={fieldId}>
                            {field.name}
                            <select
                              id={fieldId}
                              value={fields[field.name] || field.options[0][0]}
                              onChange={(event) => setFields({ ...fields, [field.name]: event.target.value })}
                            >
                              {field.options.map(([value, label]) => (
                                <option key={value} value={value}>{label}</option>
                              ))}
                            </select>
                          </label>
                        );
                      }
                      if (field.type === 'checkbox') {
                        return (
                          <label key={field.name} className="checkbox-row" htmlFor={fieldId}>
                            <input
                              id={fieldId}
                              type="checkbox"
                              checked={fields[field.name] === 'true'}
                              onChange={(event) =>
                                setFields({ ...fields, [field.name]: event.target.checked ? 'true' : '' })
                              }
                            />
                            {field.label || field.name}
                          </label>
                        );
                      }
                      return (
                        <label key={field.name} htmlFor={fieldId}>
                          {field.name}
                          <input
                            id={fieldId}
                            type={field.type}
                            inputMode={field.inputMode}
                            autoComplete={field.autoComplete || 'off'}
                            placeholder={field.placeholder || ''}
                            value={fields[field.name] || ''}
                            onChange={(event) => setFields({ ...fields, [field.name]: event.target.value })}
                          />
                          {field.hint && <small className="field-hint">{field.hint}</small>}
                        </label>
                      );
                    })}
                    {templateResult.errors.length > 0 && (
                      <p className="form-error" role="alert">{templateResult.errors[0]}</p>
                    )}
                  </div>
                )}

                <label className="payload" htmlFor="payload-input">
                  <span>Content</span>
                  <textarea
                    id="payload-input"
                    value={text}
                    rows={3}
                    onChange={(event) => {
                      if (template) {
                        setTemplate(null);
                        setFields({});
                      }
                      mutate(() => setText(event.target.value));
                    }}
                    placeholder="Paste a URL, text, or identifier…"
                    aria-describedby="payload-meta"
                  />
                  <small id="payload-meta">
                    {text.length} characters
                    <button
                      type="button"
                      onClick={() => {
                        setTemplate(null);
                        setFields({});
                        mutate(() => setText(''));
                      }}
                    >
                      Clear
                    </button>
                  </small>
                </label>
                {sensitive && (
                  <p className="privacy-note">
                    <ShieldCheck /> Wi-Fi codes are never saved to drafts, history, projects, or backups on this device.
                  </p>
                )}
              </aside>

              <section className="preview" aria-label="Live proof">
                <div className="preview-top">
                  <span>Your code</span>
                  <div>
                    <button onClick={() => setCompare(!compare)} className={compare ? 'on' : ''} aria-pressed={compare}>
                      <BarChart3 /> Compare
                    </button>
                    <span
                      className={`status ${quality.status === 'ready' ? 'good' : quality.status === 'invalid' || quality.status === 'unverified' || quality.status === 'error' ? 'bad' : ''}`}
                      aria-live="polite"
                    >
                      {quality.status === 'ready' ? (
                        <><Check /> Scan verified</>
                      ) : quality.status === 'warn' ? (
                        <><AlertTriangle /> Verified, low contrast</>
                      ) : quality.status === 'rendering' ? (
                        'Verifying…'
                      ) : (
                        <><AlertTriangle /> Not exportable</>
                      )}
                    </span>
                  </div>
                </div>
                <div className={`canvas-stage ${compare ? 'comparing' : ''}`}>
                  <div className={`code-wrap ${quality.status === 'invalid' || quality.status === 'error' ? 'code-empty' : ''}`}>
                    <canvas ref={canvasRef} role="img" aria-label={`Generated ${type.toUpperCase()} code proof`} />
                    {(quality.status === 'invalid' || quality.status === 'error') && (
                      <div className="empty-state">
                        <div><QrCode /></div>
                        <h3>{quality.status === 'error' ? 'This payload could not be rendered' : 'Awaiting a valid payload'}</h3>
                        <p>{quality.message}</p>
                      </div>
                    )}
                  </div>
                  {compare && quality.status !== 'invalid' && <Compare text={text} fg={fg} bg={bg} />}
                </div>
                {(sensitive || quality.status !== 'ready' || payloadInspect?.redirectDependent) && (
                  <div className="code-notes">
                    {sensitive && (
                      <p className="wifi-warning" role="note">
                        <AlertTriangle /> Anyone who scans this code gets the Wi-Fi password. Share it only where you would share the password.
                      </p>
                    )}
                    {(quality.status !== 'ready' || payloadInspect?.redirectDependent) && (
                      <div className="code-note" aria-live="polite">
                        {quality.status !== 'ready' && (
                          <p className={quality.status === 'warn' ? 'code-note-warn' : 'code-note-bad'}>
                            <AlertTriangle /> <span><b>{quality.message || 'Checking output…'}</b>{quality.details ? ` ${quality.details}` : ''}</span>
                          </p>
                        )}
                        {payloadInspect?.redirectDependent && (
                          <p className="code-note-warn">
                            <AlertTriangle /> <span>Redirect link: this payload points at <b>{payloadInspect.host}</b>, so that service controls where scanners land. The code itself is static, with no QRix redirect or tracking.</span>
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                )}
                <p className="guarantees">No account · Nothing uploaded · Works offline</p>
              </section>

              <aside className="download-col" aria-label="Download">
                <div className="section-label">Download</div>
                <div className={`quality ${quality.status === 'invalid' || quality.status === 'unverified' || quality.status === 'error' ? 'quality-bad' : ''}`} aria-live="polite">
                  {quality.status === 'ready' ? <ShieldCheck /> : <AlertTriangle />}
                  <div>
                    <b>{quality.message || 'Checking output…'}</b>
                    <span>{quality.details}</span>
                  </div>
                </div>
                <p className="static-note">
                  Static code: the destination is encoded directly in the pattern.
                  No QRix redirect, no scan tracking, no expiry. It keeps working
                  even if QRix disappears. For Wi-Fi codes, downloaded file names and metadata are redacted; the password lives only inside the code.
                  {payloadInspect?.redirectDependent && (
                    <span className="redirect-flag"> This payload itself points at a redirect service ({payloadInspect.host}), so that service controls where scanners land.</span>
                  )}
                </p>
                <div className="actions">
                  <button className="primary" disabled={!canExport} onClick={exportPng}>
                    <Download /> Download PNG <kbd>⌘D</kbd>
                  </button>
                  <details className="more-exports">
                    <summary aria-label="More export formats and actions">More formats</summary>
                    <div className="more-exports-grid">
                      <button disabled={!canExport} onClick={exportSvg}><Code2 /> SVG</button>
                      {type === 'qr' && (
                        <>
                          <button disabled={!canExport} onClick={() => exportVector('pdf')}>PDF</button>
                          <button disabled={!canExport} onClick={() => exportVector('eps')}>EPS</button>
                        </>
                      )}
                      <button disabled={!canExport} onClick={copyImage}><Copy /> Copy</button>
                      <button disabled={!canExport} onClick={share}><Share2 /> Share</button>
                      <button disabled={!canExport} onClick={() => window.print()}><Printer /> Print</button>
                    </div>
                  </details>
                </div>
              </aside>

              <aside className="controls controls-advanced">
                <button className="disclosure" aria-expanded={customize} onClick={() => setCustomize(!customize)}>
                  <span><Palette /> Appearance</span>
                  <ChevronDown className={customize ? 'flip' : ''} />
                </button>
                {customize && (
                  <div className="custom">
                    <span className="section-label">COLOR PAIRS</span>
                    <div className="swatches">
                      {PRESETS.map(([name, ink, paper]) => (
                        <button
                          key={name}
                          aria-label={`${name} color preset`}
                          title={name}
                          onClick={() => mutate(() => {
                            setFg(ink);
                            setBg(paper);
                          })}
                          style={{ '--a': ink, '--b': paper }}
                        />
                      ))}
                    </div>
                    <div className="color-row">
                      <label htmlFor="ink-color">
                        Ink
                        <input id="ink-color" type="color" value={fg} onChange={(event) => setFg(event.target.value)} />
                      </label>
                      <label htmlFor="paper-color">
                        Paper
                        <input id="paper-color" type="color" value={bg} onChange={(event) => setBg(event.target.value)} />
                      </label>
                    </div>
                    <p className={`contrast-readout ${contrast.verdict}`} aria-live="polite">
                      Contrast {contrast.ratio.toFixed(2)}:1
                      {contrast.verdict === 'blocked' ? ' · blocked' : contrast.verdict === 'warn' ? ' · low, 4.5:1 is safer' : ' · good'}
                    </p>
                    {type === 'qr' && (
                      <>
                        <label htmlFor="recovery-level">
                          Recovery
                          <select id="recovery-level" value={ec} onChange={(event) => setEc(event.target.value)}>
                            <option value="L">L · 7%</option>
                            <option value="M">M · 15%</option>
                            <option value="Q">Q · 25%</option>
                            <option value="H">H · 30%</option>
                          </select>
                        </label>
                        <label htmlFor="output-size">
                          Output size
                          <input
                            id="output-size"
                            type="range" min="240" max="1200" step="60" value={size}
                            onChange={(event) => setSize(Number(event.target.value))}
                          />
                          <small>{size}px target, snapped to whole modules</small>
                        </label>
                        <label className="upload">
                          <ImagePlus /> {logo ? 'Replace center logo' : 'Add center logo'}
                          <input
                            type="file" accept="image/*" aria-label="Upload center logo"
                            onChange={(event) => {
                              const file = event.target.files?.[0];
                              event.target.value = '';
                              if (!file) return;
                              const reader = new FileReader();
                              reader.onload = () => setLogo(reader.result);
                              reader.onerror = () => notify('That image could not be opened');
                              reader.readAsDataURL(file);
                            }}
                          />
                        </label>
                        {logo && (
                          <>
                            <label htmlFor="logo-size">
                              Logo size
                              <input
                                id="logo-size"
                                type="range" min="10" max="26" value={logoSize}
                                onChange={(event) => setLogoSize(Number(event.target.value))}
                              />
                              <small>{logoSize}% · included in PNG, SVG, PDF, and EPS</small>
                            </label>
                            <button className="text-btn" onClick={() => setLogo(null)}>Remove logo</button>
                          </>
                        )}
                      </>
                    )}
                  </div>
                )}

                <button className="disclosure" aria-expanded={historyOpen} onClick={() => setHistoryOpen(!historyOpen)}>
                  <span><History /> Recent work{history.length > 0 && <i>{history.length}</i>}</span>
                  <ChevronDown className={historyOpen ? 'flip' : ''} />
                </button>
                {historyOpen && (
                  <div className="history-list">
                    {[...favorite, ...history.filter((entry) => !favorite.some((fav) => fav.id === entry.id))]
                      .slice(0, 8)
                      .map((entry) => (
                        <div
                          key={entry.id}
                          role="button"
                          tabIndex="0"
                          onKeyDown={(event) => {
                            if (event.key === 'Enter' || event.key === ' ') {
                              event.preventDefault();
                              setTemplate(null);
                              setText(entry.text);
                              setType(entry.type);
                            }
                          }}
                          onClick={() => {
                            setTemplate(null);
                            setText(entry.text);
                            setType(entry.type);
                          }}
                        >
                          <button
                            aria-label={favorite.some((fav) => fav.id === entry.id) ? 'Remove favorite' : 'Add favorite'}
                            onClick={(event) => {
                              event.stopPropagation();
                              setFavorite((current) =>
                                current.some((fav) => fav.id === entry.id)
                                  ? current.filter((fav) => fav.id !== entry.id)
                                  : [entry, ...current],
                              );
                            }}
                          >
                            <Star fill={favorite.some((fav) => fav.id === entry.id) ? 'currentColor' : 'none'} />
                          </button>
                          <span><b>{entry.type}</b><small>{entry.text}</small></span>
                          <button
                            aria-label="Delete history item"
                            onClick={(event) => {
                              event.stopPropagation();
                              setHistory((current) => current.filter((item) => item.id !== entry.id));
                            }}
                          >
                            <Trash2 />
                          </button>
                        </div>
                      ))}
                    {!history.length && <p className="empty">Your exported codes will appear here. Wi-Fi codes are never saved.</p>}
                  </div>
                )}

                <div className="project-box">
                  <div className="section-label"><FolderOpen /> PROJECTS ON THIS DEVICE</div>
                  <div className="project-save">
                    <input
                      aria-label="Project name"
                      placeholder="Project name"
                      value={projectName}
                      onChange={(event) => setProjectName(event.target.value)}
                    />
                    <input
                      aria-label="Folder"
                      placeholder="Folder"
                      value={projectFolder}
                      onChange={(event) => setProjectFolder(event.target.value)}
                    />
                    <button onClick={saveProject}><Plus /> Save</button>
                  </div>
                  {projectFolders.map(([folder, items]) => (
                    <div className="project-folder" key={folder}>
                      <span>{folder}</span>
                      {items.map((project) => (
                        <div className="project-row" key={project.id}>
                          <button className="project-load" onClick={() => loadProject(project)}>
                            <b>{project.name}</b>
                            <small>{project.type.toUpperCase()}</small>
                          </button>
                          <button
                            aria-label={`Delete project ${project.name}`}
                            onClick={() => setProjects((current) => current.filter((item) => item.id !== project.id))}
                          >
                            <Trash2 />
                          </button>
                        </div>
                      ))}
                    </div>
                  ))}
                  {!projects.length && <p className="empty">Save a design to a local folder and reopen it later, offline.</p>}
                  <div className="backup-row">
                    <button onClick={exportBackup}><Download /> Export backup</button>
                    <label>
                      <Upload /> Import backup
                      <input
                        type="file" accept="application/json" aria-label="Import QRix backup"
                        onChange={(event) => {
                          const file = event.target.files?.[0];
                          event.target.value = '';
                          if (file) importBackup(file);
                        }}
                      />
                    </label>
                  </div>
                  <button className="clear-data" onClick={clearLocalData}>
                    <Trash2 /> Clear local data
                  </button>
                  <p className="privacy-note">
                    Drafts, history, favorites, and projects live only in this browser.
                    Wi-Fi passwords are never stored. <a href={`${import.meta.env.BASE_URL}privacy.html`}>Privacy policy</a>
                  </p>
                </div>
              </aside>
            </section>
          )}

          {mode === 'batch' && (
            <section className="batch-page">
              <div className="batch-input">
                <span className="kicker">BATCH MINT</span>
                <h2>From list to labels<br />in one clean pass.</h2>
                <p>
                  Paste one value per line, drop a CSV with headers and quoted fields,
                  or generate a serial run. Every code is decode-verified before it
                  can enter the ZIP. Limit {BATCH_LIMIT} per batch, always shown, never silent.
                </p>
                <div className="batch-source" role="tablist" aria-label="Batch source">
                  <button role="tab" aria-selected={batchSource === 'list'} className={batchSource === 'list' ? 'active' : ''} onClick={() => setBatchSource('list')}>
                    List / CSV
                  </button>
                  <button role="tab" aria-selected={batchSource === 'serial'} className={batchSource === 'serial' ? 'active' : ''} onClick={() => setBatchSource('serial')}>
                    Serial run
                  </button>
                </div>
                {batchSource === 'list' ? (
                  <>
                    <div
                      className="drop"
                      onDragOver={(event) => event.preventDefault()}
                      onDrop={(event) => {
                        event.preventDefault();
                        const file = event.dataTransfer.files?.[0];
                        if (!file) return;
                        const reader = new FileReader();
                        reader.onload = () => {
                          setBatch(String(reader.result));
                          setBatchColumn(null);
                        };
                        reader.onerror = () => notify('That file could not be opened');
                        reader.readAsText(file);
                      }}
                    >
                      <Upload /><b>Drop a list here</b><span>CSV or TXT</span>
                      <label>
                        Browse
                        <input
                          type="file" accept=".txt,.csv" aria-label="Choose a CSV or text file"
                          onChange={(event) => {
                            const file = event.target.files?.[0];
                            event.target.value = '';
                            if (!file) return;
                            const reader = new FileReader();
                            reader.onload = () => {
                              setBatch(String(reader.result));
                              setBatchColumn(null);
                            };
                            reader.onerror = () => notify('That file could not be opened');
                            reader.readAsText(file);
                          }}
                        />
                      </label>
                    </div>
                    <textarea
                      aria-label="Batch values, one per line or CSV"
                      value={batch}
                      onChange={(event) => setBatch(event.target.value)}
                    />
                    {parsedBatch.columns.length > 1 && (
                      <label className="column-picker" htmlFor="batch-column">
                        Payload column
                        <select
                          id="batch-column"
                          value={parsedBatch.payloadColumn}
                          onChange={(event) => setBatchColumn(Number(event.target.value))}
                        >
                          {parsedBatch.columns.map((column, index) => (
                            <option key={`${column}-${index}`} value={index}>
                              {column || `Column ${index + 1}`}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    <p className="batch-count" aria-live="polite">
                      {parsedBatch.total} rows found · {parsedBatch.accepted} accepted
                      {parsedBatch.overLimit > 0 &&
                        ` · ${parsedBatch.overLimit} over the ${BATCH_LIMIT} limit and NOT included`}
                      {parsedBatch.hasHeader ? ' · header row detected' : ''}
                    </p>
                  </>
                ) : (
                  <div className="serial-form">
                    {[
                      ['prefix', 'Prefix', 'text'],
                      ['start', 'Start at', 'number'],
                      ['count', 'Count', 'number'],
                      ['pad', 'Zero-pad to', 'number'],
                      ['suffix', 'Suffix', 'text'],
                    ].map(([key, label, inputType]) => (
                      <label key={key} htmlFor={`serial-${key}`}>
                        {label}
                        <input
                          id={`serial-${key}`}
                          type={inputType}
                          value={serial[key]}
                          onChange={(event) =>
                            setSerial({
                              ...serial,
                              [key]: inputType === 'number' ? Number(event.target.value) : event.target.value,
                            })
                          }
                        />
                      </label>
                    ))}
                    <p className="batch-count" aria-live="polite">
                      {batchItems.length} serial codes
                      {batchItems.length > 0 && `: ${batchItems[0].payload} … ${batchItems.at(-1).payload}`}
                    </p>
                  </div>
                )}
                <div className="batch-format">
                  <span className="section-label">FORMAT</span>
                  <div className="types types-compact" role="group" aria-label="Batch format">
                    {TYPES.map(([id, label, Icon]) => (
                      <button key={id} className={type === id ? 'active' : ''} aria-pressed={type === id} onClick={() => setType(id)}>
                        <Icon /><span>{label}</span>
                      </button>
                    ))}
                  </div>
                </div>
                <div className="batch-foot">
                  <span>{batchItems.length} items</span>
                  <button className="primary" disabled={!batchItems.length || batchBusy} onClick={generateBatch}>
                    <QrixSpark /> {batchBusy ? 'Minting…' : 'Mint all'}
                  </button>
                </div>
              </div>
              <div className="batch-output">
                <div className="row">
                  <h3>Output</h3>
                  {batchResults.length > 0 && (
                    <div>
                      <label className="label-picker" htmlFor="label-sheet">
                        Labels
                        <select id="label-sheet" value={labelSheetId} onChange={(event) => setLabelSheetId(event.target.value)}>
                          {LABEL_SHEETS.map((sheet) => (
                            <option key={sheet.id} value={sheet.id}>{sheet.name}</option>
                          ))}
                        </select>
                      </label>
                      <button onClick={() => window.print()}><Printer /> Print sheet</button>
                      <button onClick={zipAll}><FileArchive /> Download ZIP</button>
                    </div>
                  )}
                </div>
                {batchResults.length > 0 && (
                  <p className="batch-count" aria-live="polite">
                    {batchResults.filter((result) => result.verified).length} decode-verified ·{' '}
                    {batchResults.filter((result) => !result.verified).length} failed and excluded from the ZIP
                  </p>
                )}
                <div
                  className="result-grid label-grid"
                  style={{
                    '--label-cols': labelSheet.columns,
                    '--label-w': `${labelSheet.labelWidthIn}in`,
                    '--label-h': `${labelSheet.labelHeightIn}in`,
                    '--sheet-margin-top': `${labelSheet.marginTopIn}in`,
                    '--sheet-margin-left': `${labelSheet.marginLeftIn}in`,
                    '--label-gap-x': `${labelSheet.gapXIn}in`,
                    '--label-gap-y': `${labelSheet.gapYIn}in`,
                  }}
                >
                  {batchResults.map((result) => (
                    <article key={`${result.index}-${result.payload}`} className={result.verified ? '' : 'error'}>
                      {result.url ? (
                        <img src={result.url} alt={`Generated code for ${result.payload}`} />
                      ) : (
                        <X aria-hidden="true" />
                      )}
                      <span>{String(result.index + 1).padStart(3, '0')}</span>
                      <b>{result.label || result.payload}</b>
                      {result.error && <small className="result-error">{result.error}</small>}
                      {result.url && result.verified && (
                        <button aria-label={`Download ${result.filename}`} onClick={() => download(result.url, result.filename)}>
                          <Download />
                        </button>
                      )}
                    </article>
                  ))}
                </div>
                {!batchResults.length && (
                  <div className="batch-empty">
                    <Layers3 />
                    <p>Your minted batch will appear here, each code decode-verified.</p>
                  </div>
                )}
              </div>
            </section>
          )}
        </>
      )}

      <footer>
        <span>QRix Minter <b>© 2026</b></span>
        <span>Static codes. No redirects, no tracking, everything on your device.</span>
        <span>
          <a href={`${import.meta.env.BASE_URL}privacy.html`}>Privacy</a> · Built by Hans Sai
        </span>
      </footer>
      {commandOpen && (
        <CommandPalette
          close={() => setCommandOpen(false)}
          actions={{ exportPng, copyImage, share, setMode }}
        />
      )}
      {toast && (
        <div className="toast" role="status">
          <Check />{toast}
        </div>
      )}
    </main>
  );
}

function Compare({ text, fg, bg }) {
  const ref = useRef(null);
  useEffect(() => {
    try {
      JsBarcode(ref.current, text, {
        format: 'CODE128', lineColor: fg, background: bg, height: 110, displayValue: false,
      });
    } catch {
      // payload not representable in Code 128; leave the proof blank
    }
  }, [text, fg, bg]);
  return (
    <div className="code-wrap">
      <canvas ref={ref} role="img" aria-label="Code 128 comparison proof" />
      <span>QRIX / CODE128</span>
    </div>
  );
}

function CommandPalette({ close, actions }) {
  useEffect(() => {
    const onKey = (event) => {
      if (event.key === 'Escape') close();
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [close]);
  const run = (fn) => {
    close();
    fn();
  };
  return (
    <div className="command-backdrop" onMouseDown={(event) => event.target === event.currentTarget && close()}>
      <section className="command-card" role="dialog" aria-modal="true" aria-label="Shortcuts and quick actions">
        <div className="command-head">
          <span><Command /> Quick actions</span>
          <button onClick={close} aria-label="Close"><X /></button>
        </div>
        <div className="command-actions">
          <button onClick={() => run(actions.exportPng)}>
            <Download /><span><b>Download PNG</b><small>Save the current code</small></span><kbd>⌘D</kbd>
          </button>
          <button onClick={() => run(actions.copyImage)}>
            <Copy /><span><b>Copy image</b><small>Copy or fall back to payload</small></span>
          </button>
          <button onClick={() => run(actions.share)}>
            <Share2 /><span><b>Share code</b><small>Open your device share sheet</small></span>
          </button>
          <button onClick={() => run(() => actions.setMode('batch'))}>
            <FileArchive /><span><b>Open batch mode</b><small>Mint a list of codes</small></span><kbd>⌘↵</kbd>
          </button>
        </div>
        <div className="shortcut-list">
          <span>SWITCH FORMAT</span>
          {['QR Code', 'Code 128', 'UPC-A', 'EAN-13'].map((name, index) => (
            <div key={name}><b>{name}</b><kbd>⌘{index + 1}</kbd></div>
          ))}
          <div><b>Undo / redo</b><kbd>⌘Z / ⇧⌘Z</kbd></div>
          <div><b>Close this panel</b><kbd>ESC</kbd></div>
        </div>
      </section>
    </div>
  );
}

function FlowField({ variant = 'cta' }) {
  const ref = useRef(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas.getContext('2d');
    let raf;
    const hash = (x, y) => {
      const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
      return n - Math.floor(n);
    };
    const fade = (t) => t * t * (3 - 2 * t);
    const noise = (x, y) => {
      const xi = Math.floor(x);
      const yi = Math.floor(y);
      const xf = x - xi;
      const yf = y - yi;
      const u = fade(xf);
      const v = fade(yf);
      const a = hash(xi, yi);
      const b = hash(xi + 1, yi);
      const c = hash(xi, yi + 1);
      const d = hash(xi + 1, yi + 1);
      return (a + (b - a) * u) * (1 - v) + (c + (d - c) * u) * v;
    };
    const draw = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(devicePixelRatio || 1, 2);
      canvas.width = rect.width * dpr;
      canvas.height = rect.height * dpr;
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, rect.width, rect.height);
      ctx.lineWidth = variant === 'hero' ? 1.15 : 0.95;
      const count = variant === 'hero' ? 72 : 54;
      for (let seed = 0; seed < count; seed += 1) {
        let x = hash(seed, 9) * rect.width;
        let y = hash(seed, 17) * rect.height;
        ctx.beginPath();
        ctx.moveTo(x, y);
        for (let step = 0; step < 72; step += 1) {
          const angle = noise(x * 0.004, y * 0.004) * Math.PI * 4.5;
          x += Math.cos(angle) * 5;
          y += Math.sin(angle) * 5;
          ctx.lineTo(x, y);
        }
        const alpha = (variant === 'hero' ? 0.05 : 0.075) + hash(seed, 3) * (variant === 'hero' ? 0.11 : 0.14);
        ctx.strokeStyle = `rgba(255,91,53,${alpha})`;
        ctx.stroke();
      }
    };
    draw();
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(draw);
    });
    observer.observe(canvas);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [variant]);
  return <canvas className={`flow-field ${variant}`} ref={ref} aria-hidden="true" />;
}

function Landing({ goStudio, install }) {
  return (
    <>
      <section className="landing-hero">
        <FlowField variant="hero" />
        <div className="hero-copy">
          <span className="eyebrow"><QrixSpark /> FREE FOREVER · NO ACCOUNT · NO REDIRECTS</span>
          <h1>One tiny square.<br /><em>Endless connections.</em></h1>
          <p>
            Design QR codes and barcodes that are decode-verified before export,
            encoded directly with no hosted redirect, and created entirely on
            your device.
          </p>
          <div className="hero-actions">
            <button className="primary cta-type" onClick={goStudio}>Open the studio <ArrowRight /></button>
            <button onClick={install}><Download /> Install the app</button>
          </div>
          <div className="trust">
            <span><Check /> No account</span>
            <span><Check /> No uploads</span>
            <span><Check /> Works offline</span>
            <span><Check /> Never expires</span>
          </div>
        </div>
        <div className="hero-art" aria-label="Decorative QR code preview">
          <div className="orbit one">WIFI</div>
          <div className="orbit two">SVG</div>
          <div className="mint-card">
            <div className="mini-qr">
              {Array.from({ length: 81 }, (_, i) => (
                <i
                  key={i}
                  className={
                    (i % 9 < 3 && Math.floor(i / 9) < 3) ||
                    (i % 9 > 5 && Math.floor(i / 9) < 3) ||
                    (i % 9 < 3 && Math.floor(i / 9) > 5) ||
                    [13, 22, 31, 39, 41, 48, 50, 58, 60, 67, 69, 70, 71, 75, 77, 79].includes(i)
                      ? 'on'
                      : ''
                  }
                />
              ))}
            </div>
            <span>QRIX / READY</span>
          </div>
        </div>
      </section>
      <section className="landing-features">
        <div className="feature-lead">
          <span className="kicker">BUILT DIFFERENT</span>
          <h2>A complete code studio,<br />without the subscription.</h2>
        </div>
        <div className="feature-grid">
          <article>
            <ShieldCheck /><b>Scan-verified exports</b>
            <p>Every proof is decoded back to the exact payload before download. Contrast, quiet zone, and module size are measured, not assumed.</p>
          </article>
          <article>
            <Layers3 /><b>Smart templates</b>
            <p>Wi-Fi, contacts, events, email, SMS, and locations with correct escaping. Wi-Fi passwords are never saved.</p>
          </article>
          <article>
            <FileArchive /><b>Batch and labels</b>
            <p>CSV with quoted fields, serial runs, Avery label sheets, and a ZIP with a manifest. Up to 500 codes, limits always shown.</p>
          </article>
          <article>
            <ScanLine /><b>Scan and inspect</b>
            <p>Decode existing codes without opening them. Redirect links are flagged with the service they point at.</p>
          </article>
        </div>
      </section>
      <section className="landing-cta">
        <FlowField />
        <div>
          <span className="eyebrow"><Zap /> ZERO SETUP</span>
          <h2>Ready when you are.</h2>
          <p>Open the studio and mint your first scan-verified code in seconds.</p>
        </div>
        <button className="primary cta-type" onClick={goStudio}>Start minting <ArrowRight /></button>
      </section>
    </>
  );
}

createRoot(document.getElementById('root')).render(
  <AppBoundary>
    <App />
  </AppBoundary>,
);
