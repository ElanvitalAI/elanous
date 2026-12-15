import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readBook, writeBook, type FinishCand } from '../../../land-graph/finisher.js';
import { executeFinisherBatch, type FinisherCompletion } from '../../../land-graph/finisher-desk.js';
import { appendLedger, tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

export async function runSmartMergeBacklog(root: string, seed: number, trigger = 'smart-merge-llm-push') {
  const now = () => new Date('2026-12-14T13:11:00Z');
  const orgPath = join(root, 'federation.yaml');
  writeFileSync(orgPath, 'org:\n  duties:\n    landing: TC\n    veto: JUD');
  const makePr = (number: number): PrInfo => ({
    number, head: number.toString(16).padStart(40, 'a'), base: 'main', draft: false, state: 'OPEN',
    title: `#${number}`, author: 'TC', headRef: `branch-${number}`, files: ['src/fixture.ts'],
  });
  const firstPr = 47000 + seed * 1000;
  const backlog = Array.from({ length: 100 }, (_, i) => makePr(firstPr + i));
  const pushed = makePr(firstPr + backlog.length);
  const oldHead = 'b'.repeat(40);
  const prs = [...backlog, pushed];
  const submitted: number[][] = [];
  const launched: Array<{ pr: number; head: string }> = [];
  const measured = new Set<number>();
  let completion: FinisherCompletion | undefined;
  const finisher: NonNullable<LandDeps['finisher']> = {
    alive: () => false,
    refresh: () => ({ result: 'error', why: 'unexpected refresh' }),
    launchPregate: pr => { launched.push({ pr: pr.number, head: pr.head }); return { ok: true }; },
  };
  const deps: LandDeps = {
    now, clock: () => now().getTime(), stateRoot: root, mode: 'live', slots: 0, org: { path: orgPath },
    listPrs: async () => prs, prNow: async n => prs.find(p => p.number === n) ?? null,
    olderReceiptHead: n => n === pushed.number ? oldHead : null,
    receipt: (n, head) => measured.has(n) ? { head, dir: root, rawDir: root, host: 'host-a', focused: [] } : null,
    focused: () => ({ pass: 1, fail: 0 }), security: () => [],
    land: async () => { throw new Error('unexpected land'); }, post: () => {}, record: () => {},
    finisher,
    finisherDesk: {
      open: () => [],
      collect(apply) { if (completion) { apply(completion); completion = undefined; } },
      submit(batch) {
        submitted.push(batch.map(c => c.pr.number));
        const key = `batch-${submitted.length}`;
        completion = { key, receipt: executeFinisherBatch(readBook(root), [...batch], {
          ...finisher, now, hasReceipt: () => null,
        }) };
        for (const c of batch) if (c.pr.number !== pushed.number) measured.add(c.pr.number);
        return key;
      },
    },
  };
  const pending: FinishCand[] = backlog.map(pr => ({ pr, kind: 'pregate', need: 'receipt' }));
  writeBook(root, { jobs: {}, pending }, now().getTime());
  appendLedger(root, {
    at: now().toISOString(), pr: pushed.number, head: pushed.head, mode: 'live',
    event: 'decision', action: 'refuse', cls: 'stale-head', why: `receipt ${oldHead} ≠ head ${pushed.head} · event: ${trigger}`,
    next: { owner: 'land-graph', action: 'finisher pregate' },
  });
  for (let tick = 0; tick <= backlog.length && !launched.some(j => j.pr === pushed.number); tick++) {
    const result = await tickLand(deps);
    if (result.error) throw new Error(result.error);
  }
  const next = await tickLand(deps);
  if (next.error) throw new Error(next.error);
  return {
    pushedTick: submitted.findIndex(batch => batch.includes(pushed.number)) + 1,
    pushedJobs: launched.filter(j => j.pr === pushed.number && j.head === pushed.head).length,
    batches: submitted.slice(0, 2).map(batch => batch.map(n => n - firstPr)),
  };
}

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'SMART-MERGE-PUSH-NO-REGATE',
  title: 'The next land tick submits a smart-merge head ahead of 100 pending pregates',
  async run(ctx) {
    const actual = await runSmartMergeBacklog(ctx.universeRoot, ctx.seed);
    ctx.recorder.event('land.smart-merge.pregate', actual);
    const expected = { pushedTick: 1, pushedJobs: 1, batches: [[100, 0, 1], [2, 3, 4]] };
    return JSON.stringify(actual) === JSON.stringify(expected)
      ? { ok: true } : { ok: false, diff: `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}` };
  },
}];
