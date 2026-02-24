# Offline APK resources

Place offline APK files in this directory before packaging the app:

1. `CarrierIMSForPixel.apk`
2. `Shizuku.apk`

Notes:
- In `tauri dev`, the app also reads these files from this same directory.
- In packaged builds, files under `resources/apks` are bundled as app resources.
