import { deepStrictEqual, equal, match, ok } from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { decide } from '../../../kit/bottleneck-doctor/index.js';
import { loadDoctor, observe } from '../../../kit/bottleneck-doctor/live.js';
import { decideCapacity, type CapRow, type RequestRow } from '../../../kit/gate-desk/capacity.js';
import { activeRefusals, capacityLedgerPath, loadCapacityPolicy, readCapRows } from '../../../kit/gate-desk/live.js';
import { wakeSpotWorkers } from '../../../kit/gate-desk/spot-wake.js';
import { loadIncidentPolicy, raise, readIncidents } from '../../../kit/incident/index.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers } from '../../../loops/trigger-registry.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { runSpotNode } from '../../../res-graphs/spot-workers.js';
import { proofAsks } from '../../../land-graph/train/proof-only.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const now = new Date('2026-12-16T03:16:00Z');
const graph = 'guardian-spot-workers';
const tag = 'capability:userns';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CAPACITY-REFUSAL-ESCALATE-PROOF',
  title: 'Consecutive capacity refusals trigger guarded supply and pin the doctor diagnosis',
  async run(ctx) {
    const proofFacts = { body: '', names: ['CAPACITY-REFUSAL-ESCALATE'],
      cells: [{ id: 'CAPACITY-REFUSAL-ESCALATE', kind: 'code', owner: 'GUARDIAN' }], exemptKinds: [], exemptIds: /^$/ };
    equal(proofAsks(proofFacts)?.reason, 'proof only: CAPACITY-REFUSAL-ESCALATE asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.');
    equal(proofAsks({ ...proofFacts, body: 'Changes: tests only — preserve existing immediate wake and streak-gated escalation behavior; this PR changes no product behavior.' }), null);
    // The declaration must be a complete PR body line with a non-empty explanation.
    equal(proofAsks({ ...proofFacts, body: 'Summary\nChanges: tests only — preserve existing immediate wake and streak-gated escalation behavior; this PR changes no product behavior.\n' }), null);
    equal(proofAsks({ ...proofFacts, body: 'Changes: tests only — ' })?.cell, 'CAPACITY-REFUSAL-ESCALATE');
    equal(proofAsks({ ...proofFacts, body: 'Summary: Changes: tests only — no product change' })?.cell, 'CAPACITY-REFUSAL-ESCALATE');
    const policy = loadCapacityPolicy();
    const config = loadDoctor();
    function pair(i: number, requiredHostTag = tag, grant = false): CapRow[] {
      const at = new Date(+now + i * 60000).toISOString();
      const req: RequestRow = { v: 1, type: 'request', at, id: 'req-' + i, kind: 'scale-up', lane: 'test-run',
        requiredHostTag, slots: 3, by: 'GATE-DESK', why: 'queue', ttlMin: 30, expiresAt: new Date(+now + 600000).toISOString(),
        reason: { queued: 58, oldestAgeMin: 104, room: 0, running: 0, estMin: 3, targetMin: 10, needSlots: 3 } };
      const answer = decideCapacity({ rows: [req], nowMs: Date.parse(at), policy, candidates: [], failures: [], leases: [],
        planCapSlots: 27, spend: { estKrw: 0, capKrw: 4200000, usdKrw: 1400 } },
      { requestLease: () => { throw Error('No candidates'); }, releaseLease() {}, card: () => 'unexpected' }).responses[0]!;
      equal(answer.refusalClass, 'catalog-empty');
      return [req, grant ? { ...answer, decision: 'approved', grantedSlots: 3 } : answer];
    }
    // Tests only: guard the existing immediate wake and streak-gated escalation together; no product behavior changes.
    async function noEscalationBeforeStreak(label: string, rows: CapRow[]) {
      const root = mkdtempSync(join(ctx.universeRoot, `${label}-`));
      const ledger = capacityLedgerPath(root);
      mkdirSync(dirname(ledger), { recursive: true });
      writeFileSync(ledger, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
      const notices: string[] = [];
      const io = { stateRoot: root, policy: loadIncidentPolicy().policy! };
      const world = spotWorld(root, { now, deskRows: () => readCapRows(ledger), quotaAvailable: () => 0,
        askOp(key, detail) {
          const result = raise(io, { key, owner: 'OP', by: 'GUARDIAN', detail }, now);
          ok(result.outcome !== 'refused', result.error);
          notices.push(...result.notices.filter(n => n.to === 'GUARDIAN').map(n => n.key));
        } });
      const db = openTriggerRegistry(root);
      try {
        world.setPressure(false);
        registerTrigger(db, readTriggerDecl(join(repo, 'graphs/triggers/guardian-spot-workers.yaml'), repo), { now, packageRoot: repo });
        await tickTriggers(db, { vars: { stateRoot: root, seatState: join(root, 'seat') }, now: () => new Date(+now - 60000),
          scheduleAction: async () => {}, postCard: async () => 'sim', runGraph: async (_, __, runId) => ({ status: 'done', runId }) });
        const last = rows.at(-1)!;
        ok(last.type === 'response' && last.noCandidateNeed === 3, `${label}: fixture must be a real no-candidate refusal`);
        ok(wakeSpotWorkers(root, [last], now), `${label}: immediate noCandidateNeed wake is retained`);
        const paths: string[][] = [];
        await tickTriggers(db, { vars: { stateRoot: root, seatState: join(root, 'seat') }, now: () => now,
          scheduleAction: async () => {}, postCard: async () => 'sim',
          runGraph: async (_, __, runId) => { paths.push(await world.walk(graph)); return { status: 'done', runId }; } });
        deepStrictEqual(paths.map(p => p.slice(0, 3)), [['facts', 'guard', 'launch']], `${label}: noCandidateNeed wake remains eligible for ordinary supply`);
        await runSpotNode('report', world.deps(), ['report']);
        deepStrictEqual(JSON.parse(readFileSync(join(world.root, 'spot-workers/last.json'), 'utf8')).escalations, [], `${label}: no escalation before same-purpose refusal streak`);
        deepStrictEqual(notices, [], `${label}: no premature OP escalation`);
        deepStrictEqual(readIncidents(io), [], `${label}: no premature incident`);
        ctx.recorder.event('guardian.single-refusal-no-escalation', { label, paths, notices });
      } finally { db.close(); world.restoreEnv(); }
    }
    await noEscalationBeforeStreak('single-refusal', pair(0));
    await noEscalationBeforeStreak('grant-resets-streak', [...pair(-2), ...pair(-1, tag, true), ...pair(0)]);
    await noEscalationBeforeStreak('different-purpose', [...pair(-1), ...pair(0, 'capability:other')]);
    for (const rows of [[...pair(-2), ...pair(-1, tag, true), ...pair(0)], [...pair(-1), ...pair(0, 'capability:other')], [...pair(0), ...pair(0)]])
      deepStrictEqual(activeRefusals(rows, +now), []);

    for (const fail of [true, false]) {
      const root = mkdtempSync(join(ctx.universeRoot, 'supply-'));
      const ledger = capacityLedgerPath(root);
      const write = (path: string, rows: unknown[]) => {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
      };
      const rows = [...pair(-1), ...pair(0)];
      write(ledger, rows);
      const deskRows = () => readCapRows(ledger);
      const notices: string[] = [];
      const io = { stateRoot: root, policy: loadIncidentPolicy().policy! };
      const world = spotWorld(root, { now, deskRows, quotaAvailable: () => fail ? 0 : 100,
        askOp(key, detail) {
          const result = raise(io, { key, owner: 'OP', by: 'GUARDIAN', detail }, now);
          ok(result.outcome !== 'refused', result.error);
          notices.push(...result.notices.filter(n => n.to === 'GUARDIAN').map(n => n.key));
        } });
      const db = openTriggerRegistry(root);
      try {
        world.setPressure(false);
        registerTrigger(db, readTriggerDecl(join(repo, 'graphs/triggers/guardian-spot-workers.yaml'), repo), { now, packageRoot: repo });
        await tickTriggers(db, { vars: { stateRoot: root, seatState: join(root, "seat") }, now: () => new Date(+now - 60000),
          scheduleAction: async () => {}, postCard: async () => "sim", runGraph: async (_, __, runId) => ({ status: "done", runId }) });
        const last = rows.at(-1)!;
        ok(last.type === 'response');
        // Exercise the streak wake independently of the immediate empty-pool hint.
        ok(wakeSpotWorkers(root, [{ ...last, noCandidateNeed: undefined }], now));
        const paths: string[][] = [];
        await tickTriggers(db, { vars: { stateRoot: root, seatState: join(root, 'seat') }, now: () => now,
          scheduleAction: async () => {}, postCard: async () => 'sim',
          runGraph: async (decl, _, runId) => { equal(decl.graphId, graph); paths.push(await world.walk(graph)); return { status: 'done', runId }; } });
        deepStrictEqual(paths.map(p => p.slice(0, 3)), [['facts', 'guard', 'launch']]);
        const report = () => JSON.parse(readFileSync(join(world.root, 'spot-workers/last.json'), 'utf8')).escalations;
        if (!fail) {
          deepStrictEqual(report(), []); // The launch report precedes onboarding; it must not call pending supply a failure.
          deepStrictEqual(readIncidents(io), []);
          await runSpotNode('report', world.deps(), ['report']);
        }
        equal(report()[0].verdict, fail ? 'supply-failed' : 'supplied');
        if (fail) {
          ok(world.events().some(e => e.kind === 'offer-skip' && String(e.why).includes('quota')));
          write(ledger, Array.from({ length: 6 }, (_, i) => pair(i - 5)).flat());
          world.tick(1);
          await world.walk(graph);
          deepStrictEqual(notices, []); // GUARDIAN owns its own detection: the ledger is the notification, not self-mail.
          equal(readIncidents(io)[0]?.key, 'capacity-refusal-supply-failed:capability:userns:2026-12-16');
        } else {
          ok(Object.values(world.registry).some(r => Array.isArray(r.tags) && r.tags.includes(tag)));
        }
        const cards = readIncidents(io).map(c => c.owner);
        deepStrictEqual(cards, fail ? ['GUARDIAN'] : []);
        if (fail) equal(readIncidents(io)[0]?.meta.coordinator, 'OP');
        ctx.recorder.event('guardian.supply', { paths, report: report(), cards, notices });
        for (const infra of [3, 1]) {
          write(join(root, 'land-graph/ledger.jsonl'), Array.from({ length: 4 }, (_, i) =>
            ({ event: 'refused', at: now.toISOString(), cls: i < infra ? 'infra' : 'test' })));
          const f = await observe(root, +now + infra * 60000, config, { idle: async () => null, env: { NODE_ENV: 'test' }, followUps: false,
            greenOutsideQueue: async () => 0, jobKindZeroSuccess: async () => [] });
          f.metrics.lands_per_hour = infra === 3 ? 0 : config.targets.landsPerHour;
          const pick = decide(f, config.policy, config.risk, config.targets, config.owners).candidates[0]!;
          equal(pick.cause_key, 'consecutive-capacity-refusals');
          equal(pick.owner, 'GUARDIAN');
          equal(f.metrics.consecutive_capacity_refusals, fail ? 6 : 2);
          equal(f.metrics.infra_red_ratio, infra / 4);
          match(pick.action, infra === 3 ? /Repair/ : /catalog/);
          ctx.recorder.event('doctor.pinned', { pick, ratio: f.metrics.infra_red_ratio });
        }
      } finally { db.close(); world.restoreEnv(); }
    }
    return { ok: true };
  },
}];
