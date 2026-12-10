# Self-Study Learning Support Apps

Five standalone offline apps that share course packages (`.pau`) and license files. There is no server: data moves between apps as exported files.

| Folder | App | Platform | Used by |
|---|---|---|---|
| `problem_editor/` | Problem Editor | Electron (Windows) | Teachers: write courses and export `.pau` packages |
| `QR_license_generator/` | QR License Number Generator | Electron (Windows) | Admins: issue device-bound student licenses and score codes |
| `windows_learning_browser/` | Learning Explorer | Electron (Windows) | Students: open licensed courses on a PC |
| `apk_learning_browser/` | Learning Explorer | Android (Java) | Students: open licensed courses on a phone |
| `teacher/` | Teacher | Electron (Windows) | Teachers: import students' exam results and view reports (password or face sign-in) |

`sample_course/` contains ready-made `.pau` packages and license folders for trying the student apps.

## Requirements

Versions are pinned. Do not upgrade them.

- **Node.js 12** (tested with 12.22.12, npm 6.14.16)
- Windows 7 or later (Electron 22.3.27)
- Android app only:
  - JDK 8u40 or newer in the 8 line (for example Temurin 8u514). Set `JAVA_HOME` to it.
  - Android SDK with `platforms;android-28` and `build-tools;28.0.3`
  - Gradle 5.4.1 through the included wrapper (`gradlew.bat`), Android Gradle Plugin 3.4.0

All commands below are for **Windows PowerShell**. Run them from the project root (the folder that holds this README) unless a step says otherwise.

## 1. Install dependencies (once)

The four Electron apps share one `node_modules` folder at the project root. Install only at the root:

```powershell
npm install
```

Never run `npm install` inside an app folder. App folders must not contain their own `node_modules` or `package-lock.json`.

## 2. Run an Electron app in development

Run these commands from inside the app's folder. Each one compiles the main process, starts the Next.js dev server and opens Electron.

```powershell
Set-Location .\problem_editor
npm run dev
```

Use the same command in `QR_license_generator`, `windows_learning_browser` or `teacher`. Press Ctrl+C to stop.

To run the production build without the dev server, run these from the app's folder:

```powershell
npm run build
npm start
```

### Default sign-in

On a fresh profile, the Problem Editor and the QR License Number Generator create an administrator account named `queen`. Ask the project owner for its password. The student Learning Explorer has no admin account. The Teacher app has no default account: on first start it asks the teacher to create one.

## 3. Build Windows installers

Run these from the root:

```powershell
npm run dist:editor
npm run dist:generator
npm run dist:windows
npm run dist:teacher
```

For a quick test build without an installer, use `npm run pack:editor`, `pack:generator`, `pack:windows` or `pack:teacher`. It puts a ready-to-run folder in `installers/<Product> (win-unpacked)/`.

Each command builds the app, packages it with electron-builder (Windows x64), hardens the executable (`scripts/flip-fuses.js`) and moves `<Product> Setup <version>.exe` into `installers/`.

To sign the installers, set the certificate variables in the same PowerShell window before you run `dist`:

```powershell
$env:CSC_LINK = "C:\path\to\certificate.pfx"
$env:CSC_KEY_PASSWORD = "your-pfx-password"
npm run dist:editor
```

## 4. Build the Android app

```powershell
Set-Location .\apk_learning_browser
$env:JAVA_HOME = "C:\path\to\jdk8"
.\gradlew.bat assembleDebug
```

PowerShell does not run programs from the current folder by name alone, so type `.\gradlew.bat`, not `gradlew.bat`. `$env:JAVA_HOME` applies only to the current PowerShell window.

`local.properties` must point `sdk.dir` to your Android SDK. The signed APK is copied to `installers/LearningExplorer-<version>-debug.apk`.

To build a release APK, create `apk_learning_browser/keystore.properties` (keep it out of version control):

```properties
storeFile=path/to/release.jks
storePassword=...
keyAlias=...
keyPassword=...
```

Then run `.\gradlew.bat assembleRelease` from `apk_learning_browser`. Without this file the release APK is unsigned and is not copied to `installers/`.

## 5. Tests

**Electron apps:** run the built-in self-test. It writes `self-test-report.json` to the folder you give it.

```powershell
Set-Location .\QR_license_generator
npm run build
& ..\node_modules\electron\dist\electron.exe . --self-test=C:\temp\qr-selftest
```

Type-check any Electron app with `npm run typecheck`.

**Android:** unit tests run on the PC. No emulator is needed.

```powershell
Set-Location .\apk_learning_browser
.\gradlew.bat testDebugUnitTest
```

## Typical workflow

1. In the **Problem Editor**, write a course and export it as a `.pau` package.
2. In the student **Learning Explorer** (Windows or Android), the student shows their device ID (`HW-...`) or its QR code.
3. In the **Problem Editor** (Licensing) or the **QR License Number Generator**, issue a license bound to that device ID.
4. The student imports the `.pau` package and the license, and the course unlocks.

   License QR codes use the compact `SLSP3.` form (digits only). It holds the same signed license as the longer `SLSP1.`/`SLSP2.` text, but the QR code is much smaller, so a webcam or phone can read it off a screen. Click a QR code in the generator, the editor or the Learning Explorer to show it full screen for scanning. License files and pasted `SLSP1.`/`SLSP2.` texts still work.
5. The student exports their exam results as a `.result` file (`Export for teacher` on Windows, `Share result file` on Android). In the **Teacher** app, use **Import Results** to see the reports. Older `.json` result files still import.

Sync between apps also uses exported files.

### Learning score lock

Every student starts with 500 learning points. The score rules are fixed and cannot be changed in the apps. The score stays between -100 and 1000. If it falls to 0 or less, the Learning and Assessments pages are locked. The lock screen shows the device ID and its QR code. In the **QR License Number Generator**, open **Score Codes** and enter that device ID, an optional student username, and the points to add (1-1000). The student scans the score code QR or pastes its text on the lock screen. Each code works once, only on that device. Score codes are issued in the compact `SLSPS2.` form (digits only), so the QR stays small enough for a laptop webcam to read off a screen. Hold the code steady, fill most of the guide frame, and turn the screen brightness up if the webcam struggles. Older `SLSPS1.` codes are still accepted.

### Cracked Learning Explorer

The Learning Explorer keeps the signed license of every course it activates. It treats itself as cracked when any of these is true:

- a course was studied with no activated license on record;
- a stored license was changed or forged;
- on Android, the APK was signed with a different key.

It checks at sign-in and when results are exported. When it finds a crack:

1. It erases the study history of every student on the device: progress, notes, practice, exams and learning score. Accounts and courses are kept.
2. It locks learning and shows the device ID as `HX-...` instead of `HW-...`.
3. The `.result` file reports the crack. The **Teacher** app lists such devices on its Reports page.

The **QR License Number Generator** refuses course and score codes for an `HX-` ID. On its **Score Codes** page, entering an `HX-` ID switches the form to **Create unlock QR**, priced at 100 points per 1 USD instead of 500. The student scans the unlock code on the lock screen. Learning Explorer then restores the study history it kept when it locked, adds the code's points and unlocks learning.

This deters casual cracking only. A determined cracker could also remove the check.

## Project layout

```
self-study/
├─ package.json              shared dependencies and root build scripts
├─ node_modules/             the only node_modules folder
├─ scripts/                  collect-installer.js, flip-fuses.js
├─ problem_editor/
├─ QR_license_generator/
├─ windows_learning_browser/
├─ apk_learning_browser/
├─ teacher/
├─ sample_course/            sample .pau packages and licenses
└─ installers/               build output (git-ignored)
```
