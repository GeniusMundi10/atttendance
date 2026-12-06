<!-- PURPOSE: How to build, sign and sync the employee Android app, and the EltLocation bridge the portal calls. -->
# ELT employee app (`apps/mobile`)

A Capacitor shell (`com.elt.attendance.portal`) that loads the live portal, so screens ship with the server.

## Sync
`ELT_PORTAL_URL=https://attendance.eltcorporate.com npm run mobile:sync` (from the repo root) refreshes the Android project and plugin list. Run it when the URL or Capacitor packages change. The custom `EltLocation` plugin is registered in `MainActivity`, so it needs no sync.

## Signed release
Set all four environment variables (values never go in the repo), then build from `apps/mobile/android`:

```
ELT_PORTAL_KEYSTORE_FILE      absolute path to the keystore, outside the repo
ELT_PORTAL_KEYSTORE_PASSWORD
ELT_PORTAL_KEY_ALIAS
ELT_PORTAL_KEY_PASSWORD
gradlew.bat assembleRelease    (or bundleRelease for Play)
```
If any variable is missing, the release build comes out unsigned; debug builds (`gradlew.bat assembleDebug`) need nothing. Raise `versionCode` in `android/app/build.gradle` for every release.

**WARNING: back up the keystore and all its passwords together with the other ELT keys, and sign every future release with this same key. Android refuses to update an app signed with a different key, and a lost key cannot be recovered.**

## EltLocation bridge
`Capacitor.Plugins.EltLocation.current()` resolves `{latitude, longitude, accuracyM, fixAt, mock}`:
- `fixAt` is ISO-8601 UTC from the fix's own time; `mock` is true when Android flags the fix as from a mock provider (the server rejects it).
- It asks for fine/coarse location if needed, prefers GPS, falls back to network, and never returns a cached location.
- Rejections: `permission_denied`, `location_off` (GPS and network both off), `location_timeout` (no fix in 20 s).
- A missing plugin means the page is not inside the ELT app.
