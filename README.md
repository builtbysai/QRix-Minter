# QRix Minter

A free, local-first QR code and barcode studio that runs entirely on your
device. Codes are static: the destination is encoded directly in the
pattern, with no hosted redirect, no scan tracking, no account, and no
expiry. Every export is decode-verified against the exact payload before
download is enabled.

**Live app:** [builtbysai.com/QRix-Minter](https://builtbysai.com/QRix-Minter/)

<p align="center"><img src="assets/hero.svg" width="800" alt="QRix Minter: free, local-first QR and barcode studio"></p>

<p align="center"><img src="assets/studio-preview.png" width="800" alt="Screenshot of the QRix Minter studio with a generated QR code"></p>

## Highlights

- QR Code, Code 128, UPC-A, and EAN-13 with check-digit validation
- Scan-verified proof: contrast ratio, module size, and quiet zone are
  measured, and a decoder must read back the exact payload before export
- Smart templates for URLs, Wi-Fi, vCards, events, email, SMS, and geo,
  with standard escaping and validation. Wi-Fi passwords are never saved
  to drafts, history, projects, or backups
- Center logos carried consistently into PNG, SVG, PDF, and EPS exports
- Batch by paste, CSV upload (quoted fields, headers, column picker), or
  serial runs; up to 500 codes with the limit always shown, deterministic
  filenames, a ZIP manifest, and Avery label sheets (5160, 5163, 5164,
  22806) plus a plain sheet
- Scan and inspect existing codes by camera or photo without opening
  anything automatically; redirect-service links are flagged with the
  host they point at
- Local project folders, import/export backup, clear-local-data control,
  history, favorites, undo/redo, and keyboard shortcuts
- Installable PWA that works offline; the service worker only touches
  QRix-owned caches on the shared origin

## Run locally

```bash
npm install
npm run dev
```

Production build: `npm run build`.

## Tests

```bash
npm test                  # unit tests for payloads, CSV, contrast, vectors
npm run benchmark:decode  # 80-case decode benchmark (jsQR + multi-scale ZXing)
npm run build && npm run test:browser   # Chromium regression suite
```

The browser suite needs a Chromium binary; set `CHROME_PATH` if it is not
in the Playwright cache or a standard system path.

## Keyboard shortcuts

- `Ctrl/Cmd + 1-4`: switch code type
- `Ctrl/Cmd + D`: download PNG
- `Ctrl/Cmd + Enter`: generate a batch
- `Ctrl/Cmd + Z`: undo
- `Ctrl/Cmd + Shift + Z`: redo

## Docs

- [Competitor research](docs/competitor-research.md): what QR TIGER,
  Uniqode, Flowcode, QR Code Chimp, and QRCode Monkey do, and what QRix
  deliberately does instead
- [Bring-your-own-domain editable codes](docs/bring-your-own-domain.md):
  a self-host design for people who need editable destinations
- [Android packaging](docs/android-packaging.md): TWA/APK/AAB options,
  privacy and Data Safety preparation
- [Privacy policy](public/privacy.html)

Built by **Hans Sai**.
