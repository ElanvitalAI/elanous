import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { landReadDeps } from '../../../cli/land-graph-cli.js';
import { gitAt, mainMergedIndexPath, mergedOnMain, savedLanded } from '../../../land-graph/landed-local.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48652',
  title: 'Repair and fleet discard pre-first-parent merged indexes',
  async run(ctx) {
    const failures: string[] = [];
    for (const moved of [false, true]) {
      const root = mkdtempSync(join(ctx.universeRoot, 'old-index-'));
      const git = (...args: string[]) => execFileSync('git', ['-C', root, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', ...args], { encoding: 'utf8' }).trim();
      git('init', '-q', '-b', 'main');
      git('commit', '-q', '--allow-empty', '-m', 'base (#1)');
      git('checkout', '-q', '-b', 'side');
      git('commit', '-q', '--allow-empty', '-m', 'inner work (#42)');
      const inner = git('rev-parse', 'HEAD');
      git('checkout', '-q', 'main');
      git('merge', '-q', '--no-ff', '-m', 'land side (#2)', 'side');
      const tip = git('rev-parse', 'HEAD');
      if (moved) git('commit', '-q', '--allow-empty', '-m', 'next (#3)');
      git('update-ref', 'refs/remotes/origin/main', 'HEAD');
      const file = mainMergedIndexPath(root);
      mkdirSync(dirname(file), { recursive: true });
      const merge = (sha: string) => ({ sha, committedAt: '2026-12-22T00:00:00Z' });
      const legacy = JSON.stringify({ v: 1, tip, oldestPr: 1, merges: { 2: merge(tip), 42: merge(inner) } });
      writeFileSync(file, legacy);
      const fleetRoot = join(root, 'fleet-state');
      const fleetFile = mainMergedIndexPath(fleetRoot);
      mkdirSync(dirname(fleetFile), { recursive: true });
      writeFileSync(fleetFile, legacy);
      const legacySaved = savedLanded(root);
      const calls: number[] = [];
      const deps = landReadDeps({ root, slug: null }, root, root, {}, args => {
        calls.push(Number(args[2]));
        return { state: 'OPEN', baseRefName: 'main' };
      }, () => git('rev-parse', 'HEAD'));
      const status = await deps.repairReconcile!.prStatus!(42);
      const landed = deps.landedOnMain(2);
      const fleet = mergedOnMain(fleetRoot, gitAt(root));
      const fleetFalse = fleet(42);
      const fleetTrue = fleet(2);
      const rebuiltSaved = savedLanded(root);
      const label = moved ? 'advanced tip' : 'same tip';
      if (status?.state !== 'OPEN' || calls.length !== 1 || calls[0] !== 42)
        failures.push(`C1 ${label}: expected OPEN and PR query [42], observed ${JSON.stringify({ status, calls })}`);
      if (!landed || fleetFalse || !fleetTrue || legacySaved !== null || !rebuiltSaved || rebuiltSaved(42) || !rebuiltSaved(2))
        failures.push(`E1 ${label}: expected #2 merged, #42 not merged and legacy cache rejected, observed ${JSON.stringify({ landed, fleetFalse, fleetTrue, legacyAccepted: legacySaved !== null, saved42: rebuiltSaved?.(42), saved2: rebuiltSaved?.(2) })}`);
      if (status?.state !== 'OPEN' || calls[0] !== 42 || fleetFalse)
        failures.push(`U1 ${label}: expected repair PR lookup OPEN and fleet false on shipped readers, observed ${JSON.stringify({ status, calls, fleetFalse })}`);
    }
    return failures.length ? { ok: false, reason: failures.join('\u2028'), diff: failures.join('\u2028') } : { ok: true };
  },
}];
