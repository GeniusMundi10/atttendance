# ELT Attendance Android kiosk

The kiosk captures a fresh front-camera sequence after an employee selects **Check in (IN)** or **Check out (OUT)**. It verifies liveness, matches one employee in the active roster for this site, signs the evidence with its registered hardware-backed key, and displays the server’s recorded time after a committed receipt arrives. A timeout or lost connection leaves one encrypted request for **Retry pending punch**, including after app restart.

## Build

Use JDK 17 or newer with the Android SDK Platform 36 installed and `ANDROID_HOME` pointing to the SDK. The Gradle wrapper fetches the four pinned model assets and verifies SHA-256 before packaging. The resulting app targets ARM64. Camera testing requires an Android 12 or newer front camera declaring a real-time timestamp source. Complete server punches require a registered device and `KIOSK_SKIP_PLAY_INTEGRITY=1` on the server.

```powershell
Set-Location apps/android
.\gradlew.bat :app:assembleDebug :app:lintDebug
.\gradlew.bat :app:bundleRelease
```

Release packaging uses an ELT-owned upload keystore supplied through the process/CI environment variables `ELT_UPLOAD_KEYSTORE_FILE`, `ELT_UPLOAD_KEYSTORE_PASSWORD`, `ELT_UPLOAD_KEY_ALIAS`, and `ELT_UPLOAD_KEY_PASSWORD`. Keep the actual keystore outside the repository, provide passwords through a protected build environment, and never commit or print them. Release tasks fail closed when variables or the keystore file are missing. This build sends a compatibility token in signed evidence; the server setting above skips Google's app and device verdict. Keep the device signing key and registration process intact.

Kiosk 0.1.3 was installed with a debug key. To update such a phone in place, sign the 0.2.0 release APK with `apksigner sign --rotation-min-sdk-version 31 --lineage <file>`, giving the old debug key first and the ELT release key as `--next-signer`. Keep the lineage file and both keys outside the repository, with a backup. Check with `apksigner verify --print-certs`, then install with `adb install -r`; do not uninstall.

## First-run setup: unmanaged or managed phone

For an existing unmanaged kiosk, open **Device admin**, enter the new HTTPS server origin and the local admin PIN, then save settings. The app keeps its device ID and hardware key. To register it in the database used by the new server, enter the PIN and tap **Copy device registration details**, then use the trusted operator provisioning command with that device ID, public key, and an active site ID. Do not clear app data to change the URL.

1. Install `com.elt.attendance.kiosk`, grant camera access, and keep the phone clock synchronized. On an unmanaged phone, first-run setup asks for the HTTPS attendance-service origin and a new 8–12 digit local admin PIN. The app creates a device UUID and a hardware-backed P-256 key in Android Keystore. The PIN is stored only as a salted PBKDF2 hash in app-private storage; repeated incorrect PINs trigger escalating delays. Do not uninstall or clear app data after registration, because the Android Keystore key is tied to this installation.
2. Under direct supervision, copy the device UUID and public key from the app. An authorized database operator registers them against an active site using the offline [biometric provisioning command](../../features/biometrics/README.md). There is deliberately no unauthenticated public endpoint that can bind a device to a site. The private signing key never leaves Android Keystore. Do not enter a site UUID from an unverified source.
3. In normal **kiosk mode**, tap **Set up biometric**, enter the employee’s six-digit code from their own Attendance account, and select **Continue**. The input is a numeric text field: it accepts paste/edit/delete and preserves leading zeroes. Only a successful signed claim reveals the first name and site. Read the server-provided notice and version; enrollment continues only after the employee explicitly agrees. The camera guide walks through five angles, collects three accepted live samples, and announces progress for accessibility. It then shows **Saving registration…** and **Checking registration…**. **Face registered** appears only after a server completion response or signed status confirms completion. A lost claim/save response is resolved through signed status before another capture is allowed. Cancellation, leaving the screen, timeout and finish clear the visible identity and request server cancellation when a claim exists. The kiosk persists only claim/session UUID references for signed recovery; it never persists the code, camera pixels, sample metrics or embedding.
4. After registration, the employee may choose **Check in**, which starts the ordinary live-face punch flow and displays success only after the committed punch receipt arrives, or **Finish** to clear the shared screen. Enrollment itself does not call the punch endpoint or create attendance records. Existing supervised **employee enrollment** mode remains available to the device administrator for the operator lane; its 43-character operator credential and existing endpoint are separate from the employee’s six-digit self-service code and use the backend’s first-template-only contract. **Face camera self-test (no record)** uses local liveness models only; it does not identify an employee, contact the server, test Play Integrity, or create an attendance record.
5. Existing Android Enterprise managed configuration remains supported. It can supply `deviceId`, `baseUrl`, `mode`, and (for supervised operator enrollment) `employeeId` through the declared restrictions. `cloudProject` is accepted for older managed configurations but is no longer used. On a normal unmanaged phone the app can be exited and the device is not locked down. It starts lock-task mode only when Android device policy has allowlisted the app; enforced kiosk/lockdown behavior still requires Android Enterprise management.

A debug APK can exercise server punch and enrollment with `KIOSK_SKIP_PLAY_INTEGRITY=1`, a registered device key, and the real deployed service. Supply release signing values through the build process environment for release builds.

## Punch capture (0.1.2)

Unusable frames (no face, poor bounds, failed liveness, no single match) are skipped rather than ending the scan; more than one face, a different person or a changing match still stops it. If no frame is accepted within 3.5 s, or the partial sequence can no longer finish inside the server's 8.5 s rules, the sequence window restarts; the whole capture is capped at 12 s. The roster is cached for 5 min and refreshed in the background (and after enrollment); the challenge is requested while the camera is already scanning. Punches send evidence version 2: the punch embedding (average of the 3 samples, x10000) is signed with `elt-punch-v2`, so the server re-verifies the face. Filter logcat on `EltKioskTiming` for per-punch stage durations in ms (roster, challenge, capture, skipped frames, submit); it logs numbers only.

## Hindi voice prompts

The kiosk plays short, packaged Hindi clips for self-service enrollment, daily camera alignment, and live attendance results. The clips use Android media volume. When touch exploration is active, the existing accessibility announcements provide spoken feedback. The setup and camera self-test screens use their visual and accessibility guidance. Pending punch retries display their result silently.

The no-flag generator uses an authorized Azure Speech resource supplied through `SPEECH_KEY` and `SPEECH_REGION`. Alternatively, the explicit `--elevenlabs` mode uses the authorized ElevenLabs voice named `Monika Sogam - Lively E-Com Support`; set `ELEVENLABS_API_KEY` and optionally `ELEVENLABS_VOICE_ID` in the authoring process environment or the root `.env` / `.env.local`. When the voice ID is omitted, the tool uses the key to search and requires exactly one case and whitespace normalized name match. The kiosk plays the packaged MP3 files offline and needs no speech credentials.

ElevenLabs mode requests `eleven_v4` Hindi speech as `mp3_44100_128`, then locally encodes 24 kHz mono MP3 with FFmpeg's `libmp3lame`. Provide FFmpeg on `PATH` or point `FFMPEG_PATH` at its executable. Before synthesis, the tool checks that FFmpeg and `libmp3lame` are available. Its ignored `build/elevenlabs-voice-cache` keeps each validated source response so a failed local conversion can resume without paying for that cue again. Valid existing clips are skipped. For example, with credentials in the root env files:

```powershell
$env:ELEVENLABS_VOICE_ID = 'ohvvU75FpBEB8fdaLOMh'
node --env-file-if-exists=.env --env-file-if-exists=.env.local apps/android/tools/generate-kiosk-voice.mjs --elevenlabs
```

To use the Azure alternative, run `node tools/generate-kiosk-voice.mjs` from `apps/android`. For local validation and Android checks, run:

```powershell
node tools/generate-kiosk-voice.mjs --check
.\gradlew.bat :app:testDebugUnitTest :app:lintDebug :app:assembleDebug
```

The last three commands run from `apps/android`. If using the bundled FFmpeg package, install it to ignored build storage and set `FFMPEG_PATH` to the bundled executable before running the root-level ElevenLabs command:

```powershell
python -m pip install --target apps/android/build/voice-tools imageio-ffmpeg
$env:FFMPEG_PATH = (python -c "import sys; sys.path.insert(0, r'apps/android/build/voice-tools'); import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())")
```

`--check` requires all 24 clips and validates their MP3 frame headers, sample rate, channel mode, and duration. UI-only builds can run with missing clips and fall back to the existing on-screen instructions. Before rollout, play all clips on the managed kiosk and check pronunciation, volume and TalkBack behavior. Exercise registration, code rejection, pose changes, capture retry, and live punch results. Leave the app during a request and confirm that its result stays silent when you return. Retry a saved punch and verify that its receipt still appears on screen.

## Model provenance and checks

- YuNet March 2023 detection model under MIT and SFace December 2021 recognition model under Apache 2.0. Both run with OpenCV and are distributed with the [OpenCV Zoo source](https://github.com/opencv/opencv_zoo/tree/48b10fa505aeb51fbd127fc60a5c660040e823b7/models).
- MiniFASNet V2 and V1SE liveness models under Apache 2.0 from [MiniVision Silent-Face](https://github.com/minivision-ai/Silent-Face-Anti-Spoofing/tree/b6d5f04ad78778917853b25c778acef6d5626d15), with pinned [ONNX conversions](https://github.com/QingHeYang/Silent-Face-Anti-Spoofing-onnx/tree/584d4421d7ac42c59e640796f46e886b0095367a) running in ONNX Runtime.
- Redistribution terms ship in the app’s [license assets](app/src/main/assets/licenses). The feature server’s synthetic tests are documented in the [biometric service README](../../features/biometrics/README.md).

Before rollout, verify on the managed front camera that an enrolled employee can record both actions and read the same receipt in the portal. Measure capture and commit latency at the site. Try an unenrolled person, two people in the frame, a photograph, a screen replay, low light, and an interrupted network connection with an unresolved punch. Calibrate the biometric thresholds from observed results before broader deployment.

## Kiosk behaviour (0.2.0)

- `PoseSweep` stops an already-registered face at its first, straight step by matching the roster (`AlreadyRegistered`, `FaceMatch.DUPLICATE` .65, the server's line; punches still match at .50). A tilted frame that reads poorly still completes its step and is left out of the template.
- During a punch scan the oval turns yellow with a ring and "Hold still · N%" that fill per accepted live sample (`PUNCH_SAMPLES`). `onHint` shows why a frame was skipped after `HINT_AFTER_SKIPS` (3) bad frames.
- A receipt appears in a dark pill (`showReceipt`, wording in `PunchSummary.kt`): name, what was recorded, and the hours from the first check-in. Notices use a solid banner (`showBanner`). Check in and check out work in any order. `ATTENDANCE_ACTION_ORDER` becomes plain text using `lastRecordedAt`.
- `PunchWindow.kt` starts IN by itself from 5 AM to noon IST for a recognised face who has not checked in on this kiosk that day (`CheckedInToday`), and not within 60 s of their check-out; check-out never starts on its own.
- `Transport.kt` keeps HTTP connections alive and disconnects only on I/O failure. Pending-punch retries go through one `scheduleRetry` runnable, and a punch left pending at startup syncs automatically. `EltKioskTiming` also logs `http=`.
- Voice cues live in `tools/generate-kiosk-voice.mjs`: Hindi, plain wording with no greetings or religious phrases; tilt cues say "चिन".
