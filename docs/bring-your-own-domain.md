# Editable codes, bring-your-own-domain design

QRix codes are static by default: the destination is encoded directly,
so nothing can expire, be tracked, or be held hostage by a subscription.
Some people genuinely need to change a destination after printing. The
honest free way to do that is a redirect on a domain the user owns and
hosts. This document designs that export. It is a design, not a hosted
service: QRix will not run redirects for anyone.

## How it would work

1. The user enters a domain they control, for example `go.example.com`,
   and a short slug, for example `menu`.
2. QRix generates a static QR code pointing at
   `https://go.example.com/menu` (the user's own URL, encoded directly).
3. QRix exports a small redirect bundle the user deploys to their own
   hosting:
   - `_redirects` (Netlify/Cloudflare Pages style):
     `/menu https://destination.example/current-menu 302`
   - `vercel.json` rewrites/redirects equivalent.
   - A plain `menu/index.html` meta-refresh page for any static host.
   - An nginx/Apache snippet for self-managed servers.
4. To change the destination, the user edits one line in their own
   hosting and redeploys. The printed code never changes.

## Responsibility, stated plainly in the UI

- The code works only while the user keeps the domain registered and
  the redirect hosted. If either lapses, scanners land nowhere. QRix
  cannot prevent that and must say so before export.
- The user is responsible for the destination's content and for any
  analytics they add on their own domain.
- QRix never sees scans, because scans go to the user's domain, not
  QRix.
- A static direct code remains the recommended choice whenever the
  destination is stable.

## Guardrails

- No QRix-operated short domain, ever. That would recreate the
  subscription-hostage model this design exists to avoid.
- The export warns when the slug URL is long enough to push the QR to a
  dense version, and the usual decode verification still applies.
- The scan inspector already flags known redirect services; a user's
  own domain reads as a normal website, which is accurate.
