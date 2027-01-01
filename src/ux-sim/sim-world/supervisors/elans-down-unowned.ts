import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readHandStallPolicy } from '../../../kit/hand-stall/index.js';
import { ceoTick, loadMandate, type CeoFacts } from '../../../kit/op-mandate/index.js';
import { runCeoTick } from '../../../kit/op-mandate/live.js';
import { runLockedTick } from '../../../kit/tick-lock/locked-tick.js';
import { createBody, type RunDoctorDeps } from '../../../loop-agent/bodies/run-doctor.js';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { openTriggerRegistry } from '../../../loops/trigger-registry.js';
import { admitLaunch, classifyReserve, loadRunTimeoutPolicy, startRateGate } from '../../../loops/trigger-launch.js';
import type { SimWorldScenario } from '../types.js';

const NOW = Date.parse('2026-12-14T04:25:00Z');
const MINUTE = 60_000; // not-policy: unit conversion
const healthy: CeoFacts = {
  guardianDiagnosisAgeMin: 0, opThinkAgeMin: 0,
  guardian: { brainExhausted: false, turns: null, acts: null, harmful: null, ledgerSplit: null },
  hq: { loadPerCpu: 0, rebooting: false }, elans: [], kpis: [], patterns: [], budgetOverrun: null,
};

async function scanTicks(root: string, seed: number) {
  const base = loadCard('run-doctor');
  const card = { ...base, policies: { ...base.policies, hand_stall_read_budget_sec: 0.04 } };
  const home = agentHome(root, card.id);
  const memory = fileAgentMemory(root, card.id, card.supervisor);
  const ports: AgentPorts = { memory, post: () => null, beat: () => {}, speak: () => {}, llm: null };
  const addresses = Array.from({ length: 10 + seed }, (_, n) => `host-a:hand-${n}`);
  const visited: string[] = [];
  let slow = true;
  let elapsed = 0;
  const deps: RunDoctorDeps = {
    monotonicNow: () => elapsed,
    redGates: () => [], greens: () => new Map(), failedRuns: () => [], hosts: () => [], inflight: () => false,
    diagnoses: () => [], writeDiagnosis: () => {}, recordRunVisit: () => {}, retries: () => [],
    retry: () => ({ ok: false, line: '' }), recordRetry: () => {},
    readHandScreen: async address => {
      visited.push(address);
      if (slow) elapsed += 20;
      return null;
    },
    handStall: {
      policy: readHandStallPolicy,
      async views(_now, read) {
        await read?.(addresses, 2);
        return [];
      },
      recheck: async () => ({ ok: false, why: '' }), approve: async () => ({ ok: false, line: '' }),
      post: () => null, record: () => {},
    },
  };
  const tick = (at: number) => runLockedTick(home, () => tickAgent(card, createBody({ stateRoot: root, card }, deps), ports, new Date(at)), () => new Date(at));
  await tick(NOW);
  const deferred = memory.readState().marks?.['pending:stall-screens'];
  const beat = (JSON.parse(readFileSync(join(home, 'last-tick.json'), 'utf8')) as { at: string }).at;
  slow = false;
  visited.length = 0;
  await tick(NOW + MINUTE);
  return { elapsed, deferred, beat, resumed: visited[0], rest: memory.readState().marks?.['pending:stall-screens'] };
}

function admission() {
  const judge = 'judge-butler';
  const policy = classifyReserve(loadRunTimeoutPolicy(), [{ graphId: judge, goalDeadlineMin: 30 }]);
  const rate = policy.startRate!;
  const reserved = rate.supervisorMax!;
  const ordinary = rate.max - reserved;
  const gate = startRateGate(rate, { load1: 1, ncpu: 4 }, () => ordinary);
  const saturatedReserve = startRateGate(rate, { load1: 1, ncpu: 4 }, () => rate.max - 1, () => reserved);
  const full = startRateGate(rate, { load1: 1, ncpu: 4 }, () => rate.max, () => reserved);
  const holders = Array.from({ length: policy.hqMax - policy.reserve!.slots }, (_, n) => ({ graphId: `ordinary-${n}`, live: true }));
  const supervisor = policy.reserve!.graphs.includes(judge);
  const capacity = rate.capacityReserve?.includes(judge);
  return { ordinaryBlocked: gate.admit() !== null, judgeStart: gate.admit(supervisor, capacity) === null,
    reserveStart: saturatedReserve.admit(supervisor, capacity) === null, fullBlocked: full.admit(supervisor, capacity) !== null,
    judgeSlot: admitLaunch(policy, judge, holders).ok, hqMax: policy.hqMax, startMax: rate.max };
}

export async function exerciseOrganFlap(root: string, downAfterMin: number) {
  const base = loadMandate();
  const address = 'RUN-DOCTOR';
  const mandate = { ...base, revival: { ...base.revival, roll_call: [address] } };
  const sent: string[][] = [];
  const cause = 'tick timeout 600000ms SIGTERM';
  const beat = (at: number) => {
    for (const file of Object.values(mandate.inputs.elan_reports!.elans!)) {
      const path = join(root, 'loop-agents', file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, '{}');
      utimesSync(path, new Date(at), new Date(at));
    }
  };
  const tick = (at: number) => runCeoTick({ root, mandate, nowMs: at, version: 'sim',
    ports: { fedKpi: () => ({ landedPerHour: 50, aux: { greens: 10 } }), loadPerCpu: () => 0 },
    door: argv => {
      if (argv[0] === 'msg') sent.push([...argv]);
      return { rc: 0, out: 'ok' };
    },
  });
  beat(NOW - 60 * MINUTE);
  await tick(NOW);
  const revived = NOW + 10 * MINUTE;
  beat(revived);
  await tick(revived);
  const again = revived + downAfterMin * MINUTE;
  const db = openTriggerRegistry(root);
  try {
    db.query(`INSERT INTO graph_trigger_fires (graph_id, window, stage, status, attempt, updated_at, error)
      VALUES (?, ?, 'live', 'exception', 1, ?, ?)`).run('run-doctor-agent',
        new Date(again).toISOString(), new Date(again).toISOString(), cause);
  } finally { db.close(); }
  const result = await tick(again);
  await tick(again + MINUTE);
  return { row: result.deviations.find(d => d.key === 'elans-down:RUN-DOCTOR'),
    cards: sent.filter(argv => argv.at(-1)?.startsWith('[OP · 기관 재사망]')) };
}

export async function exerciseStoppedOrgans(root: string) {
  const mandate = loadMandate();
  for (const [address, file] of Object.entries(mandate.inputs.elan_reports!.elans!)) {
    const path = join(root, 'loop-agents', file);
    const stopped = address === 'RUN-DOCTOR' || address === 'JUDGE-BUTLER';
    const at = stopped ? NOW - 60 * MINUTE : NOW;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify({ at: new Date(at).toISOString() }));
    utimesSync(path, new Date(at), new Date(at));
  }
  const db = openTriggerRegistry(root);
  try {
    const insert = db.query(`INSERT INTO graph_trigger_fires (graph_id, window, stage, status, attempt, updated_at, error)
      VALUES (?, ?, 'live', 'exception', 1, ?, ?)`);
    insert.run('run-doctor-agent', '2026-12-14T03:26:00.000Z', '2026-12-14T03:36:00.000Z', 'tick timeout 600000ms SIGTERM');
    insert.run('judge-butler', '2026-12-14T03:50:00.000Z', '2026-12-14T03:50:00.000Z', 'worker exited with code 1');
    const delay = db.query(`INSERT INTO graph_trigger_fires (graph_id, window, stage, status, attempt, updated_at, error)
      VALUES (?, ?, 'live', ?, 0, ?, ?)`);
    delay.run('run-doctor-agent', '2026-12-14T03:56:00.000Z', 'retry-wait', '2026-12-14T03:56:00.000Z', 'deferred: run_concurrency');
    delay.run('judge-butler', '2026-12-14T04:00:00.000Z', 'stale-skipped', '2026-12-14T04:00:00.000Z', 'coalesced: cap-deferred window covered by newer 2026-12-14T04:01:00.000Z');
  } finally { db.close(); }
  const result = await runCeoTick({ root, mandate, nowMs: NOW, version: 'sim', door: null,
    ports: { fedKpi: () => ({ landedPerHour: 50, aux: { greens: 10 } }), loadPerCpu: () => 0 } });
  return result.deviations;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ELANS-DOWN-UNOWNED-SUPERVISORS', title: 'Owned organ deviation, bounded doctor tick, and judge admission',
    async run(ctx) {
      const rows = ceoTick({ mandate: loadMandate(), facts: { ...healthy, elans: [
        { address: 'RUN-DOCTOR', tickAgeMin: 60, freshMin: 15 },
        { address: 'JUDGE-BUTLER', tickAgeMin: 43, freshMin: 30 },
      ] }, prev: [], nowMs: NOW, version: 'sim' }).deviations;
      const doctor = await scanTicks(join(ctx.universeRoot, 'core'), ctx.seed);
      const gate = admission();
      const expectedOwners: Record<string, string> = { 'elans-down:RUN-DOCTOR': 'RUN-DOCTOR', 'elans-down:JUDGE-BUTLER': 'REVIEW-LOOP' };
      const owned = rows.length === 2 && rows.every(row => row.severity === 1 && row.owner === expectedOwners[row.key]);
      const ok = owned && doctor.elapsed === 40 && doctor.beat === '2026-12-14T04:25:00.000Z'
        && !!doctor.deferred && gate.ordinaryBlocked && gate.judgeStart && gate.judgeSlot && gate.reserveStart;
      return ok ? { ok } : { ok, reason: 'organ deviation, doctor heartbeat or judge admission mismatch', diff: JSON.stringify({ rows, doctor, gate }) };
    },
  },
  {
    id: 'ELANS-DOWN-UNOWNED-EDGES', title: 'Unlisted organ, next-tick screen checkpoint, and hard launch caps',
    async run(ctx) {
      const base = loadMandate();
      const address = 'SIM-UNLISTED';
      const [row] = ceoTick({ mandate: { ...base, revival: { ...base.revival, roll_call: [address] } },
        facts: { ...healthy, elans: [{ address, tickAgeMin: 60, freshMin: 30 }] }, prev: [], nowMs: NOW, version: 'sim' }).deviations;
      const doctor = await scanTicks(join(ctx.universeRoot, 'edges'), ctx.seed);
      const gate = admission();
      const shippedPolicy = loadRunTimeoutPolicy();
      const flap = await exerciseOrganFlap(join(ctx.universeRoot, 'flap'), 16);
      const ok = row?.severity === 0 && row.owner === undefined
        && doctor.resumed === 'host-a:hand-2' && doctor.rest === undefined
        && gate.hqMax === shippedPolicy.hqMax && gate.startMax === shippedPolicy.startRate!.max && gate.fullBlocked
        && flap.row?.flap === true && flap.row.owner === 'RUN-DOCTOR'
        && flap.row.revived_at === '2026-12-14T04:35:00.000Z' && flap.row.down_again_at === '2026-12-14T04:51:00.000Z'
        && flap.row.cause === 'tick timeout 600000ms SIGTERM' && flap.cards.length === 1 && flap.cards[0]?.[5] === 'RUN-DOCTOR';
      return ok ? { ok } : { ok, reason: 'unlisted organ, resume order, hard cap or flap mismatch', diff: JSON.stringify({ row, doctor, gate, flap }) };
    },
  },
  {
    id: 'ELANS-DOWN-UNOWNED-EVENT', title: 'One-hour-old RUN-DOCTOR heartbeat through the CEO tick door',
    async run(ctx) {
      const deviations = await exerciseStoppedOrgans(join(ctx.universeRoot, 'event'));
      const doctor = deviations.find(row => row.key === 'elans-down:RUN-DOCTOR');
      const judge = deviations.find(row => row.key === 'elans-down:JUDGE-BUTLER');
      const ok = doctor?.severity === 1 && doctor.owner === 'RUN-DOCTOR' && doctor.cause === 'tick timeout 600000ms SIGTERM'
        && judge?.severity === 1 && judge.owner === 'REVIEW-LOOP' && judge.cause === 'worker exited with code 1';
      return ok ? { ok } : { ok, reason: 'stale heartbeats produced no owned deviations with stop causes', diff: JSON.stringify(deviations) };
    },
  },
];
