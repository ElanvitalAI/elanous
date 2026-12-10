// LAND-REPAIR-42858-2 — proves refusal next names the blocker and required change
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseTrainSituations } from '../../../land-graph/train/adapt.js';
import { emptyTrainResult, trainHandlers, type TrainPorts } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import type { RefusalNext } from '../../../land-graph/train/refusals.js';
import type { SimWorldScenario } from '../types.js';

const ROOT = resolve(import.meta.dir, '../../../..');
const T0 = Date.parse('2026-12-06T12:00:00Z');
const MIN = 60_000;
const UP: Record<string, string> = { 'TRAIN-MANAGER': 'COS', COS: 'OP' };
type Row = Record<string, unknown>;

function makeRows(n: number, fromMs: number, prs: number, prBase: number, shape: Row): Row[] {
  return Array.from({ length: n }, (_, i) => ({
    at: new Date(fromMs + Math.floor((i * 50 * MIN) / n)).toISOString(),
    pr: prBase + (i % prs),
    head: `h${i % prs}`,
    ...shape,
  }));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'LAND-REPAIR-42858-2',
    title: 'proves refusal next names the blocker and required change',
    async run(ctx) {
      const situations = parseTrainSituations(readFileSync(join(ROOT, 'graphs/land/train-situations.yaml'), 'utf8'));
      const policy = parseLandTrainPolicy(readFileSync(join(ROOT, 'graphs/policies/land-train.yaml'), 'utf8'));
      const ledgerPath = join(ctx.universeRoot, 'train.jsonl');
      writeFileSync(ledgerPath, '');
      const posts: string[] = [];
      const prBase = 42800 + ctx.seed * 10;

      const runAdapt = async (nowMs: number, landRows: readonly Row[], history: readonly Row[]) => {
        const ports = {
          now: () => nowMs,
          ledger: (row: Row) => appendFileSync(ledgerPath, JSON.stringify({ at: new Date(nowMs).toISOString(), ...row }) + '\n'),
          history: () => history,
          situations: () => situations,
          supervise: {
            accountable: 'TRAIN-MANAGER',
            rows: () => landRows,
            upOf: (id: string) => UP[id] ?? null,
            post: (_act: unknown, detail: string) => { posts.push(detail); return `sig:${posts.length}`; },
            kpi: () => {},
          },
        } as unknown as TrainPorts;
        return trainHandlers([], ports, policy, emptyTrainResult())['land-train-adapt']!({} as never);
      };

      const readActs = (): Array<{ act: string; code: string; next?: RefusalNext }> =>
        readFileSync(ledgerPath, 'utf8').trim().split('\n').filter(Boolean)
          .map(line => JSON.parse(line) as Row)
          .filter(row => row.event === 'train.supervise')
          .map(row => ({ act: String(row.act), code: String(row.code), ...(row.next ? { next: row.next as RefusalNext } : {}) }));

      // Phase 1: receipt + host top-2 patterns both emit next with blocker and requiredChange.
      const phase1Rows = [
        ...makeRows(28, T0 - 55 * MIN, 4, prBase, { event: 'receipt.security-repair', why: 'Receipt source could not be verified' }),
        ...makeRows(22, T0 - 55 * MIN, 3, prBase + 100, { event: 'decision', action: 'wait', cls: 'focused-unreadable', why: 'host-unavailable sim-host-unhealthy (unhealthy)' }),
      ];
      await runAdapt(T0, phase1Rows, []);
      const acts1 = readActs();
      const recNext = acts1[0]?.next;
      const hostNext = acts1[1]?.next;
      const expectPrs = `#${prBase},#${prBase + 1},#${prBase + 2},#${prBase + 3}`;
      ctx.recorder.event('phase1-acts', { count: acts1.length, acts: acts1, postCount: posts.length });
      if (acts1.length !== 2 || !recNext || !hostNext) {
        return { ok: false, diff: `expected 2 supervised acts with next, got ${JSON.stringify(acts1)}` };
      }
      if (recNext.owner !== 'GATE-DESK'
        || recNext.blocker !== `receipt.security-repair (28×/4PR · prs=${expectPrs}): Receipt source could not be verified`
        || recNext.requiredChange !== `repair receipt verification/re-issuance in gate-desk for receipt.security-repair (PRs ${expectPrs})`) {
        return { ok: false, diff: `unexpected receipt next: ${JSON.stringify(recNext)}` };
      }
      if (hostNext.owner !== 'GUARDIAN'
        || !hostNext.blocker.includes('host-unavailable')
        || !hostNext.blocker.includes('hosts=sim-host-unhealthy')
        || !hostNext.requiredChange.includes('exclude/reroute host(s) sim-host-unhealthy')) {
        return { ok: false, diff: `unexpected host next: ${JSON.stringify(hostNext)}` };
      }
      if (!posts[0]?.includes('차단 receipt.security-repair') || !posts[0]?.includes('필요 변경 repair receipt verification/re-issuance')) {
        return { ok: false, diff: `signal post missing blocker/requiredChange: ${posts[0] ?? 'none'}` };
      }

      // Phase 2: escalation (unhalved receipt) names step 1 owner + blocker; cleared host omits next.
      const history1 = readFileSync(ledgerPath, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as Row);
      const phase2Rows = [
        ...makeRows(28, T0 + 10 * MIN, 4, prBase, { event: 'receipt.security-repair', why: 'Receipt source could not be verified' }),
        ...makeRows(2, T0 + 10 * MIN, 1, prBase + 100, { event: 'decision', action: 'wait', cls: 'focused-unreadable', why: 'host-unavailable sim-host-unhealthy (unhealthy)' }),
      ];
      await runAdapt(T0 + 65 * MIN, phase2Rows, history1);
      const acts2 = readActs().slice(2);
      ctx.recorder.event('phase2-acts', { acts: acts2 });
      const hitlAct = acts2.find(a => a.act === 'hitl');
      const clearedAct = acts2.find(a => a.act === 'cleared');
      if (!hitlAct?.next || hitlAct.next.owner !== 'COS'
        || !hitlAct.next.blocker.includes('not halved in 60 min (28 → 28)')
        || !hitlAct.next.requiredChange.includes('escalate step 1 to COS (GATE-DESK/receipt unresolved)')) {
        return { ok: false, diff: `unexpected hitl next: ${JSON.stringify(hitlAct)}` };
      }
      if (!clearedAct || clearedAct.code !== 'host-unavailable' || clearedAct.next !== undefined) {
        return { ok: false, diff: `unexpected cleared act: ${JSON.stringify(clearedAct)}` };
      }
      ctx.recorder.event('simkit.metric', { actsWithNext: acts1.length + 1 });
      return { ok: true };
    },
  },
];
