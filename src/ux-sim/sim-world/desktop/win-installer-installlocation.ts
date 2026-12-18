// WIN-INSTALLER-INSTALLLOCATION-EMPTY — test universe. The NSIS include is the shipped installer source, and the judge is
// the real one (judgeInstallVerify). No Windows process runs here; a real install is proven on the real machine.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { judgeInstallVerify } from '../../../platform/win-install-verify.js';
import type { SimWorldScenario } from '../types.js';

const REPO = join(import.meta.dir, '../../../..');
const NSH = join(REPO, 'apps/desktop/build/installer.nsh');
const FOLDER = 'C:\\Users\\김엘란\\AppData\\Local\\Programs\\Elanous';
const CUSTOM = 'D:\\Apps\\Elanous';

const row = (location: string, iconFolder: string) => ({
  hive: 'HKCU', view: 'default', key: 'elanous', displayName: 'Elanous 0.4.19', displayVersion: '0.4.19',
  installLocation: location, displayIcon: iconFolder + '\\Elanous.exe,0',
});
const line = (entries: unknown[]) => JSON.stringify({
  engine: 'Elanous.Win.Verify', sha256: 'a'.repeat(64), signature: 'valid', timestamped: true,
  authenticode: { kind: 'authenticode', status: 'valid', signer: 'P', timestamped: true },
  uninstall: { kind: 'uninstall', product: 'Elanous', entries },
});

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-INSTALLER-INSTALLLOCATION-EMPTY',
  title: 'A per-user install records HKCU Uninstall InstallLocation as the folder DisplayIcon points at',
  async run(ctx) {
    const nsh = readFileSync(NSH, 'utf8');
    const install = nsh.slice(nsh.indexOf('!macro customInstall'), nsh.indexOf('!macroend', nsh.indexOf('!macro customInstall')));
    // Written into the Uninstall key Apps & features reads, after electron-builder's own registry write, as $INSTDIR.
    assert.match(install, /WriteRegStr SHELL_CONTEXT "\$\{UNINSTALL_REGISTRY_KEY\}" "InstallLocation" "\$INSTDIR"/);
    assert.ok(install.indexOf('SetErrorLevel 3') < install.indexOf('InstallLocation'));

    const want = { uninstall: true, manifest: false };
    // The row is what the collector reports once InstallLocation is written: DisplayIcon's folder is that value.
    const recorded = JSON.parse(line([row(FOLDER, FOLDER)])) as { uninstall: { entries: { installLocation: string; displayIcon: string }[] } };
    assert.equal(recorded.uninstall.entries[0]!.installLocation, FOLDER);
    assert.equal(recorded.uninstall.entries[0]!.displayIcon, FOLDER + '\\Elanous.exe,0');
    assert.deepEqual(judgeInstallVerify(line([row(FOLDER, FOLDER)]), 'P', {}, want), { ok: true, reasons: [] });
    // E1 — an upgrade over a row the previous installer left empty.
    assert.ok(judgeInstallVerify(line([row('', FOLDER)]), 'P', {}, want).reasons.includes('install-location-empty'));
    // E2 — a custom folder recorded as a different folder than the icon's.
    assert.ok(judgeInstallVerify(line([row(FOLDER, CUSTOM)]), 'P', {}, want).reasons.includes('install-location-mismatch'));
    assert.deepEqual(judgeInstallVerify(line([row(CUSTOM, CUSTOM)]), 'P', {}, want), { ok: true, reasons: [] });

    ctx.recorder.event('installer.install-location', { recorded: '$INSTDIR' });
    return { ok: true };
  },
}];
