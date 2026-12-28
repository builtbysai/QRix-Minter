# Competitor research (December 27, 2026)

What the five named services sell, and what QRix takes from each without
copying the parts that conflict with being free, local-first, and
redirect-independent. Vendor claims below are from their public pages and
recent independent comparisons; prices change, so treat figures as dated
snapshots, not quotes.

## QR TIGER

- Dynamic codes are the product: free tier has 3 dynamic codes with 500
  scans each and a logo popup on scan; paid tiers scale dynamic-code
  count, bulk batches (up to 3,000), API, geofencing, retargeting pixels,
  password/expiry, and smart multi-URL routing.
- Static codes are unlimited and free, which confirms the static/dynamic
  split QRix is built on: static never expires, dynamic depends on the
  subscription staying alive.
- Taken: bulk scale expectations, template breadth. Rejected: scan
  tracking, retargeting, hosted redirects, ad popups.

Sources: qrcode-tiger.com dynamic pricing explainer; independent pricing
reads dated October-November 2026.

## Uniqode

- Enterprise dynamic platform: edit-after-print via short redirect,
  Smart Rules (location/device/language/time routing), scan analytics
  with GPS, GA4/Meta Pixel, bulk CSV/XLSX (15 to 5,000 per batch by
  tier), folders/organizations, GS1 codes, JPEG/PNG/SVG/PDF/EPS export,
  and a realtime scannability score.
- The scannability score is the idea worth matching honestly: QRix now
  measures contrast, quiet zone, and module size and requires an actual
  decode of the exact payload, which is stronger than a score.
- Taken: vector format set (SVG/PDF/EPS), bulk-with-manifest discipline,
  folder organization (local project folders). Rejected: analytics,
  pixels, conditional routing, accounts.

Sources: uniqode.com dynamic generator and comparison pages, read
December 2026.

## Flowcode

- Brand-first dynamic codes with a patented circular design, Flowpage
  landing pages, Flowlytics analytics, smart routing, and enterprise
  conversion tooling. Free tier: 2 dynamic codes, analytics capped at
  500 recorded scans.
- Taken: the lesson that design quality and print templates drive scan
  rates; QRix keeps its own visual identity and adds Avery label sheets.
  Rejected: proprietary code shapes (standard QR scans everywhere),
  hosted landing pages, identity/graph tracking.

Sources: support.flowcode.com; independent Flowcode comparisons,
October-December 2026.

## QR Code Chimp

- Value dynamic platform: 10 free dynamic codes with no ads, bulk
  uploads up to 10,000 per batch recommended, folders, subaccounts,
  white-label custom domains, forms, digital business cards, API
  workflows.
- Taken: folders as a first-class organizing idea (implemented locally),
  generous batch limits with honest counting. Rejected: subaccounts,
  hosted forms/cards, white-label redirect domains as a service. The
  bring-your-own-domain design in `bring-your-own-domain.md` covers the
  legitimate self-host version.

Sources: qrcodechimp.com comparison and product pages, read December
2026.

## QRCode Monkey

- The closest free analog: unlimited static codes, no account, no
  watermark, logo upload with background removal, shape/gradient design,
  PNG/SVG/PDF/EPS export. Its own documentation states logo and design
  settings carry into PNG and SVG but not PDF/EPS.
- QRix now beats that specific gap: the logo is embedded in all four
  formats and every format's proof is decode-verified. QRCode Monkey has
  no batch, scanner, history, or projects; QRix has all four locally.
- Taken: free static generosity as the baseline, vector completeness.
  Rejected: nothing structural; it is the model competitor.

Sources: qrcode-monkey.com, read December 2026.

## QRix position

Free forever, static and direct by default, local-first, decode-verified
exports, batch/labels/projects/scanner on-device. Editable destinations
are only offered as a bring-your-own-domain self-host export where the
user owns the hosting and its permanence. QRix does not promise
unlimited permanent dynamic redirects, because no one can honestly
promise that for free.
