// MAC-BACKGROUND-ITEM-ELANOUS-NAME — the LaunchAgent names the Elanous desktop app (AssociatedBundleIdentifiers)
// so macOS 13+ shows «Elanous», not the runtime signer, in Login Items and the background-item notice.
import { describe, expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ELANOUS_DESKTOP_APP_BUNDLE, desktopAppCandidates, installedDesktopBundleIds, readBundleIdentifier } from './desktop-app.js';
import { installLaunchd, renderLaunchdPlist, resolveLaunchdEnvironment } from './launchd.js';

const require = createRequire(import.meta.url);
const builder = require('../../../apps/desktop/electron-builder.config.cjs') as { appId: string; productName: string };
const APP_ID = builder.appId; // the one source: electron-builder appId → the app's Info.plist CFBundleIdentifier

function fakeApp(root: string, id: string, name = ELANOUS_DESKTOP_APP_BUNDLE): string {
  const app = join(root, name);
  mkdirSync(join(app, 'Contents'), { recursive: true });
  writeFileSync(join(app, 'Contents', 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDisplayName</key>
  <string>Elanous</string>
  <key>CFBundleIdentifier</key>
  <string>${id}</string>
</dict>
</plist>
`);
  return app;
}

const hasPlutil = process.platform === 'darwin' && spawnSync('plutil', ['-help']).error === undefined;
function lint(body: string): void {
  if (!hasPlutil) return;
  const dir = mkdtempSync(join(tmpdir(), 'launchd-lint-'));
  const path = join(dir, 'x.plist');
  writeFileSync(path, body);
  expect(execFileSync('plutil', ['-lint', path], { encoding: 'utf8' })).toContain('OK');
  const json = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', path], { encoding: 'utf8' })) as Record<string, unknown>;
  expect(Array.isArray(json.ProgramArguments)).toBe(true);
}

const base = { command: ['/bin/bun', '/x/elanous.mjs', 'nexus', 'run'], workingDirectory: '/h', stdoutPath: '/h/o.log', stderrPath: '/h/e.log' };

describe('desktop app bundle id — one source', () => {
  test('the probed bundle folder is electron-builder productName + .app', () => {
    expect(ELANOUS_DESKTOP_APP_BUNDLE).toBe(`${builder.productName}.app`);
    expect(desktopAppCandidates('/Users/p')).toEqual([`/Applications/${builder.productName}.app`, `/Users/p/Applications/${builder.productName}.app`]);
  });

  test('scene: desktop installed → the id comes from the app Info.plist', () => {
    const root = mkdtempSync(join(tmpdir(), 'apps-'));
    const app = fakeApp(root, APP_ID);
    expect(readBundleIdentifier(join(app, 'Contents', 'Info.plist'))).toBe(APP_ID);
    expect(installedDesktopBundleIds([app, join(root, 'missing.app')])).toEqual([APP_ID]);
  });

  test('scene: CLI-only (no app) → no ids', () => {
    const root = mkdtempSync(join(tmpdir(), 'apps-'));
    expect(installedDesktopBundleIds([join(root, ELANOUS_DESKTOP_APP_BUNDLE)])).toEqual([]);
  });

  test('a malformed CFBundleIdentifier is refused', () => {
    const root = mkdtempSync(join(tmpdir(), 'apps-'));
    const app = fakeApp(root, 'not an id</string><key>x');
    expect(installedDesktopBundleIds([app])).toEqual([]);
  });
});

describe('launchd plist — AssociatedBundleIdentifiers', () => {
  test('scene: with the desktop → key present, array of the app id, plist lints', () => {
    const body = renderLaunchdPlist({ ...base, associatedBundleIds: [APP_ID] });
    expect(body).toContain(`<key>AssociatedBundleIdentifiers</key>\n  <array>\n    <string>${APP_ID}</string>\n  </array>`);
    expect(body.indexOf('<key>AssociatedBundleIdentifiers</key>')).toBeLessThan(body.indexOf('<key>ProgramArguments</key>'));
    lint(body);
    if (hasPlutil) {
      const dir = mkdtempSync(join(tmpdir(), 'launchd-lint-'));
      writeFileSync(join(dir, 'p.plist'), body);
      const json = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', join(dir, 'p.plist')], { encoding: 'utf8' })) as Record<string, unknown>;
      expect(json.AssociatedBundleIdentifiers).toEqual([APP_ID]);
    }
  });

  test('scene: CLI-only → no key, plist lints', () => {
    const body = renderLaunchdPlist({ ...base });
    expect(body).not.toContain('AssociatedBundleIdentifiers');
    expect(renderLaunchdPlist({ ...base, associatedBundleIds: [] })).toBe(body);
    lint(body);
  });

  test('resolveLaunchdEnvironment: non-darwin never probes (no key)', () => {
    expect(resolveLaunchdEnvironment({ platformOverride: 'linux', command: base.command }).associatedBundleIds).toEqual([]);
  });

  test('scene: re-install over an existing plist (no key) rewrites it with the key', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agents-'));
    const plistPath = join(dir, 'com.elanous.nexus.plist');
    writeFileSync(plistPath, renderLaunchdPlist({ ...base })); // the plist a first install wrote before the desktop arrived
    expect(readFileSync(plistPath, 'utf8')).not.toContain('AssociatedBundleIdentifiers');
    const writes: string[] = [];
    const res = await installLaunchd({
      platformOverride: 'darwin', plistDir: dir, noStart: true, env: {}, ...base, command: base.command,
      associatedBundleIds: [APP_ID],
      writePlist: (p, b) => { writes.push(p); writeFileSync(p, b); },
    });
    expect(res.outcome).toBe('installed');
    expect(writes).toEqual([plistPath]);
    const after = readFileSync(plistPath, 'utf8');
    expect(after).toContain(`<string>${APP_ID}</string>`);
    lint(after);
  });
});
