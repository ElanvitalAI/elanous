import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { cancel, fileDeskStore, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const head = 'a'.repeat(40), landing = 'b'.repeat(40), now = Date.parse('2026-12-31T00:00:00Z');
export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'EVERY-CELL-IS-MEASURED-AT-ITS-LANDING', title: 'Every cell is measured at its landing',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'landing-measure'), memory = fileMemory(root), store = fileDeskStore(join(root, 'desk'));
    const kinds = parseJobKinds(readFileSync(join(repo, 'graphs/policies/job-kinds.yaml'), 'utf8'));
    const cells: CellIn[] = [101, 102, 103, 104, 105, 106].map(pr => ({ id: `CELL-${pr}`, status: 'yellow', evidence: `#${pr}`, title: 'Waiting', doneCriterion: 'The result is confirmed' }));
    const facts = new Map(cells.map((c, i) => [i + 101, { pr: i + 101, merged: true, landedHead: head, filesLanding: landing,
      files: [i === 1 ? 'src/auth/login.ts' : 'src/a.ts'], securityFindings: [], reviewCoreClear: true,
      binding: { declared: [c.id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
      receipt: { head, dir: 'receipt', focusedFiles: 1, focused: null, mergeMainError: true, stoppedAt: ['merge-main'] } } as unknown as PrFacts]));
    const calls: Record<string, string>[] = [], signed: string[] = [];
    let time = now;
    const ports = { memory, stageInputs: () => ({ evidenceBacklog: 0, cacheHitRatio: null, availableBodies: 4, busyBodies: 0, costLastHour: null }), merged: new Set([101, 102, 103, 104, 105, 106]), readCell: (id: string) => cells.find(c => c.id === id) ?? null, freshFacts: () => facts,
      sign: (id: string) => { signed.push(id); }, expireHolds: () => [], answerHand: () => null, escalateHand: () => null, post: () => null,
      desk: { collect: () => [], submit: (kind: string, params: Record<string, string>) => {
        calls.push(params); const r = submit(store, kinds, { kind, by: 'JUDGE-BUTLER', params }, time);
        return { key: r.job.key, status: r.job.status, reused: r.reused, requeued: r.requeued, attempt: r.job.attempt, reason: r.reason };
      } } } as unknown as ButlerPorts;
    const tick = () => withPolicies({ receipt_remeasure_max: 2 }, () => runTick({ now: new Date(time), version: 'test', cells, prFacts: facts, holds: [], blocks: [], hands: [], receiptAskJobs: store.list() } as ButlerView, ports));
    const first = await tick();
    if (calls.length !== 6 || calls.some(c => c.landing !== landing)) return { ok: false, diff: `C1 expected six landing asks; got ${JSON.stringify(calls)} report ${JSON.stringify(first)}` };
    if (!first.notSigned.some(r => r.cell === 'CELL-102' && r.why.includes('security-4'))) return { ok: false, diff: `C3 sensitive reading was not required: ${JSON.stringify(first.notSigned)}` };
    const jobs = store.list();
    cancel(store, jobs.find(j => j.params.pr === '101')!.key, ++time);
    for (const [pr, status, why, rc] of [['102', 'failed', 'infra memory: over 32 GB', null], ['103', 'done', 'tests red', 1], ['105', 'failed', 'infra server failure', null], ['106', 'done', 'tests green', 0]] as const) {
      const j = jobs.find(j => j.params.pr === pr)!;
      store.write({ ...j, status, result: { rc, why }, endedAt: new Date(++time).toISOString() });
    }
    calls.length = 0; time += 1000;
    const second = await tick();
    const asked = calls.map(c => c.pr).sort().join(',');
    if (asked !== '101,102,105') return { ok: false, diff: `C2/E1 expected cancelled, memory and server only; got ${asked}, rows ${JSON.stringify(second.notSigned)}` };
    if (signed.length) return { ok: false, diff: `C3 expected no signatures; got ${signed}` };
    if (!second.notSigned.some(r => r.cell === 'CELL-102')) return { ok: false, diff: `C3 sensitive row missing: ${JSON.stringify(second.notSigned)}` };
    // The same cancelled check can consume only the configured two retries.
    for (let round = 0; round < 2; round++) {
      const j = store.list().find(j => j.params.pr === '101')!;
      cancel(store, j.key, ++time); calls.length = 0; time += 1000;
      const report = await tick();
      if (round === 0 && !calls.some(c => c.pr === '101')) return { ok: false, diff: `E2 second retry missing: ${JSON.stringify(calls)}` };
      if (round === 1 && (calls.some(c => c.pr === '101') || !report.notSigned.some(r => r.cell === 'CELL-101' && r.why.includes('retries exhausted'))))
        return { ok: false, diff: `E2 expected exhaustion in row without ask: ${JSON.stringify({ calls, rows: report.notSigned })}` };
    }
    return { ok: true };
  },
}];
