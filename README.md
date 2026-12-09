# Self-Study Learning Support Apps

Four standalone offline apps that share course packages (`.pau`) and license files. There is no server: data moves between apps as exported files.

| Folder | App | Platform | Used by |
|---|---|---|---|
| `problem_editor/` | Problem Editor | Electron (Windows) | Teachers: write courses and export `.pau` packages |
| `QR_license_generator/` | QR License Number Generator | Electron (Windows) | Admins: issue device-bound student licenses |
| `windows_learning_browser/` | Learning Explorer | Electron (Windows) | Students: open licensed courses on a PC |
| `apk_learning_browser/` | Learning Explorer | Android (Java) | Students: open licensed courses on a phone |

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

The three Electron apps share one `node_modules` folder at the project root. Install only at the root:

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

Use the same command in `QR_license_generator` or `windows_learning_browser`. Press Ctrl+C to stop.

To run the production build without the dev server, run these from the app's folder:

```powershell
npm run build
npm start
```

### Default sign-in

On a fresh profile, the Problem Editor and the QR License Number Generator create an administrator account named `queen`. Ask the project owner for its password. The student Learning Explorer has no admin account.

## 3. Build Windows installers

Run these from the root:

```powershell
npm run dist:editor
npm run dist:generator
npm run dist:windows
```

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
2. In the student **Learning Explorer** (Windows or Android), the student creates a signed license request for their device.
3. In the **QR License Number Generator**, import the request and issue a license bound to that device.
4. The student imports the `.pau` package and the license, and the course unlocks.

Sync between apps also uses exported files.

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
├─ sample_course/            sample .pau packages and licenses
└─ installers/               build output (git-ignored)
```
