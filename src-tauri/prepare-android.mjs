// Apply app resources and keyboard configuration after `tauri android init`.
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const androidMain = new URL('./gen/android/app/src/main/', import.meta.url);
const manifestPath = new URL('AndroidManifest.xml', androidMain);
const manifest = readFileSync(manifestPath, 'utf8');
const mainActivity = manifest.match(/<activity\b[^>]*\bandroid:name="\.MainActivity"[^>]*>/)?.[0];
if (!mainActivity || !manifest.includes('android:icon="@mipmap/ic_launcher"')) {
  throw new Error('Expected the generated Tauri MainActivity and mipmap launcher icon');
}

// The generated Activity enables edge-to-edge. Resize mode delivers keyboard
// insets so the WebView can report the unobscured visual viewport.
const inputMode = 'android:windowSoftInputMode="adjustResize"';
const existingMode = /\bandroid:windowSoftInputMode="[^"]*"/;
const newline = manifest.includes('\r\n') ? '\r\n' : '\n';
const configuredActivity = existingMode.test(mainActivity)
  ? mainActivity.replace(existingMode, inputMode)
  : mainActivity.replace(/^([ \t]*)android:name="\.MainActivity"/m,
    (line, indent) => line + newline + indent + inputMode);
if (!configuredActivity.includes(inputMode)) {
  throw new Error('Could not set the keyboard mode on MainActivity');
}
if (configuredActivity !== mainActivity) {
  writeFileSync(manifestPath, manifest.replace(mainActivity, configuredActivity));
}

cpSync(fileURLToPath(new URL('./icons/android/', import.meta.url)),
  fileURLToPath(new URL('res/', androidMain)), { recursive: true });
cpSync(fileURLToPath(new URL('../assets-built/credits/', import.meta.url)),
  fileURLToPath(new URL('assets/credits/', androidMain)), { recursive: true });
