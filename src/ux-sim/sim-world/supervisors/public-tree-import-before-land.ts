import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { resolveAlwaysRatchetTests } from '../../../../scripts/ratchets/always-ratchets.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const testFile = 'scripts/ratchets/public-tree-import.test.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PUBLIC-TREE-IMPORT-BEFORE-LAND',
  title: 'Landing ratchet rejects public imports of desktop code',
  async run(ctx) {
    if (!resolveAlwaysRatchetTests(repo).includes(testFile)) return simWorldFailure('ratchet not wired', testFile);
    const root = mkdtempSync(join(ctx.universeRoot, 'public-import-'));
    const run = (cmd: string, args: string[]) => spawnSync(cmd, args, { cwd: root, encoding: 'utf8', env: { ...process.env, ELANOUS_GATE_BASE_SHA: 'main' }, timeout: 60000 });
    const git = (...args: string[]) => { const result = run('git', args); if (result.status !== 0) throw new Error(result.stderr); };
    const put = (path: string, text: string) => { mkdirSync(join(root, path, '..'), { recursive: true }); writeFileSync(join(root, path), text); };
    git('init', '-qb', 'main'); git('config', 'user.name', 'Sim'); git('config', 'user.email', 'sim@example.invalid');
    put('release/public-export.yaml', 'include: [apps/pwa/**, src/**]\nexclude: [src/desktop/**]\n');
    put('src/desktop/relay.ts', 'export const relay = 1;\n');
    put('src/decisions/old.ts', "import { relay } from '../desktop/relay';\nexport const old = relay;\n");
    put('apps/pwa/src/page.ts', 'export const page = 1;\n');
    git('add', '-A'); git('commit', '-qm', 'main'); git('checkout', '-qb', 'pr');
    const check = () => run(process.execPath, ['test', join(repo, testFile)]);
    const clean = check();
    put('src/decisions/old.ts', "import { relay } from '../desktop/relay';\nexport const old = relay + 1;\n");
    git('add', '-A'); git('commit', '-qm', 'touch file with pre-existing private import');
    const touched = check();
    put('apps/pwa/src/page.ts', "import { relay } from '../../../src/desktop/relay';\nexport const page = relay;\n");
    git('add', '-A'); git('commit', '-qm', 'introduce import');
    const broken = check();
    const text = broken.stdout + broken.stderr;
    ctx.recorder.event('public-import-ratchet', { clean: clean.status, touched: touched.status, broken: broken.status });
    if (clean.status !== 0 || touched.status !== 0 || broken.status !== 1 || !text.includes('apps/pwa/src/page.ts') || !text.includes('src/desktop/relay'))
      return simWorldFailure('landing ratchet did not reject the import', JSON.stringify({ clean: clean.status, touched: touched.status, broken: broken.status, text }));
    return { ok: true };
  },
}];
