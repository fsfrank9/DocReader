// Puts one platform's app on the release as soon as it is built, whatever the others are doing:
//   node scripts/publish-app.mjs windows|macos|android
// Reads the files the workflow left in release/. Next to the installer goes the platform's own
// latest-*.json, which is what the installed apps read when they check for updates.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout } from 'node:timers/promises';
import JSZip from 'jszip';

const { RELEASE_TAG: tag, LEAF_VERSION: version, CHANGES: notes, ANDROID_CODE, GITHUB_REPOSITORY, GITHUB_SHA, GITHUB_EVENT_NAME } = process.env;
const platform = process.argv[2];

// `manifest` carries the name the app knows its system by; `installer` is what an update installs.
const { manifest, targets, installer } = {
  windows: { manifest: 'latest-windows.json', targets: ['windows-x86_64'], installer: `leaf-windows-x64-setup-${tag}.exe` },
  macos: { manifest: 'latest-darwin.json', targets: ['darwin-x86_64', 'darwin-aarch64'], installer: `leaf-macos-universal-${tag}.app.tar.gz` },
  android: { manifest: 'latest-android.json', targets: ['android-aarch64'], installer: `leaf-android-arm64-${tag}.apk` },
}[platform];

const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
const upload = (...names) => gh('release', 'upload', tag, ...names.map((name) => `release/${name}`), '--clobber');

const files = readdirSync('release').filter((name) => !name.endsWith('.sig'));
if (!files.length) {
  console.log('::error::The build made no installer.');
  process.exit(1);
}

if (existsSync(`release/${installer}.sig`)) {
  const entry = {
    url: `https://github.com/${GITHUB_REPOSITORY}/releases/download/${tag}/${installer}`,
    signature: readFileSync(`release/${installer}.sig`, 'utf8'),
  };
  if (platform === 'android') {
    const sha256 = createHash('sha256').update(readFileSync(`release/${installer}`)).digest('hex');
    Object.assign(entry, { version, versionCode: Number(ANDROID_CODE), sha256 });
  }
  const latest = JSON.stringify({
    version, notes, pub_date: new Date().toISOString(),
    platforms: Object.fromEntries(targets.map((target) => [target, entry])),
  }, null, 2);
  writeFileSync(`release/${manifest}`, latest);
  if (platform !== 'android') {
    // The update package: the same information and the signed installer, for updating offline.
    const zip = new JSZip().file('latest.json', latest).file(installer, readFileSync(`release/${installer}`));
    const name = `leaf-update-${platform}-${tag}.zip`;
    writeFileSync(`release/${name}`, await zip.generateAsync({ type: 'nodebuffer' }));
    files.push(name);
  }
  // The installer first: an app must never hear of an update that can't be downloaded yet.
  upload(...files);
  upload(manifest);
} else {
  console.log('::warning::The app was not signed for updates, so it has no update information or update package.');
  upload(...files);
}

// A preview stays a draft. On main the first app to get here publishes the release.
if (GITHUB_EVENT_NAME !== 'pull_request') {
  for (let attempt = 1; ; attempt++) {
    try { publish(); break; } catch (error) {
      // Another platform may be publishing the same release at this very moment.
      if (attempt === 3) throw error;
      await setTimeout(5000);
    }
  }
}

function publish() {
  const newest = gh('api', `repos/${GITHUB_REPOSITORY}/git/ref/heads/main`, '--jq', '.object.sha') === GITHUB_SHA;
  const draft = gh('release', 'view', tag, '--json', 'isDraft', '--jq', '.isDraft') === 'true';
  // An app that arrives after main has moved on leaves "latest" the way it is.
  if (newest || draft) gh('release', 'edit', tag, '--draft=false', `--latest=${newest}`);
  console.log(`Published https://github.com/${GITHUB_REPOSITORY}/releases/tag/${tag}`);
}
