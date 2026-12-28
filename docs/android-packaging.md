# Android packaging preparation

Status: prepared, not published. No credentials have been created, no
Play Console enrollment, no fees paid, and no real-device acceptance is
claimed. Everything below is ready for Hans to approve before any of
that happens.

## Recommended route: Trusted Web Activity (TWA)

QRix is already an installable PWA with a manifest, icons, offline
service worker, and camera/file/share flows that work in Chrome. A TWA
wraps the hosted PWA in a thin Android shell (Bubblewrap or PWABuilder),
which keeps one codebase and lets web updates ship without store
review for content changes.

Requirements checklist:

- [x] Web app manifest with name, icons (192/512, maskable), start URL,
      scope, display standalone: `public/manifest.webmanifest`
- [x] Service worker with offline shell: `public/sw.js`
- [x] HTTPS hosting: builtbysai.com/QRix-Minter/
- [x] Privacy policy page: `public/privacy.html`
      (https://builtbysai.com/QRix-Minter/privacy.html once deployed)
- [ ] Digital Asset Links: host
      `https://builtbysai.com/.well-known/assetlinks.json` naming the
      Android package and the signing certificate SHA-256 fingerprint.
      This must wait until a signing key exists; the fingerprint comes
      from that key, so no placeholder file should be published.
      Template once the key exists:

      ```json
      [{
        "relation": ["delegate_permission/common.handle_all_urls"],
        "target": {
          "namespace": "android_app",
          "package_name": "com.builtbysai.qrix",
          "sha256_cert_fingerprints": ["<signing cert SHA-256>"]
        }
      }]
      ```

- [ ] Target API 36+ for the AAB (Play requirement for new apps);
      Bubblewrap generates this from the manifest.
- [ ] Signed test APK for direct device testing, then a signed AAB for
      Play. Signing keys are created by Hans and stored outside the
      repo; never commit a keystore.

## Alternative: Capacitor shell

Only worth it if QRix later needs native plugins beyond what the web
platform offers (it does not today: camera via getUserMedia, files via
input/share, offline via service worker). Capacitor would add a second
build to maintain and store-review latency for every fix. Not
recommended now.

## Data Safety draft (Play Console form)

- Data collected: none. QRix has no account, no analytics, no ads, and
  no server that receives user content.
- Data shared: none.
- Camera: used only when the user taps Start scanning; frames are
  processed on-device and never uploaded or stored.
- Photos/files: user-selected images are read on-device for scanning;
  exports are saved only where the user chooses.
- Local storage: drafts/history/projects stay in app storage on the
  device; Wi-Fi passwords are never stored. Clear-local-data deletes
  them.
- Encryption in transit: the hosted PWA is HTTPS-only; no user content
  is transmitted.

## Real-device test plan (to run after Hans approves a test APK)

On a physical Android phone, with synthetic codes only:

1. Install the signed test APK; confirm the TWA opens full-screen with
   no browser chrome (asset links verified).
2. Camera: grant permission, scan printed/screen codes, stop via Stop,
   Home, mode switch, and app switch; confirm the camera indicator
   turns off each time. Deny permission and confirm recovery copy.
3. Files: scan from Photos, export PNG/SVG/PDF, share to another app.
4. Offline: airplane mode cold start; create, verify, export, scan a
   saved image.
5. Back navigation: Android back from studio returns sensibly and never
   leaves the camera running.
6. Rotation and split-screen: proof stays visible and usable.

Until those pass on a real device and Fox reviews the results, QRix
must not claim Android acceptance.
