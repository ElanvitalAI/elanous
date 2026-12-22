// REPAIR-CARD-WITHOUT-RECEIPT (0.4.25 P0). On 12-22 a repair was launched only for a head that already had a receipt row: the live wiring
// gave the card a key it does not accept, so the card fell back to the head's receipts. 52 of 92 failed heads had none (they were checked
// outside the product), so each run said «card write failed (not launched)» for them.
// The scene calls the live ports (liveReviewWaiverPorts) in their own process, over a real git repo and an empty receipt ledger.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const CODE = resolve(import.meta.dir, '../../../..');
const childSource = `
import { liveReviewWaiverPorts } from '${CODE}/src/cli/land-graph-cli.ts';
import { setElanousConfigDir } from '${CODE}/src/elanous-config-dir.ts';
const { root, heads } = JSON.parse(process.env.SIM_REPAIR_CARD);
setElanousConfigDir(root);
const owner = liveReviewWaiverPorts({ stateRoot: root, now: () => new Date(), post: () => {} }).repairOwner;
const out = {};
for (const [name, [pr, head]] of Object.entries(heads)) {
  const written = owner.recordCard({ pr, head, cell: 'LAND-REPAIR-' + pr, status: 'launching', owner: 'FLEET-BATCH', batch: 'rro-' + name, ref: 'sim' });
  out[name] = ('id' in written ? 'written' : 'refused') + ' ' + (owner.repairCard(pr, head).stage?.s ?? 'no card');
}
console.log('CARDS ' + JSON.stringify(out));
process.exit(0);
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REPAIR-CARD-WITHOUT-RECEIPT',
  title: 'A failed head with no receipt row gets its repair card from its own change; a head git does not hold gets none',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), `repair-card-s${ctx.seed}-`));
    try {
      const repo = join(root, 'repo'), state = join(root, 'state');
      mkdirSync(repo); mkdirSync(join(state, 'land-graph'), { recursive: true });
      const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@sim.invalid', ...args], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
      const commit = (file: string, text: string) => { writeFileSync(join(repo, file), text); git('add', '.'); git('commit', '-qm', file); return git('rev-parse', 'HEAD'); };
      git('init', '-q', '-b', 'main'); commit('base.txt', 'base\n');
      git('remote', 'add', 'origin', repo); git('fetch', '-q', 'origin');
      git('checkout', '-q', '-b', 'topic');
      const head = commit('fix.txt', 'fix\n');
      writeFileSync(join(state, 'config.json'), JSON.stringify({ land: { graph: { repo } } }));
      const child = join(root, 'child.ts'); writeFileSync(child, childSource);
      const text = execFileSync(process.execPath, [child], { cwd: CODE, encoding: 'utf8', timeout: 120_000,
        env: { ...process.env, HOME: root, GH_REPO: '', SIM_REPAIR_CARD: JSON.stringify({ root: state, heads: { noReceipt: [46731, head], again: [46731, head], notInGit: [46732, 'a'.repeat(40)] } }) } });
      const observed = JSON.parse(/^CARDS (.+)$/mu.exec(text)?.[1] ?? '{}') as Record<string, string>;
      ctx.recorder.event('repair.card', { observed });
      const want = { noReceipt: 'written launching', again: 'written launching', notInGit: 'refused no card' };
      return JSON.stringify(observed) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'observed ≠ expected', diff: JSON.stringify({ observed, want }) };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
