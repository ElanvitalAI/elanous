import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { harvestPaths, parseHarvestRoutePolicy } from '../../../kit/fleet-harvest-route/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50959-RACE',
  title: 'Harvest commits after mutex takeover',
  async run(ctx) {
    const dir = mkdtempSync(join(ctx.universeRoot, 'harvest-fence-'));
    const failures: string[] = [];
    try {
      const policy = parseHarvestRoutePolicy(Bun.YAML.parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/fleet-harvest-route.yaml'), 'utf8')));
      const paths = harvestPaths(dir, policy);
      for (const kind of ['envelope', 'claim'] as const) {
        for (const mode of ['setup', 'old']) {
          const child = spawnSync(process.execPath, [join(import.meta.dir, 'COREFIX-50959-race-child.ts'), mode, kind, dir], { encoding: 'utf8' });
          if (child.status !== 0) throw new Error(`${kind} ${mode}: ${child.stderr} ${child.stdout}`);
          if (mode === 'old' && !child.stdout.includes('"triggered":true')) throw new Error(`${kind}: ownership check not reached`);
        }
        const pr = kind === 'envelope' ? 501 : 502;
        const result = JSON.parse(readFileSync(join(paths.claims, `${pr}${kind === 'envelope' ? '.envelope' : ''}.json`), 'utf8'));
        if (result.head !== 'b'.repeat(40) || (kind === 'claim' && result.by !== 'shell')) {
          failures.push(`${kind}: expected successor head=${'b'.repeat(40)}${kind === 'claim' ? ' by=shell' : ''}, observed head=${result.head} by=${result.by}`);
        }
      }
      // Pause at the final ownership check itself: a takeover cannot pass the
      // commit fence, but it must succeed after the first owner releases it.
      for (const kind of ['envelope', 'claim'] as const) {
        const fencedDir = mkdtempSync(join(dir, `fenced-${kind}-`));
        for (const mode of ['setup', 'fenced', 'new-after']) {
          const child = spawnSync(process.execPath, [join(import.meta.dir, 'COREFIX-50959-race-child.ts'), mode, kind, fencedDir], { encoding: 'utf8' });
          if (child.status !== 0) { failures.push(`${kind} ${mode}: expected successful process, observed ${child.stderr} ${child.stdout}`); continue; }
          const output = JSON.parse(child.stdout);
          if (mode === 'fenced' && (!output.triggered || output.competingBusy !== true)) failures.push(`${kind} commit fence: expected competing takeover busy=true, observed triggered=${output.triggered} busy=${output.competingBusy}`);
          if (mode === 'new-after' && output.busy) failures.push(`${kind} retry: expected successor not busy, observed busy=${output.busy}`);
        }
        const pr = kind === 'envelope' ? 501 : 502;
        const result = JSON.parse(readFileSync(join(harvestPaths(fencedDir, policy).claims, `${pr}${kind === 'envelope' ? '.envelope' : ''}.json`), 'utf8'));
        if (result.head !== 'b'.repeat(40) || (kind === 'claim' && result.by !== 'shell')) failures.push(`${kind} retry: expected successor head=${'b'.repeat(40)}, observed head=${result.head} by=${result.by}`);
      }
      return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  },
}];
