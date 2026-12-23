import { strict as assert } from 'node:assert';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readIntake } from '../../../kit/cos-capacity/live.js';
import { raise } from '../../../kit/incident/index.js';
import { liveIncidentIo, postIncidentMail } from '../../../kit/incident/live.js';
import { observeLedgerReceivers } from '../../../kit/landing-audit/live.js';
import { loadLiaisonMap } from '../../../kit/liaison/index.js';
import { loadIncidentPolicy, reconcileIncidents, type Refusal } from '../../../land-graph/refusal-incident.js';
import { MsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function proveLandingOpIncidentIntake(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  mkdirSync(ctx.universeRoot, { recursive: true });
  const policy = loadIncidentPolicy(resolve(import.meta.dir, '../../../../graphs/loop-agents/land-steward/policies.yaml'));
  assert.ok(policy, 'shipped incident policy must parse');
  const map = loadLiaisonMap();
  assert.ok(map?.actors.has('ORG-SENSOR'), 'ORG-SENSOR must be registered in liaison-map.yaml');

  const t0 = Date.parse('2026-12-22T14:10:00.000Z');
  const head = 'a'.repeat(40);
  const refusal: Refusal = {
    pr: 53001,
    head,
    cls: 'tsc',
    title: 'OP-owned landing refusal',
    fix: 'fix tsc',
    owner: { seat: 'OP', basis: 'cell-owner' },
    coordinator: 'OP',
  };

  // 1) Real landing-incident entrance: reconcileIncidents with an OP-owned refusal.
  const posted: { to: string; correlationId: string }[] = [];
  const firstTick = reconcileIncidents({
    stateRoot: ctx.universeRoot,
    policy,
    now: new Date(t0),
    refusals: [refusal],
    openPrs: new Map([[refusal.pr, head]]),
    stillBlocked: new Set([refusal.pr]),
    post: (to, _body, opts) => { posted.push({ to, correlationId: opts.correlationId }); },
  });
  assert.deepEqual(firstTick.opened, ['pr-53001-tsc']);
  assert.equal(posted.length, 1);

  // Re-running the same landing tick inside the dedupe window neither loses nor duplicates the intake row.
  const repeatTick = reconcileIncidents({
    stateRoot: ctx.universeRoot,
    policy,
    now: new Date(t0 + 60_000),
    refusals: [refusal],
    openPrs: new Map([[refusal.pr, head]]),
    stillBlocked: new Set([refusal.pr]),
    post: (to, _body, opts) => { posted.push({ to, correlationId: opts.correlationId }); },
  });
  assert.deepEqual(repeatTick.opened, []);

  const rowsAfterLanding = readIntake(ctx.universeRoot);
  assert.equal(rowsAfterLanding.length, 1);
  assert.equal(rowsAfterLanding[0]?.incident_key, 'pr-53001-tsc');
  assert.equal(rowsAfterLanding[0]?.sender, 'LAND-GRAPH');

  // 2) Live incident io entrance (U1 + E1): raise one OP-owned incident twice inside the dedupe window.
  const store = new MsgStore(join(ctx.universeRoot, 'msg', 'messages.db'));
  try {
    const io = liveIncidentIo(ctx.universeRoot, (key, to, body, meta) => postIncidentMail(store, {
      key, from: 'LAND-GRAPH', to, body, ...(meta ? { meta } : {}),
    }), { intakeSender: 'LAND-GRAPH', now: () => new Date(t0 + 120_000) });
    assert.ok(io, 'liveIncidentIo must initialize');
    const liveKey = 'land-live:53002';
    const r1 = raise(io, { key: liveKey, owner: 'OP', by: 'LAND-GRAPH', detail: 'synthetic live OP incident', refs: [liveKey] }, new Date(t0 + 120_000));
    const r2 = raise(io, { key: liveKey, owner: 'OP', by: 'LAND-GRAPH', detail: 'synthetic live OP incident repeat', refs: [liveKey] }, new Date(t0 + 180_000));
    assert.equal(r1.outcome, 'opened');
    assert.equal(r2.outcome, 'merged');
  } finally {
    store.close();
  }

  const allRows = readIntake(ctx.universeRoot);
  const liveRows = allRows.filter(r => r.incident_key === 'land-live:53002');
  assert.equal(liveRows.length, 1);

  // 3) Organ-audit COS liveness entrance: reads steward-mail tick time rather than cos/intake.jsonl last line.
  mkdirSync(join(ctx.universeRoot, 'loop-agents', 'steward-mail'), { recursive: true });
  writeFileSync(join(ctx.universeRoot, 'loop-agents', 'steward-mail', 'last-tick.json'), JSON.stringify({
    at: new Date(t0 + 600_000).toISOString(),
  }));
  const staleNow = t0 + 120 * 60_000;
  const observedDown = observeLedgerReceivers(ctx.universeRoot, staleNow, 60, 1 << 20).COS;
  assert.equal(observedDown?.state, 'down');

  // Old steward-mail tick + new cos/inspection.json: valid tick wins over fallback inspection, so COS stays down.
  mkdirSync(join(ctx.universeRoot, 'cos'), { recursive: true });
  const inspectionPath = join(ctx.universeRoot, 'cos', 'inspection.json');
  writeFileSync(inspectionPath, '{"missing":0}');
  const freshInspectionAt = new Date(staleNow - 2 * 60_000);
  utimesSync(inspectionPath, freshInspectionAt, freshInspectionAt);
  const observedOldTickNewInspection = observeLedgerReceivers(ctx.universeRoot, staleNow, 60, 1 << 20).COS;
  assert.equal(observedOldTickNewInspection?.state, 'down');
  assert.equal(observedOldTickNewInspection?.ageMin, 110);

  const freshNow = t0 + 15 * 60_000;
  const observedUp = observeLedgerReceivers(ctx.universeRoot, freshNow, 60, 1 << 20).COS;
  assert.equal(observedUp?.state, 'up');

  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-COS-INTAKE-LAND-INCIDENTS-PROOF',
    title: 'Landing OP incident writes COS intake row and audit reads steward-mail tick time',
    run: proveLandingOpIncidentIntake,
  },
];
