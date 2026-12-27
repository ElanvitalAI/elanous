import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { decide } from '../../../kit/bottleneck-doctor/index.js';
import { loadDoctor, observe } from '../../../kit/bottleneck-doctor/live.js';
import { decideCapacity, type CapRow, type RequestRow } from '../../../kit/gate-desk/capacity.js';
import { activeRefusals, capacityLedgerPath, loadCapacityPolicy } from '../../../kit/gate-desk/live.js';
import { loadIncidentPolicy, raise, readIncidents } from '../../../kit/incident/index.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { nodeReport } from '../../../res-graphs/spot-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49397', title: 'Capacity refusal handoff and unmeasured land observation',
  async run(ctx) {
    const now = new Date('2026-12-16T03:16:00Z');
    const root = join(ctx.universeRoot, 'capacity');
    const rows: CapRow[] = [];
    const pair = (i: number, tag = 'capability:userns', grant = false) => {
      const at = new Date(+now + i * 60000).toISOString();
      const req: RequestRow = { v: 1, type: 'request', at, id: `req-${i}`, kind: 'scale-up', lane: 'test-run',
        requiredHostTag: tag, slots: 3, by: 'GATE-DESK', why: 'queue', ttlMin: 30,
        expiresAt: new Date(+now + 600000).toISOString(), reason: { queued: 58, oldestAgeMin: 104, room: 0, running: 0, estMin: 3, targetMin: 10, needSlots: 3 } };
      const response = decideCapacity({ rows: [req], nowMs: Date.parse(at), policy: loadCapacityPolicy(), candidates: [], failures: [], leases: [],
        planCapSlots: 27, spend: { estKrw: 0, capKrw: 4200000, usdKrw: 1400 } },
        { requestLease: () => { throw Error('No candidates'); }, releaseLease() {}, card: () => 'unexpected' }).responses[0]!;
      rows.push(req, grant ? { ...response, decision: 'approved', grantedSlots: 3 } : response);
    };
    pair(-5); pair(-4); pair(-3); pair(-2); pair(-1);
    let injected = false;
    const notices: string[] = [];
    const io = { stateRoot: root, policy: loadIncidentPolicy().policy! };
    const world = spotWorld(root, { now, deskRows: () => rows, quotaAvailable: () => {
      if (!injected) { injected = true; pair(0); }
      return 0;
    }, askOp: (key, detail) => { notices.push(...raise(io, { key, detail, owner: 'OP', coordinator: 'OP', by: 'GUARDIAN' }, now).notices.filter(n => n.to === 'OP').map(n => n.key)); } });
    const failures: string[] = [];
    const check = (part: string, expected: unknown, actual: unknown) => {
      if (JSON.stringify(expected) !== JSON.stringify(actual)) failures.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
    };
    try {
      world.setPressure(false);
      const path = await world.walk('guardian-spot-workers');
      const report = JSON.parse(readFileSync(join(world.root, 'spot-workers/last.json'), 'utf8')).escalations;
      check('C1-handoff', ['capability:userns', 'supply-failed'], report.map((r: { purpose: string; verdict: string }) => [r.purpose, r.verdict])[0] ?? null);
      check('U1-graph', true, injected && path.includes('facts') && path.includes('launch') && path.includes('report'));
      const fleetPath = join(world.root, 'spot-workers/fleet.json');
      const fleet = JSON.parse(readFileSync(fleetPath, 'utf8'));
      writeFileSync(fleetPath, JSON.stringify({ ...fleet, workers: [...fleet.workers, { host: 'pending', state: 'onboarding', deskRequestIds: ['req--1'] }] }));
      nodeReport(world.deps(), path);
      check('E1-pending-original-request', [], JSON.parse(readFileSync(join(world.root, 'spot-workers/last.json'), 'utf8')).escalations);
      writeFileSync(fleetPath, JSON.stringify(fleet));
      await world.walk('guardian-spot-workers');
      check('E1-one-OP-card', [1, 1], [notices.length, readIncidents(io).filter(c => c.owner === 'OP').length]);
      const ledger = capacityLedgerPath(root);
      mkdirSync(dirname(ledger), { recursive: true });
      writeFileSync(ledger, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
      const config = loadDoctor();
      const facts = await observe(root, +now, config, { idle: async () => null, env: { NODE_ENV: 'test' }, followUps: false,
        greenOutsideQueue: async () => 0, jobKindZeroSuccess: async () => [] });
      const pick = decide(facts, config.policy, config.risk, config.targets, config.owners).candidates[0];
      check('E1-unmeasured-ratio', null, facts.metrics.infra_red_ratio);
      check('C1-observation-recovery', 'Restore land refusal observation before choosing infrastructure or capacity action.', pick?.action ?? null);
      check('U1-doctor', ['consecutive-capacity-refusals', 6], [pick?.cause_key ?? null, facts.metrics.consecutive_capacity_refusals]);
      for (const infra of [1, 3]) {
        const land = join(root, 'land-graph/ledger.jsonl');
        mkdirSync(dirname(land), { recursive: true });
        writeFileSync(land, Array.from({ length: 4 }, (_, i) => JSON.stringify({ event: 'refused', at: now.toISOString(), cls: i < infra ? 'infra' : 'test' })).join('\n') + '\n');
        const measured = await observe(root, +now, config, { idle: async () => null, env: { NODE_ENV: 'test' }, followUps: false, greenOutsideQueue: async () => 0, jobKindZeroSuccess: async () => [] });
        const action = decide(measured, config.policy, config.risk, config.targets, config.owners).candidates[0]?.action ?? '';
        check(`E1-ratio-${infra}`, [infra / 4, true], [measured.metrics.infra_red_ratio, (infra === 3 ? /Repair/ : /catalog/).test(action)]);
      }
      rows.length = 0; pair(-2); pair(-1);
      let advanced = false;
      const supplied = spotWorld(join(ctx.universeRoot, 'supplied'), { now, deskRows: () => rows, quotaAvailable: () => {
        if (!advanced) { advanced = true; pair(0); }
        return 0;
      } });
      try {
        supplied.setPressure(false);
        const supplyPath = await supplied.walk('guardian-spot-workers');
        const supplyReport = JSON.parse(readFileSync(join(supplied.root, 'spot-workers/last.json'), 'utf8')).escalations;
        check('C1-two-refusals-supply', [true, true, 'supply-failed'], [supplyPath.includes('launch'), advanced, supplyReport[0]?.verdict ?? null]);
      } finally { supplied.restoreEnv(); }
      rows.length = 0; pair(-2); pair(-1, 'capability:userns', true); pair(0);
      check('E1-grant-breaks-streak', [], activeRefusals(rows, +now));
      rows.length = 0; pair(-1); pair(0, 'capability:other');
      check('E1-different-purpose', [], activeRefusals(rows, +now));
      return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true };
    } finally { world.restoreEnv(); }
  },
}];
