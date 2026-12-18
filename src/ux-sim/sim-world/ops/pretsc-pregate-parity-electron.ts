// #46386 · run both gate entry points on a tiny main + desktop-only head.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const shell = 'apps/desktop/src/atelier-app/app-shell.ts';
const ambient = 'apps/desktop/src/electron-ambient.d.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PRETSC-PREGATE-PARITY-ELECTRON',
  title: 'Desktop Electron imports and invalid members agree across both type gates',
  async run(ctx) {
    const root = ctx.universeRoot;
    const cwd = join(root, 'checkout');
    const put = (file: string, text: string) => {
      mkdirSync(dirname(join(cwd, file)), { recursive: true });
      writeFileSync(join(cwd, file), text);
    };
    const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
    const read = (file: string) => readFileSync(join(repo, file), 'utf8');
    put(ambient, read(ambient));
    put('tsconfig.gate.json', read('tsconfig.gate.json'));
    const config = JSON.parse(read('tsconfig.json'));
    config.compilerOptions.types = [];
    put('tsconfig.json', JSON.stringify(config));
    // Keep the fixture below the hub threshold and exercise the affected program.
    for (let i = 0; i < 8; i++) put(`src/base${i}.ts`, 'export {};\n');
    git('init', '-q');
    const commit = (message: string) => {
      git('add', 'apps/desktop/src', 'src', 'tsconfig.json', 'tsconfig.gate.json');
      git('-c', 'user.name=SimKit', '-c', 'user.email=sim@example.invalid', 'commit', '-qm', message);
      return git('rev-parse', 'HEAD');
    };
    const base = commit('main');
    mkdirSync(join(cwd, 'node_modules'));
    for (const name of ['typescript', 'bun-types']) symlinkSync(join(repo, 'node_modules', name), join(cwd, 'node_modules', name));
    // Isolate the slot ledger, declaration overlay and merge-base cache from the real host.
    for (const name of ['tsc-radius', 'tsc-radius-compiler', 'tsc-radius-slots', 'tsc-radius-dts']) {
      put(`${name}.yaml`, read(`graphs/policies/${name}.yaml`).replaceAll('~/.cache/', `${root}/cache/`));
    }
    const env = { ...process.env, ELANOUS_GATE_REMOTE_CHILD: "1", TSC_BASE_REF: base, ELANOUS_TSC_RADIUS_POLICY: join(cwd, 'tsc-radius.yaml'),
      ELANOUS_TSC_SLOT_DIR: join(root, 'slots'), ELANOUS_TSC_BASE_CACHE_DIR: join(root, 'base'),
      ELANOUS_TSC_SLOTS: '0', ELANOUS_TSC_CACHE_DIR: '', ELANOUS_IMPORT_SCAN_CACHE: '0' };
    for (const installed of [false, true]) {
      if (installed) put('apps/desktop/node_modules/electron/index.d.ts', 'export class BrowserWindow { isDestroyed(): boolean }\n');
      for (const invalid of [false, true]) {
        put(shell, `import type { BrowserWindow as ElectronWindow } from 'electron';
export const owns = (win: ElectronWindow, sender: Electron.WebContents) => sender === win.webContents;
export const closed = (win: ElectronWindow) => win.${invalid ? 'missingWindowMember' : 'isDestroyed'}();
`);
        const head = commit('app-shell');
        for (const [gate, script, ...args] of [
          ['pregate', 'scripts/ci-typecheck-changed.ts', '--local'],
          ['pre-tsc', 'scripts/land/tsc-radius.ts', 'check', '--main', base, '--head', head, '--src', cwd],
        ]) {
          const result = spawnSync(process.execPath, [join(repo, script), ...args], { cwd, env, encoding: 'utf8', timeout: 30000 });
          const out = result.stdout + result.stderr;
          const measured = gate === 'pregate' ? out.includes('"mode":"affected"') : out.includes('radius=affected');
          const ok = measured && !out.includes('TS2307') && (invalid
            ? result.status === 1 && out.includes('TS2339') && out.includes('missingWindowMember')
            : result.status === 0 && !out.includes('error TS'));
          ctx.recorder.event('desktop.typecheck', { gate, installed, invalid, exit: result.status, ok });
          if (!ok) return { ok: false, reason: `${gate} installed=${installed} invalid=${invalid}`, diff: out.slice(-2000) };
        }
      }
    }
    return { ok: true };
  },
}];
