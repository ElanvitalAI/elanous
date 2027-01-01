// Exercise the installed CLI, not a simulated landing or a Git history.
// Changes: tests only — main already routes desktop-installed CLI updates to the app; this proof exercises the installed entry.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { installedCommandFixture } from './self-update-exec-fixture.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-54152-PROOF',
  title: 'The installed update command names the desktop app update door',
  async run(ctx) {
    const root = join(ctx.universeRoot, `command-${ctx.engine}-${ctx.seed}`);
    const fixture = installedCommandFixture(root);
    const app = join(root, 'resources', 'cli', 'elanous.tgz');
    const expected = 'self-update: Update from the app. This CLI was installed by the Elanous desktop app, so open Elanous › Check for Updates… in the app.\n';
    for (const source of [app, 'C:\\Users\\test\\AppData\\Local\\Programs\\Elanous\\resources\\cli\\elanous.tgz']) {
      for (const tty of process.platform === 'win32' ? [false, false] : [true, false, false]) {
        const result = fixture.run(source, tty);
        if (result.rc !== 2 || result.error !== null || result.stdout !== expected || result.stderr !== '') {
          return simWorldFailure(`app-door-tty-${tty}`, JSON.stringify(result));
        }
        if (readFileSync(join(fixture.prefix, 'install.json'), 'utf8') !== JSON.stringify({ source, version: '1.0.0' })) {
          return simWorldFailure('app-door-install-record-changed', 'Desktop app update must not rewrite the install record');
        }
      }
    }
    // New desktop installations carry ownership even when the source resembles a release.
    const owned = fixture.run('https://example.invalid/releases/latest/download/elanous.tgz', false, true, 'desktop-app');
    if (owned.rc !== 0 || owned.error !== null || owned.stdout !== 'Update from the app: Elanous → Check for Updates… / 앱에서 업데이트: Elanous → 업데이트 확인…\n' || owned.stderr !== '') {
      return simWorldFailure('app-owner-door', JSON.stringify(owned));
    }
    if (readFileSync(join(fixture.prefix, 'install.json'), 'utf8') !== JSON.stringify({ source: 'https://example.invalid/releases/latest/download/elanous.tgz', version: '1.0.0', owner: 'desktop-app' })) {
      return simWorldFailure('app-owner-install-record-changed', 'Desktop-owned update must not rewrite the install record');
    }
    for (const source of ['https://example.invalid/releases/latest/download/elanous.tgz', fixture.checkout]) {
      const result = fixture.run(source, false, true);
      if (result.rc !== 0 || result.error !== null || result.stdout !== 'self-update: dry-run: 설치 파일을 변경하지 않았습니다 (현재 1.0.0)\n' || result.stderr !== '') {
        return simWorldFailure('other-install-dry-run', JSON.stringify(result));
      }
      if (readFileSync(join(fixture.prefix, 'install.json'), 'utf8') !== JSON.stringify({ source, version: '1.0.0' })) {
        return simWorldFailure('dry-run-install-record-changed', 'Dry run must not rewrite the install record');
      }
    }
    const missing = fixture.run('', false, true);
    if (missing.rc !== 2 || missing.error !== null || missing.stdout !== 'self-update: 설치 출처(install.json source)를 못 읽었다 — --from <체크아웃> 으로 지정하라\n' || missing.stderr !== '') {
      return simWorldFailure('missing-install-source', JSON.stringify(missing));
    }
    if (readFileSync(join(fixture.prefix, 'install.json'), 'utf8') !== JSON.stringify({ source: '', version: '1.0.0' })) {
      return simWorldFailure('missing-source-install-record-changed', 'A missing install source must not rewrite the install record');
    }
    ctx.recorder.event('app-door-real-command', { checked: true });
    return { ok: true };
  },
}];
