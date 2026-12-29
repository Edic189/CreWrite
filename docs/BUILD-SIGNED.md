# Building a signed & notarized macOS release

By default `npm run tauri build` produces an **unsigned** app. To ship a
"professional" build that opens with no Gatekeeper warnings on other Macs, it
must be **code-signed with a Developer ID and notarized by Apple**.

Tauri does both automatically — it just needs a certificate in your keychain and
a few environment variables at build time. **No secrets are stored in this repo:**
the app-specific password lives only in your shell.

## One-time setup

### 1. Apple Developer Program
Requires a paid membership ($99/yr) at <https://developer.apple.com>.

### 2. Create a "Developer ID Application" certificate
This is the piece that actually signs the app — the membership alone isn't enough.

- **Easiest (Xcode):** Xcode → **Settings → Accounts** → select your Apple ID →
  **Manage Certificates…** → **＋** → **Developer ID Application**.
  This creates the certificate *and its private key* in your login keychain.
- Verify it's installed:
  ```bash
  security find-identity -v -p codesigning
  ```
  You should see a line like:
  `1) ABC123… "Developer ID Application: Your Name (TEAMID)"`

### 3. App-specific password (for notarization)
At <https://appleid.apple.com> → **Sign-In & Security → App-Specific Passwords**
→ generate one (label it e.g. `crewrite-notarize`). It looks like `abcd-efgh-ijkl-mnop`.

### 4. Find your Team ID
It's the `(TEAMID)` in the certificate name, or at
developer.apple.com → **Membership**.

## Build a signed + notarized release

Set the environment variables, then build:

```bash
# Signing — the identity string is NOT secret.
export APPLE_SIGNING_IDENTITY="Developer ID Application: Your Name (TEAMID)"

# Notarization — the app-specific password IS a secret; keep it out of the repo.
export APPLE_ID="you@example.com"
export APPLE_PASSWORD="abcd-efgh-ijkl-mnop"   # the app-specific password
export APPLE_TEAM_ID="TEAMID"

npm run tauri build
```

Tauri will code-sign with the hardened runtime (using `entitlements.plist`),
submit the app to Apple's notary service, wait for the ticket, and staple it to
both the `.app` and the `.dmg`. The results land in
`src-tauri/target/release/bundle/` and open cleanly on any Mac.

## Notes

- **Signing without notarizing** (only `APPLE_SIGNING_IDENTITY` set) makes it an
  "identified developer" app, but copies *downloaded* from the internet still get
  a warning until notarized — set all four variables for the clean experience.
- The `bundle.macOS.entitlements` reference in `tauri.conf.json` points at
  `src-tauri/entitlements.plist` (hardened-runtime entitlements; none are needed).
  It's only applied when the app is code-signed.
- **Universal (Intel + Apple Silicon):** add `--target universal-apple-darwin` to
  the build to produce a binary that runs on both.
- Keep the app-specific password in your shell/CI secrets only — never commit it.
