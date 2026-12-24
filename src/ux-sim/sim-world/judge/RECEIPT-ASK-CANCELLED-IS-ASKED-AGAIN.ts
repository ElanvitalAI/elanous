import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { selfRunKey } from '../../../kit/requirement-judge/sim-run.js';
import { cancel, fileDeskStore, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const now = Date.parse('2026-12-25T00:00:00Z');
const head = (n: number) => n.toString(16).padStart(40, 'a');

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'RECEIPT-ASK-CANCELLED-IS-ASKED-AGAIN',
  title: 'The judge asks again for cancelled landed checks',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'receipt-again');
    const store = fileDeskStore(join(root, 'desk'));
    const kinds = parseJobKinds(readFileSync(join(repo, 'graphs/policies/job-kinds.yaml'), 'utf8'));
    const prs = [101, 102, 103, 104, 105, 106, 107, 108];
    const cells: CellIn[] = prs.map(pr => ({ id: `CELL-${pr}`, status: 'yellow', title: 'Waiting', evidence: `#${pr}`, doneCriterion: 'The result is confirmed' }));
    const facts = new Map(prs.map(pr => [pr, { pr, merged: true, landedHead: head(pr), files: pr === 108 ? null : ['src/a.ts'], securityFindings: [], reviewCoreClear: true,
      binding: { declared: [`CELL-${pr}`], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
      receipt: pr === 107 ? { head: head(pr), dir: 'PREGATE-GREEN/receipt', focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: ['src/a.test.ts'], grade: 'L2' } : null } as unknown as PrFacts]));
    for (const pr of prs.slice(0, 6)) {
      const job = submit(store, kinds, { kind: 'pregate-light', by: 'LAND', params: { pr: String(pr), head: head(pr) } }, now - 1000).job;
      if (pr <= 104) cancel(store, job.key, now - 500);
      else if (pr === 106) store.write({ ...job, status: 'running' });
    }
    const memory = fileMemory(root);
    const state = memory.readState();
    for (const pr of prs.slice(0, 7)) state.sent[selfRunKey('pregate-light', `${pr}:${head(pr).slice(0, 12)}`, null)] = new Date(now).toISOString();
    memory.writeState(state);
    const calls: string[] = [];
    const ports = { memory, merged: new Set(prs), readCell: (id: string) => cells.find(c => c.id === id) ?? null, freshFacts: () => facts,
      sign: () => {}, expireHolds: () => [], answerHand: () => null, escalateHand: () => null, post: () => null,
      desk: { collect: () => [], submit: (kind: string, params: Record<string, string>) => { calls.push(params.pr!); const r = submit(store, kinds, { kind, by: 'JUDGE-BUTLER', params }, now); return { key: r.job.key, status: r.job.status, reused: r.reused, requeued: r.requeued, attempt: r.job.attempt }; } } } as unknown as ButlerPorts;
    const view: ButlerView = { now: new Date(now), version: 'test', cells: [cells[7]!, ...cells.slice(0, 7)], prFacts: facts, holds: [], blocks: [], hands: [], receiptAskJobs: store.list().filter(j => j.kind === 'pregate-light') };
    const initial = store.list();
    for (const pr of prs.slice(0, 4)) if (initial.filter(j => j.params.pr === String(pr) && j.status === 'cancelled').length !== 1)
      return { ok: false, diff: `U1 cancelled check for ${pr}: expected one cancelled job, observed ${JSON.stringify(initial.filter(j => j.params.pr === String(pr)))}.` };
    await withPolicies({ desk_submit_per_tick: 4 }, () => runTick(view, ports));
    for (const pr of prs.slice(0, 4)) {
      const job = store.list().find(j => j.params.pr === String(pr));
      if (!calls.includes(String(pr))) return { ok: false, diff: `C1 ask for ${pr}: expected a new request, observed ${JSON.stringify(calls)}.` };
      if (job?.status !== 'queued' || job.params.merged !== 'true') return { ok: false, diff: `C1 desk for ${pr}: expected queued with merged true, observed ${JSON.stringify(job)}.` };
    }
    if (calls.includes('108')) return { ok: false, diff: `C1 priority: expected receipt-only cells first within the cap, observed ${JSON.stringify(calls)}.` };
    calls.length = 0;
    const edgeMemory = fileMemory(join(root, 'edge'));
    await withPolicies({ desk_submit_per_tick: 4 }, () => runTick({ ...view, cells: cells.slice(4, 7), receiptAskJobs: store.list() }, { ...ports, memory: edgeMemory }));
    for (const [pr, label] of [[105, 'queued'], [106, 'running'], [107, 'green']] as const)
      if (calls.includes(String(pr))) return { ok: false, diff: `E1 ${label}: expected no request, observed ${JSON.stringify(calls)}.` };
    calls.length = 0;
    const answered = (first: string, second: string) => [[first, 9000], [second, 1000]].map(([status, ago]) => ({ status: String(status), params: { pr: '105', head: head(105) }, submittedAt: new Date(now - Number(ago)).toISOString() }));
    for (const [first, second, asked] of [['cancelled', 'failed', false], ['failed', 'cancelled', true]] as const) {
      calls.length = 0;
      const again = fileMemory(join(root, `answered-${second}`));
      again.writeState({ ...again.readState(), sent: { [selfRunKey('pregate-light', `105:${head(105).slice(0, 12)}`, null)]: new Date(now).toISOString() } });
      await withPolicies({ desk_submit_per_tick: 4 }, () => runTick({ ...view, cells: [cells[4]!], receiptAskJobs: answered(first, second) }, { ...ports, memory: again }));
      if (calls.includes('105') !== asked) return { ok: false, diff: `E1 newest request ${second} after ${first}: expected ${asked ? 'a new request' : 'no new request'}, observed ${JSON.stringify(calls)}.` };
    }
    calls.length = 0;
    const mixed = { ...cells[7]!, evidence: '#107 #108' };
    const green = facts.get(107)!;
    const mixedFacts = new Map(facts);
    mixedFacts.set(107, { ...green, binding: { ...green.binding!, declared: ['CELL-107', 'CELL-108'] } });
    await withPolicies({ desk_submit_per_tick: 4 }, () => runTick({ ...view, cells: [mixed], prFacts: mixedFacts, receiptAskJobs: store.list() }, { ...ports, memory: fileMemory(join(root, 'mixed')) }));
    if (calls.includes('107')) return { ok: false, diff: `E1 green: expected no request for a green head, observed ${JSON.stringify(calls)}.` };
    if (!calls.includes('108')) return { ok: false, diff: `E1 other head: expected a request for the missing receipt, observed ${JSON.stringify(calls)}.` };
    return { ok: true };
  },
}];
