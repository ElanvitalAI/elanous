import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { appendLedger, tickLand, type PrInfo } from '../../../land-graph/land-graph.js';
import { landSignalOf, parseStageSlotsPolicy, planStageCap, stageSignals } from '../../../kit/stage-slots/index.js';
import { readFileSync } from 'node:fs';
import type { SimWorldScenario } from '../types.js';

const reason = 'authoritative ready backlog does not drive guardian slot scaling';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-CAPACITY-AUTOSCALE',
  title: 'Landing capacity follows authoritative ready demand within federated limits',
  async run(ctx) {
    const now = new Date('2026-12-02T12:00:00Z');
    const org = join(ctx.universeRoot, 'federation.yaml');
    writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
    const prs: PrInfo[] = Array.from({ length: 6 }, (_, i) => ({
      number: i + 1, head: String(i + 1).repeat(40), base: 'main', draft: false,
      state: 'OPEN', title: `Synthetic ${i + 1}`, author: 'TC', files: [`src/f${i + 1}.ts`],
    }));
    for (const pr of prs) appendLedger(ctx.universeRoot, {
      at: '2026-12-02T11:00:00Z', pr: pr.number, head: pr.head, mode: 'live', synthetic: true, event: 'decision', action: 'land', why: 'ready',
    });
    const tick = await tickLand({
      now: () => now, stateRoot: ctx.universeRoot, mode: 'live', synthetic: true, slots: 0, org: { path: org },
      listPrs: async () => prs, prNow: async n => prs.find(p => p.number === n) ?? null,
      receipt: (_n, head) => ({ dir: '/synthetic', head, host: 'gate-a', focused: ['src/example.test.ts'], rawDir: '' }),
      olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
      land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {},
    });
    ctx.recorder.event('land-graph', { ready: tick.ready, backlog: tick.backlog, decisions: tick.decisions });
    const backlog = tick.backlog;
    if (tick.ready !== 6 || backlog?.count !== 6 || backlog.ageMaxMin !== 60) {
      return { ok: false, reason: 'land graph ready backlog differs', diff: JSON.stringify({ ready: tick.ready, backlog, expected: { ready: 6, count: 6, ageMaxMin: 60 } }) };
    }
    // A tick can report ready work without a capacity-wait decision. The graph's backlog is the authoritative input.
    const makeSignal = (at: Date) => landSignalOf({ landed: [], decisions: [], backlog }, [], 1, at, at);
    const signals = stageSignals([makeSignal(new Date(now.getTime() - 300_000)), makeSignal(now)], 'land');
    const policy = parseStageSlotsPolicy(parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/stage-slots.yaml'), 'utf8'))).stages.land!;
    const plan = planStageCap({ now: now.getTime(), stage: 'land', policy, signals, current: 1, lastChangeAt: null, laneRoom: 4, ghShareLeft: 1 });
    ctx.recorder.event('guardian-decision', { input: { ready: 6, ageMaxMin: 60, available: 4 }, signals, plan, expectedCap: 3 });
    if (plan.cap !== 3) return { ok: false, reason, diff: `expected cap 3 within available capacity 4; observed ${plan.cap}` };
    return { ok: true };
  },
}];
