import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decideCapacity, type CapRow, type RequestRow } from '../../../kit/gate-desk/capacity.js';
import { loadCapacityPolicy } from '../../../kit/gate-desk/live.js';
import { loadIncidentPolicy, raise, readIncidents } from '../../../kit/incident/index.js';
import { readFileSync } from 'node:fs';
import { runSpotNode } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48279',
  title: 'Unreadable land aggregate does not suppress failed-supply OP card',
  async run(ctx) {
    const failures: string[] = [];
    const now = new Date('2026-12-16T03:16:00Z');
    const rows: CapRow[] = [];
    for (const i of [-1, 0]) {
      const at = new Date(+now + i * 60000).toISOString();
      const req: RequestRow = { v: 1, type: 'request', at, id: `req-${i}`, kind: 'scale-up', lane: 'test-run', requiredHostTag: 'capability:userns', slots: 3, by: 'GATE-DESK', why: 'queue', ttlMin: 30, expiresAt: new Date(+now + 600000).toISOString(), reason: { queued: 58, oldestAgeMin: 104, room: 0, running: 0, estMin: 3, targetMin: 10, needSlots: 3 } };
      const answer = decideCapacity({ rows: [req], nowMs: Date.parse(at), policy: loadCapacityPolicy(), candidates: [], failures: [], leases: [], planCapSlots: 27, spend: { estKrw: 0, capKrw: 4200000, usdKrw: 1400 } }, { requestLease: () => { throw Error('No candidates'); }, releaseLease() {}, card: () => 'unexpected' }).responses[0]!;
      rows.push(req, answer);
    }
    for (const [name, top] of [['malformed', { cls: 'infra', n: 3 }], ['ordinary', [{ cls: 'test', n: 3 }]]] as const) {
      const root = mkdtempSync(join(ctx.universeRoot, `corefix-${name}-`));
      const cards: string[] = [];
      const world = spotWorld(root, { now, deskRows: () => rows, askOp: key => cards.push(key) });
      try {
        const facts = join(world.root, 'spot-workers/facts.json');
        mkdirSync(join(world.root, 'spot-workers'), { recursive: true });
        writeFileSync(facts, JSON.stringify({ refusalIds: ['req-0'] }));
        mkdirSync(join(world.root, 'kpi-capacity'), { recursive: true });
        writeFileSync(join(world.root, 'kpi-capacity/facts.json'), JSON.stringify({ land: { top } }));
        let observed = '';
        try {
          const decision = await runSpotNode('decide', world.deps(), ['decide']);
          const out = await runSpotNode('report', world.deps(), ['decide', 'report']);
          const escalations = out.escalations as { verdict: string }[];
          observed = `${decision.outcome}/${out.outcome}/${escalations?.[0]?.verdict ?? 'none'}/${cards.length}`;
        } catch (e) { observed = `error:${String(e)}/${cards.length}`; }
        for (const part of name === 'malformed' ? ['C1', 'E1', 'U1'] : ['E1'])
          if (observed !== 'keep/ok/supply-failed/1') failures.push(`${part}: ${name} expected keep/ok/supply-failed/1 OP card, observed ${observed}`);
      } finally { world.restoreEnv(); }

      const graphRoot = mkdtempSync(join(ctx.universeRoot, `corefix-graph-${name}-`));
      const io = { stateRoot: graphRoot, policy: loadIncidentPolicy().policy! };
      const graph = spotWorld(graphRoot, { now, deskRows: () => rows, quotaAvailable: () => 0,
        askOp: (key, detail) => { raise(io, { key, owner: 'OP', coordinator: 'OP', by: 'GUARDIAN', detail }, now); } });
      try {
        graph.setPressure(false);
        mkdirSync(join(graph.root, 'kpi-capacity'), { recursive: true });
        writeFileSync(join(graph.root, 'kpi-capacity/facts.json'), JSON.stringify({ land: { top } }));
        let actual: string;
        try {
          const path = await graph.walk('guardian-spot-workers');
          const report = JSON.parse(readFileSync(join(graph.root, 'spot-workers/last.json'), 'utf8'));
          await graph.walk('guardian-spot-workers');
          actual = `${path.join('>')}/${report.escalations[0]?.verdict ?? 'none'}/${readIncidents(io).filter(i => i.owner === 'OP').length}`;
        } catch (e) { actual = `error:${String(e)}/${readIncidents(io).filter(i => i.owner === 'OP').length}`; }
        const expected = 'facts>guard>launch>report>done/supply-failed/1';
        if (actual !== expected) failures.push(`U1: ${name} guardian graph expected ${expected}, observed ${actual}`);
      } finally { graph.restoreEnv(); }
    }
    return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
  },
}];
