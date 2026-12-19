import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  childEnv, firstRunPaths, readConsentFile, runStreaming, saveInstallerScript, writeConsentFile,
} from '../../../../apps/desktop/src/first-run-host.js';
import type { SimWorldScenario } from '../types.js';

const desktopDir = fileURLToPath(new URL('../../../../apps/desktop/', import.meta.url));
const config = createRequire(import.meta.url)(join(desktopDir, 'electron-builder.config.cjs')) as {
  dmg: { sign: boolean; contents: Array<{ type: string; path?: string }> };
  files: string[];
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-MAC-STANDARD-USER-INSTALL',
  title: 'Standard account installs Elanous and retains first-run state when the bundle moves',
  async run(ctx) {
    const guideEntry = config.dmg.contents.find((entry) => entry.type === 'file' && entry.path);
    const guide = guideEntry?.path ? readFileSync(guideEntry.path, 'utf8') : '';
    const installGuide = config.dmg.contents.some((entry) => entry.type === 'file' && !entry.path)
      && !config.dmg.contents.some((entry) => entry.type === 'link')
      && config.dmg.sign
      && ['~/Applications', '/Applications folder is for all users', 'administrator password',
        'Privacy & Security', 'Open Anyway', 'signed and notarized release'].every((phrase) => guide.includes(phrase));

    const root = mkdtempSync(join(tmpdir(), 'elanous-standard-user-'));
    try {
      const home = join(root, 'Standard User');
      const userData = join(home, 'Library/Application Support/Elanous');
      const install = join(home, 'Applications/Elanous.app');
      const moved = join(home, 'Other Apps/Elanous.app');
      const setupPage = 'src/setup.html';
      const layout = (bundle: string) => ({
        appPath: join(bundle, 'Contents/Resources/app.asar'),
        resourcesPath: join(bundle, 'Contents/Resources'),
        userData,
        devMainDir: join(root, 'unavailable repo/dist'),
      });
      const initial = firstRunPaths(layout(install));
      const fixturePage = join(layout(install).appPath, setupPage);
      mkdirSync(dirname(fixturePage), { recursive: true });
      if (config.files.includes(setupPage)) copyFileSync(join(desktopDir, setupPage), fixturePage);
      mkdirSync(join(layout(install).resourcesPath, 'setup-guide'));
      const homeSetupPage = initial.setupPage === fixturePage && existsSync(initial.setupPage);
      const consent = join(initial.stateDir, 'consent.json');
      writeConsentFile(consent, { account: 'not-now' });
      const installer = saveInstallerScript(initial.workDir, new TextEncoder().encode('pwd -P\n'));
      const execution = await runStreaming('/bin/sh', [installer], {
        env: childEnv(null, { PATH: '/unavailable' }, home), timeoutMs: 5_000,
      });

      mkdirSync(dirname(moved), { recursive: true });
      renameSync(install, moved);
      const relocated = firstRunPaths(layout(moved));
      const checks = {
        installGuide,
        homeSetupPage,
        relocatedSetup: !existsSync(initial.setupPage) && existsSync(relocated.setupPage)
          && relocated.setupPage === join(layout(moved).appPath, setupPage),
        relocatedGuide: relocated.guideDir === join(layout(moved).resourcesPath, 'setup-guide') && existsSync(relocated.guideDir),
        relocatedCli: relocated.resourcesDir === layout(moved).resourcesPath,
        accountState: relocated.stateDir === userData && relocated.workDir === join(userData, 'first-run')
          && readConsentFile(join(relocated.stateDir, 'consent.json'))?.account === 'not-now',
        installerCwd: execution.code === 0 && execution.stdout.trim() === realpathSync(home),
      };
      ctx.recorder.event('desktop.mac.standard-user-install', checks);
      const failed = Object.entries(checks).filter(([, passed]) => !passed).map(([check]) => check);
      return failed.length === 0 ? { ok: true } : {
        ok: false, reason: `Standard-user install checks failed: ${failed.join(', ')}`, diff: JSON.stringify(checks),
      };
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  },
}];
