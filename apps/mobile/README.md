<!-- PURPOSE: How to build, sign and sync the employee Android app, and the EltLocation bridge the portal calls. -->
# ELT employee app (`apps/mobile`)

A Capacitor shell (`com.elt.attendance.portal`, shown on the phone as "HR Flow") that loads the live portal, so screens ship with the server. The ELT launcher icon and splash screen are the ELT logo (`apps/web/public/elt.png`), kept in `android/app/src/elt/res/` so the Growbro flavor keeps its own. Replace the logo by regenerating those images at the same sizes, and keep each file name the same as the one in `src/main/res`.

## Sync
`ELT_PORTAL_URL=https://attendance.eltcorporate.com npm run mobile:sync` (from the repo root) refreshes the Android project and plugin list. Run it when the URL or Capacitor packages change. The custom `EltLocation` plugin is registered in `MainActivity`, so it needs no sync.

## Signed release
Set all four environment variables (values never go in the repo), then build from `apps/mobile/android`:

```
ELT_PORTAL_KEYSTORE_FILE      absolute path to the keystore, outside the repo
ELT_PORTAL_KEYSTORE_PASSWORD
ELT_PORTAL_KEY_ALIAS
ELT_PORTAL_KEY_PASSWORD
gradlew.bat assembleEltRelease    (or bundleEltRelease for Play)
```
If any variable is missing, the release build comes out unsigned; debug builds (`gradlew.bat assembleEltDebug`) need nothing. Raise `versionCode` in `android/app/build.gradle` for every release.

**The key since 1.1 (22 Dec 2026):** `hr-flow-release.jks`, alias `hr-flow`, certificate `CN=HR Flow, O=ELT Corporate, C=IN`, SHA-256 `50:0E:15:C7:B5:FF:A3:61:A7:2D:2C:91:EE:2F:87:CB:D9:D4:29:FD:18:2B:2C:1E:FB:7D:2F:F5:87:CC:8D:33`. The 1.0 key (`CN=ELT Attendance Portal`) was not found, so 1.1 cannot update 1.0: uninstall 1.0 first, once.

**`attendance.eltcorporate.com` has no DNS record yet**: an app built for it shows the offline page. Until the domain is set up, build with `ELT_PORTAL_URL=https://atttendance-wine.vercel.app` (as 1.0 and 1.1 are), then rebuild with the domain and raise `versionCode`.

**WARNING: back up the keystore and all its passwords together with the other ELT keys, and sign every future release with this same key. Android refuses to update an app signed with a different key, and a lost key cannot be recovered.**

## Growbro app
The same project builds a second app, `com.growbro.attendance.portal` ("Growbro Attendance"), from the `growbro` product flavor. It uses the same Capacitor shell and the Growbro portal URL. Sync before each brand's build, because the synced web assets and URL are shared:

```
BRAND=growbro ELT_PORTAL_URL=https://attendance.growbro.ai npm run mobile:sync
cd apps/mobile/android && gradlew.bat assembleGrowbroRelease

BRAND=elt ELT_PORTAL_URL=https://attendance.eltcorporate.com npm run mobile:sync
cd apps/mobile/android && gradlew.bat assembleEltRelease
```
Signing uses the same `ELT_PORTAL_KEYSTORE_*` variables. Point them at a separate Growbro keystore when you build Growbro, and back up that keystore and its passwords separately from the ELT keys. Use `BRAND=elt` (or leave it unset) for ELT.

## Push notifications
`@capacitor/push-notifications` shows requests and decisions on the phone. It needs `android/app/google-services.json` from Firebase; the steps are in `DEPLOYMENT.md`, "Phone notifications".

## EltLocation bridge
`Capacitor.Plugins.EltLocation.current()` resolves `{latitude, longitude, accuracyM, fixAt, mock}`:
- `fixAt` is ISO-8601 UTC from the fix's own time; `mock` is true when Android flags the fix as from a mock provider (the server rejects it).
- It asks for fine/coarse location if needed, asks GPS, network and the phone's combined source together (GPS alone fails indoors), takes the first fix within 100 m or the best one after 20 s, and never returns a cached location.
- Rejections: `permission_denied`, `location_off` (GPS and network both off), `location_timeout` (no fix in 20 s).
- A missing plugin means the page is not inside the ELT app.
