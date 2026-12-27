// External Mac host tools for the desktop-build failure scene, not a replacement for the release node.
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const [toolPath, ...args] = process.argv.slice(2);
const tool = basename(toolPath!);
const trace = process.env.SCENE_EXTERNAL_TRACE!;
const identity = 'Developer ID Application: Scene Signer (SCENE00001)';
if (tool === 'git') {
  if (args[0] === 'clone') {
    const app = join(args.at(-1)!, 'apps/desktop');
    mkdirSync(join(app, 'node_modules/@img/sharp-darwin-arm64'), { recursive: true });
  } else if (args[0] === 'ls-tree') console.log('100644 blob 0\tpackage.json');
} else if (tool === 'eln') {
  console.log(`export ELANOUS_MAC_SIGN_IDENTITY='${identity}'\nexport ELANOUS_MAC_SIGN_KEYCHAIN='/scene/signing.keychain-db'\nexport ELANOUS_MAC_NOTARY_PROFILE='scene-profile'\nexport APPLE_SIGN_KEYCHAIN_PASSWORD='scene-password'`);
} else if (tool === 'security') {
  if (args[0] === 'find-identity') console.log(`1) DEADBEEF "${identity}"\n1 valid identities found`);
} else if (tool === 'codesign') {
  // The signing service succeeds; no real credentials or platform signing are involved.
} else if (tool === 'env') {
  const sharp = join(process.cwd(), 'node_modules/@img/sharp-win32-x64');
  if (args.includes('install')) {
    appendFileSync(trace, `before-install win-sharp=${existsSync(sharp)}\n`);
    if (process.env.SCENE_KEEP_WIN_SHARP_MISSING !== '1' && args.includes('--os=*') && args.includes('--cpu=*')) mkdirSync(sharp, { recursive: true });
  } else if (args.includes('dist:mac')) {
    appendFileSync(trace, `mac-artifact-write win-sharp=${existsSync(sharp)}\n`);
    if (process.env.SCENE_BUILD_SUCCESS === '1') {
      const output = join(process.cwd(), 'release');
      mkdirSync(join(output, 'mac-arm64', 'Elanous.app'), { recursive: true });
      for (const ext of ['dmg', 'zip', 'zip.blockmap']) writeFileSync(join(output, `Elanous-scene.${ext}`), `synthetic ${ext}`);
      appendFileSync(trace, 'mac-dmg-created\n');
      process.exit(0);
    }
    // Writing to a directory triggers a platform-independent EISDIR write failure on macOS, Linux, and Windows.
    const blocker = join(process.cwd(), 'dist-mac-write-blocker');
    mkdirSync(blocker, { recursive: true });
    try { writeFileSync(blocker, 'installer'); }
    catch (error) { console.error(String(error)); process.exitCode = 1; }
  } else if (process.env.SCENE_BUILD_SUCCESS === '1' && args.includes('dist:win')) {
    appendFileSync(trace, `windows-build win-sharp=${existsSync(sharp)}\n`);
    if (!existsSync(sharp)) { console.error('Missing win32 sharp'); process.exit(1); }
    writeFileSync(join(process.cwd(), 'release', 'Elanous-scene.exe'), 'synthetic exe');
  } else throw new Error(`unexpected env command ${args.join(' ')}`);
} else if (process.env.SCENE_BUILD_SUCCESS === '1' && tool === 'bun') {
  appendFileSync(trace, `boot-smoke ${args.join(' ')}\n`);
} else if (process.env.SCENE_BUILD_SUCCESS === '1' && tool === 'spctl') {
  console.error('source=Notarized Developer ID');
} else if (process.env.SCENE_BUILD_SUCCESS === '1' && tool === 'xcrun') {
  // Synthetic stapler verification.
} else throw new Error(`unexpected external tool ${tool}`);
