// Regression: a repair shipment must retain the main merged after its conflict-seeded base.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadShipToHqPolicy, shipLocal } from '../../../worker/capsule-ship-to-hq.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-EA73B668A2E1004BA4FF-20556-PROOF',
  title: 'Repair shipment keeps the merged main ancestor',
  async run(ctx) {
    const repo = mkdtempSync(join(ctx.universeRoot, 'repair-ancestry-'));
    const git = (args: readonly string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=SimKit', '-c', 'user.email=sim@example.invalid', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const save = (name: string, text: string) => { writeFileSync(join(repo, name), text); git(['add', '-A']); git(['commit', '-qm', name]); return git(['rev-parse', 'HEAD']).trim(); };
    try {
      git(['init', '-q', '-b', 'main']);
      const fork = save('base', 'base\n');
      const oldMain = save('old-main', 'old\n');
      const pinned = save('new-main', 'new\n');
      git(['update-ref', 'refs/remotes/origin/main', oldMain]);
      git(['checkout', '-q', '--detach', fork]);
      save('repair', 'before\n');
      git(['merge', '-q', '--no-edit', oldMain]);
      const base = git(['rev-parse', 'HEAD']).trim();
      git(['merge', '-q', '--no-edit', pinned]);
      save('repair', 'fixed\n');
      const shipment = shipLocal({ id: 'proof', goalId: 'LAND-REPAIR-60941', goal: 'repair', baseSha: base,
        end: { state: 'done', turns: 1, sessionId: null, reason: 'done', reply: '' },
        policy: loadShipToHqPolicy(resolve(import.meta.dir, '../../../../graphs/policies/worker-fleet.yaml')),
        repair: { pr: 60941, main: pinned, mark: { trailer: 'Land-Repair', value: 'rro' } }, git });
      const parents = shipment.head ? git(['log', '-1', '--format=%P', shipment.head]).trim().split(' ') : [];
      const files = shipment.head ? git(['diff', '--name-only', `${pinned}...${shipment.head}`]).trim() : '';
      const content = shipment.head ? git(['show', `${shipment.head}:repair`]) : '';
      const clean = git(['status', '--porcelain']).trim();
      ctx.recorder.event('repair-shipment', { shipment, parents, files, content, clean });
      if (!shipment.line.startsWith('CAPSULE_SHIP ') || parents.length !== 2 || parents[0] !== base || parents[1] !== pinned || files !== 'repair' || content !== 'fixed\n' || clean !== '')
        return simWorldFailure('repair shipment lost merged main or repair work', JSON.stringify({ shipment, parents, files, content, clean }));
      return { ok: true };
    } finally { rmSync(repo, { recursive: true, force: true }); }
  },
}];
