import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import type { FinishCand } from '../../../land-graph/finisher.js';
import { appendLedger, tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-FINISHER-CONCURRENCY-KNOB',
  title: 'Guardian knob controls the next land finisher tick',
  async run(ctx) {
    const stateRoot = ctx.universeRoot;
    const org = join(stateRoot, 'federation.yaml');
    writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
    const cli = (...args: string[]) => {
      const result = spawnElanousSync(['--config-dir', stateRoot, 'elan', 'knob', ...args], {
        stateDir: stateRoot, bin: join(import.meta.dir, '../../../../bin/elanous.mjs'), encoding: 'utf8',
      });
      if (result.status !== 0) throw new Error(String(result.error ?? result.stderr));
      return String(result.stdout);
    };

    // Split the 108 pending PRs between missing receipts and stale bases.
    const prs: PrInfo[] = Array.from({ length: 108 }, (_, i) => ({
      number: i + 1, head: (i + 1).toString(16).padStart(40, '0'), base: 'main', draft: false,
      state: 'OPEN', headRef: `branch-${i + 1}`, title: `Synthetic PR ${i + 1}`, author: 'TC', files: [`src/f${i + 1}.ts`],
    }));
    for (const pr of prs.slice(54)) appendLedger(stateRoot, {
      at: '2026-12-15T08:59:00Z', pr: pr.number, head: pr.head, mode: 'live',
      event: 'refused', cls: 'stale-base-revert', why: 'Synthetic stale base',
    });

    const batches: Array<readonly FinishCand[]> = [];
    const completed = new Set<number>();
    let now = new Date('2026-12-15T09:00:00Z');
    const deps: LandDeps = {
      now: () => now, stateRoot, mode: 'live', slots: 0, org: { path: org },
      listPrs: async () => prs.filter(pr => !completed.has(pr.number)),
      prNow: async n => completed.has(n) ? null : prs[n - 1] ?? null,
      receipt: (n, head) => n > 54 ? {
        dir: `/synthetic/${n}`, head, host: 'gate-a', focused: ['src/example.test.ts'], rawDir: '',
      } : null,
      olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
      land: async () => { throw new Error('No land slots in this scene'); }, post: () => {}, record: () => {},
      finisher: {
        launchPregate: () => { throw new Error('The desk owns pregate execution'); },
        alive: () => false,
        refresh: () => { throw new Error('The desk owns refresh execution'); },
      },
      finisherDesk: {
        open: () => [],
        collect: () => {},
        submit: batch => { batches.push(batch); return `batch-${batches.length}`; },
      },
    };
    const counts = (batch: readonly FinishCand[] = []) =>
      [batch.filter(c => c.kind === 'pregate').length, batch.filter(c => c.kind === 'refresh').length];
    const beforeListing = cli('ls');
    const beforeTick = await tickLand(deps);
    const before = counts(batches[0]);
    for (const candidate of batches[0] ?? []) completed.add(candidate.pr.number);

    const reason = 'Drain the synthetic backlog';
    const write = cli('set', 'land.finisher.concurrency', '6', reason);
    const afterListing = cli('ls');
    now = new Date('2026-12-15T09:01:00Z');
    await tickLand(deps);
    const measured = { pending: beforeTick.decisions.length, before, after: counts(batches[1]), beforeListing, write, afterListing };
    ctx.recorder.event('land.finisher.concurrency', measured);
    const ok = batches.length === 2 && measured.pending === 108 && before.join() === '3,3' && measured.after.join() === '6,6'
      && beforeListing.includes('land.finisher.concurrency · kept · 3→3')
      && write.includes('land.finisher.concurrency · 3→6 · Drain the synthetic backlog')
      && afterListing.includes('land.finisher.concurrency · kept · 3→6') && afterListing.includes(reason);
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify(measured) };
  },
}];
