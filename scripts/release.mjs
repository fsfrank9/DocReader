// Puts the apps on a release, each on its own, whatever the other platforms are doing:
//   node scripts/release.mjs windows|macos|android  -> adds the app the workflow left in release/
//   node scripts/release.mjs finish                 -> last pass, once every build has ended
// Next to its installer each app gets its own latest-*.json, which is what the installed apps
// read when they check for updates.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout } from 'node:timers/promises';

const { RELEASE_TAG: tag, LEAF_VERSION: version, CHANGES: notes, ANDROID_CODE, GITHUB_REPOSITORY, GITHUB_SHA, GITHUB_EVENT_NAME } = process.env;
const platform = process.argv[2];

// Every call here can safely run twice. Trying again matters: replacing a file deletes the old
// one first, and a release can't be found for a moment while another platform publishes it.
async function gh(...args) {
  for (let attempt = 1; ; attempt++) {
    try {
      return execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
    } catch (error) {
      if (attempt === 4) throw error;
      await setTimeout(attempt * 4000);
    }
  }
}
const upload = (...names) => gh('release', 'upload', tag, ...names.map((name) => `release/${name}`), '--clobber');

if (platform === 'finish') await updateShared();
else await addApp();

async function addApp() {
  // `manifest` carries the name the app knows its system by; `installer` is what an update installs.
  const { manifest, targets, installer } = {
    windows: { manifest: 'latest-windows.json', targets: ['windows-x86_64'], installer: `leaf-windows-x64-setup-${tag}.exe` },
    macos: { manifest: 'latest-darwin.json', targets: ['darwin-x86_64', 'darwin-aarch64'], installer: `leaf-macos-universal-${tag}.app.tar.gz` },
    android: { manifest: 'latest-android.json', targets: ['android-aarch64'], installer: `leaf-android-arm64-${tag}.apk` },
  }[platform];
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
      const { default: JSZip } = await import('jszip');
      const zip = new JSZip().file('latest.json', latest).file(installer, readFileSync(`release/${installer}`));
      const name = `leaf-update-${platform}-${tag}.zip`;
      writeFileSync(`release/${name}`, await zip.generateAsync({ type: 'nodebuffer' }));
      files.push(name);
    }
    // The installer first: an app must never hear of an update that can't be downloaded yet. When
    // a repeated job finds its update file in place, everything is there and must stay as signed.
    // A preview always gets the new files: a rewritten commit builds under the same version.
    if (GITHUB_EVENT_NAME === 'pull_request' || (await updateFiles())[manifest]?.version !== version) {
      await upload(...files);
      await upload(manifest);
    }
    await updateShared();
  } else {
    console.log('::warning::The app was not signed for updates, so it has no update information or update package.');
    await upload(...files);
  }

  // A preview stays a draft. On main the first app to get here publishes the release.
  if (GITHUB_EVENT_NAME === 'pull_request') return;
  const newest = await gh('api', `repos/${GITHUB_REPOSITORY}/git/ref/heads/main`, '--jq', '.object.sha') === GITHUB_SHA;
  const draft = await gh('release', 'view', tag, '--json', 'isDraft', '--jq', '.isDraft') === 'true';
  // An app that arrives after main has moved on leaves "latest" the way it is.
  if (newest || draft) await gh('release', 'edit', tag, '--draft=false', `--latest=${newest}`);
  console.log(`Published https://github.com/${GITHUB_REPOSITORY}/releases/tag/${tag}`);
}

// The latest*.json files on the release right now, by name.
async function updateFiles() {
  const assets = await gh('release', 'view', tag, '--json', 'assets', '--jq', '.assets[].name');
  const names = assets.split(/\s+/).filter((name) => /^latest.*\.json$/.test(name));
  if (names.length) await gh('release', 'download', tag, '--dir', 'release/current', '--pattern', 'latest*.json', '--clobber');
  // One that another platform is just replacing can be missing here; the last pass gets it.
  const found = names.filter((name) => existsSync(`release/current/${name}`));
  return Object.fromEntries(found.map((name) => [name, JSON.parse(readFileSync(`release/current/${name}`, 'utf8'))]));
}

// Apps up to 1.3.14 all read one latest.json, which has a single version for Windows and Mac: it
// moves on when both have the new one. Android has its own version in there. Two platforms can get
// here at the same time and miss each other's change; the last pass puts that right.
async function updateShared() {
  const { 'latest-windows.json': windows, 'latest-darwin.json': mac, 'latest-android.json': android, 'latest.json': before } = await updateFiles();
  const desktop = windows && windows.version === mac?.version ? { ...windows, platforms: { ...windows.platforms, ...mac.platforms } } : before;
  if (!desktop) return;
  const shared = { ...desktop, platforms: { ...desktop.platforms, ...android && { 'android-aarch64': android.platforms['android-aarch64'] } } };
  // One change list for all: it needs Android's too while Android is ahead.
  const ahead = android?.version.localeCompare(desktop.version, 'en', { numeric: true }) > 0;
  if (ahead && !desktop.notes.includes(android.notes)) shared.notes = `${android.notes}\n${desktop.notes}`;
  if (JSON.stringify(shared) === JSON.stringify(before)) return;
  writeFileSync('release/latest.json', JSON.stringify(shared, null, 2));
  await upload('latest.json');
}
