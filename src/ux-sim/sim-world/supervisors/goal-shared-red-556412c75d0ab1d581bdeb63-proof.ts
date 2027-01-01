import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { resolveAlwaysRatchetTests } from '../../../../scripts/ratchets/always-ratchets.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const ratchet = 'scripts/ratchets/public-tree-import.test.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-556412C75D0AB1D581BDEB63-PROOF',
  title: 'Public import landing ratchet preserves unrelated changes',
  async run(ctx) {
    if (!resolveAlwaysRatchetTests(repo).includes(ratchet)) return simWorldFailure('ratchet not wired', ratchet);
    const root = mkdtempSync(join(ctx.universeRoot, 'public-ratchet-'));
    const run = (cmd: string, args: string[]) => spawnSync(cmd, args, { cwd: root, encoding: 'utf8', env: { ...process.env, ELANOUS_GATE_BASE_SHA: 'main' }, timeout: 60_000 });
    const git = (...args: string[]) => { const r = run('git', args); if (r.status !== 0) throw new Error(r.stderr); };
    const put = (path: string, text: string) => { mkdirSync(join(root, path, '..'), { recursive: true }); writeFileSync(join(root, path), text); };
    const check = () => run(process.execPath, ['test', join(repo, ratchet)]);
    git('init', '-qb', 'main'); git('config', 'user.name', 'Sim'); git('config', 'user.email', 'sim@example.invalid');
    put('release/public-export.yaml', 'include: [apps/pwa/**, src/**]\nexclude: [src/desktop/**]\n');
    put('src/desktop/relay.ts', 'export const relay = 1;\n');
    put('apps/pwa/src/page.ts', 'export const page = 1;\n');
    put('src/decisions/feature.ts', 'export const feature = 1;\n');
    git('add', '-A'); git('commit', '-qm', 'main'); git('checkout', '-qb', 'pr');
    put('src/decisions/feature.ts', 'export const feature = 42;\n');
    git('add', '-A'); git('commit', '-qm', 'unrelated change');
    const clean = check();
    if (clean.status !== 0) return simWorldFailure('unrelated change failed ratchet', `${clean.status}: ${clean.stderr}`);
    put('apps/pwa/src/page.ts', "import { relay } from '../../../src/desktop/relay';\nexport const page = relay;\n");
    git('add', '-A'); git('commit', '-qm', 'public tree violation');
    const publicTree = check();
    if (publicTree.status !== 1 || !(publicTree.stdout + publicTree.stderr).includes('apps/pwa/src/page.ts')) return simWorldFailure('public tree violation missed', `${publicTree.status}: ${publicTree.stdout}${publicTree.stderr}`);
    put('apps/pwa/src/page.ts', 'export const page = 1;\n');
    put('src/decisions/new.ts', "import { relay } from '../desktop/relay';\nexport const added = relay;\n");
    git('add', '-A'); git('commit', '-qm', 'changed import violation');
    const changed = check();
    if (changed.status !== 1 || !(changed.stdout + changed.stderr).includes('src/decisions/new.ts')) return simWorldFailure('changed import violation missed', `${changed.status}: ${changed.stdout}${changed.stderr}`);
    put('src/decisions/new.ts', 'export const added = 1;\n');
    git('add', '-A'); git('commit', '-qm', 'repair import');
    const repaired = check();
    if (repaired.status !== 0) return simWorldFailure('repaired ratchet failed', `${repaired.status}: ${repaired.stdout}${repaired.stderr}`);
    if (readFileSync(join(root, 'src/decisions/feature.ts'), 'utf8') !== 'export const feature = 42;\n') return simWorldFailure('unrelated change lost', 'feature differs');
    ctx.recorder.event('public-import-proof', { clean: clean.status, publicTree: publicTree.status, changed: changed.status, repaired: repaired.status });
    return { ok: true };
  },
}];
