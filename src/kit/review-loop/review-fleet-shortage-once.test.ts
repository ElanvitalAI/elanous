import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { failures, promoteRepeatFailures } from '../failure-inbox/index.js';
import { liveFleetRoom, reviewFleet } from './fleet.js';
import { liveReadinessGate } from '../host-readiness/index.js';
import { liveWriteRows } from '../host-readiness/live.js';
import { resetResourceFactsCache } from '../resource-facts/index.js';
import { writeHost } from '../../resource-ledger/host-registry.js';
import { recordWorldEvents, resourceLedgerPath } from '../../resource-ledger/resource-ledger.js';
import { loadCard } from '../../loop-agent/card.js';
import { fileAgentMemory } from '../../loop-agent/memory.js';
import type { AgentPorts } from '../../loop-agent/runtime-types.js';
import { createReviewLoopBody } from '../../loop-agent/v3/review-loop-kind.js';
import { supervisorTick } from '../../loop-agent/v3/supervisor.js';

const LINE = 'REVIEW fleet unavailable for review';
// Independent of the incident text: one waiting review, 110.03803333333333 minutes old (failure 98F7731B2FC7D707F353).
const WAIT_MIN = 110.03803333333333;
const PR = 343;

test('an open review shortage stays one incident across hot ticks and does not mint a structural cell', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'review-shortage-once-'));
  try {
    const card = loadCard('review-loop');
    const t0 = Date.parse('2026-12-23T02:00:00Z');
    const since = new Date(t0 - WAIT_MIN * 60_000).toISOString();
    const head = 'a'.repeat(40);
    const row = { pr: PR, head, at: since, event: 'decision', cls: 'review-required' };
    const ports: AgentPorts = {
      memory: fileAgentMemory(stateRoot, card.id, card.supervisor),
      post: () => null, beat() {}, speak() {}, llm: null,
    };
    const report = (await supervisorTick(card, createReviewLoopBody({ stateRoot, card }, {
      fleetRoom: () => ({ review: [], judge: [] }),
      landRows: () => [row],
      freeSlots: () => 2,
      decide: pr => ({ pr, primary: 'terra', reviewer: 'terra', order: ['terra'], fallback: [], blocked: {},
        claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: 'terra' }),
      result: () => null, alive: () => true, logTail: () => '',
      start: () => ({ ok: true, token: 'local', pid: 1 }),
      release() {}, heartbeat() {}, stop: () => true, writeTriage: () => true, post: () => null,
    }), ports, new Date(t0))).report;
    expect(report.acted.includes('fleet-scale:queues')).toBe(true);
    const open = () => failures(stateRoot).filter(f => f.line === LINE && f.closed === undefined);
    const first = open();
    expect(first).toHaveLength(1);
    expect(first[0]!.count).toBe(1);
    expect(first[0]!.id.startsWith('98F7731B2FC7D707F353-')).toBe(true);
    expect(first[0]!.evidence).toContain('Review 1 p50 ' + WAIT_MIN + 'm');
    expect(first[0]!.evidence).toContain('Review room capacity: 0');
    expect(first[0]!.evidence).not.toContain('independent mix candidates');
    expect(first[0]!.evidence).toContain('requested bodies 1, free slots 1');
    expect(first[0]!.evidence).toContain('Blocked picks 0');

    // The loop's own later ticks skip an unchanged wait. The fleet check still runs whenever
    // that wait is hot again, and each of those checks used to raise the same open incident.
    const waits = [{ since }];
    const room = () => ({ review: [] as string[], judge: [] as string[] });
    for (let i = 1; i <= 3; i++) {
      const plan = reviewFleet(stateRoot, t0 + i * 60_000, waits, 0, room, 2);
      expect(plan?.needsAct).toBe(true);
      await plan!.act();
      const rows = open();
      expect(rows).toHaveLength(1);
      expect(rows[0]!.id).toBe(first[0]!.id);
      expect(rows[0]!.count).toBe(1);
    }
    expect(open()[0]!.observationRevision).toBe(3);
    const promoted: string[] = [];
    promoteRepeatFailures(stateRoot, t0 + 10 * 60_000, (_row, cell) => { promoted.push(cell.id); return cell.id; });
    expect(promoted).toEqual([]);
    expect(open()[0]!.structCell).toBeUndefined();
    expect(open()[0]!.count).toBe(1);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});

test('a failed room lookup is unavailable, not zero or a leaked error', async () => {
  const root = mkdtempSync(join(tmpdir(), 'review-room-error-'));
  try {
    const now = Date.parse('2026-12-23T02:00:00Z');
    const room = () => { throw new Error('secret-token'); };
    const plan = reviewFleet(root, now, [{ since: new Date(now - WAIT_MIN * 60_000).toISOString() }], 2, room, 2);
    await plan!.act();
    const rows = failures(root).filter(f => f.line === LINE && f.closed === undefined);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.evidence).toContain('Review room capacity: unavailable');
    expect(rows[0]!.evidence).toContain('Blocked picks 2');
    expect(rows[0]!.evidence).not.toContain('secret-token');
    expect(rows[0]!.evidence).not.toContain('independent mix candidates');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('CPU-busy review host with adequate memory/disk retains review capacity without altering judge capacity; exhausted seats and inadequate resources produce zero', () => {
  const root = mkdtempSync(join(tmpdir(), 'review-busy-cpu-'));
  const prior = {
    ELANOUS_STATE_DIR: process.env.ELANOUS_STATE_DIR,
    ELANOUS_SEAT_STATE: process.env.ELANOUS_SEAT_STATE,
    RESOURCE_FACTS_LEDGER: process.env.RESOURCE_FACTS_LEDGER,
    RESOURCE_FACTS_POLICY: process.env.RESOURCE_FACTS_POLICY,
    ELANOUS_REVIEW_SLOT_ROOT: process.env.ELANOUS_REVIEW_SLOT_ROOT,
  };
  try {
    const ledger = resourceLedgerPath(root);
    const seat = join(root, 'seats');
    const policyPath = join(root, 'policy.json');
    const slotRoot = join(root, 'slots');
    Object.assign(process.env, {
      ELANOUS_STATE_DIR: root,
      ELANOUS_SEAT_STATE: seat,
      RESOURCE_FACTS_LEDGER: ledger,
      RESOURCE_FACTS_POLICY: policyPath,
      ELANOUS_REVIEW_SLOT_ROOT: slotRoot,
    });
    const now = Date.now();
    const at = new Date(now).toISOString();
    const hosts = [
      { host: 'busy-cpu', load1: 40, mem: 256, diskGb: 88, tags: ['role:review', 'role:gate', 'billing:owned', 'capability:userns'], health: 'ready' as const },
      { host: 'idle-judge', load1: 1, mem: 256, diskGb: 88, tags: ['role:gate', 'billing:owned', 'capability:userns'], health: 'ready' as const },
      { host: 'closed-seat', load1: 1, mem: 256, diskGb: 88, tags: ['role:review', 'billing:owned'], health: 'ready' as const },
      { host: 'exhausted-seat', load1: 1, mem: 256, diskGb: 88, tags: ['role:review', 'billing:owned'], health: 'ready' as const },
      { host: 'low-mem', load1: 1, mem: 2, diskGb: 88, tags: ['role:review', 'billing:owned'], health: 'ready' as const },
      { host: 'low-disk', load1: 1, mem: 256, diskGb: 1, tags: ['role:review', 'billing:owned'], health: 'ready' as const },
      { host: 'ineligible', load1: 1, mem: 256, diskGb: 88, tags: ['role:review', 'billing:owned'], health: 'standby' as const },
    ];
    writeFileSync(policyPath, JSON.stringify({ hosts: Object.fromEntries(hosts.map(h => [h.host, { paid: false }])) }));
    for (const h of hosts) {
      writeHost({ op: 'add', host: h.host, by: 'GUARDIAN', health: h.health, reason: 'test', addTags: h.tags }, { ledgerPath: ledger, now: new Date(now - 1) });
    }
    recordWorldEvents(hosts.map(h => ({
      event: 'world-actor' as const, at, by: 'GUARDIAN',
      actor: { id: 'host:' + h.host, kind: 'host' as const, mode: 'owner' as const, host: h.host, meta: { ncpu: 16, load1: h.load1, loadAt: at, memAvailGb: h.mem, diskFreeMb: h.diskGb * 1024 } },
    })), ledger);
    const contract = liveReadinessGate().contract;
    if (!contract) throw new Error('Readiness contract is unavailable');
    liveWriteRows(hosts.map(h => ({
      host: h.host,
      row: { at, verdict: 'ready' as const, failed: [], passed: [...contract.checks.keys()], repoLagH: 0, kind: 'relay' as const },
    })), ledger, new Date(now));
    mkdirSync(join(seat, 'RES-INFRA'), { recursive: true });
    writeFileSync(join(seat, 'RES-INFRA', 'POOL-CAPS.json'), JSON.stringify({
      review_cap: { 'busy-cpu': 4, 'closed-seat': 0, 'exhausted-seat': 0, 'low-mem': 4, 'low-disk': 4, ineligible: 4 },
    }));
    mkdirSync(join(root, 'loop-agents/guardian'), { recursive: true });
    writeFileSync(join(root, 'loop-agents/guardian/stage-slots.json'), JSON.stringify({ at, stages: { review: { cap: 9 }, judge: { cap: 9 } } })); // source: 내부 문서 `SIMKIT`
    resetResourceFactsCache();

    const room = liveFleetRoom(root, now);
    expect(room.review).toEqual(['busy-cpu', 'busy-cpu', 'busy-cpu', 'busy-cpu']);
    expect(room.judge.length).toBeGreaterThan(0); // source: 내부 문서 `SIMKIT`
    expect(room.judge.every(h => h === 'idle-judge')).toBe(true);

    // Exhausted placement seats (inflight >= cap) and inadequate/ineligible hosts produce zero review capacity.
    const exhausted = liveFleetRoom(root, now, () => [
      { host: 'busy-cpu', cap: 4, inflight: 0 }, // source: 내부 문서 `SIMKIT`
      { host: 'exhausted-seat', cap: 1, inflight: 1 }, // source: 내부 문서 `SIMKIT`
      { host: 'low-mem', cap: 4, inflight: 0 }, // source: 내부 문서 `SIMKIT`
      { host: 'low-disk', cap: 4, inflight: 0 }, // source: 내부 문서 `SIMKIT`
      { host: 'ineligible', cap: 4, inflight: 0 }, // source: 내부 문서 `SIMKIT`
    ]);

    // Stage-cap bounds available review capacity.
    writeFileSync(join(root, 'loop-agents/guardian/stage-slots.json'), JSON.stringify({ at, stages: { review: { cap: 2 }, judge: { cap: 9 } } })); // source: 내부 문서 `SIMKIT`
    const capped = liveFleetRoom(root, now);
    expect({ exhausted: exhausted.review, capped: capped.review }).toEqual({ exhausted: ['busy-cpu', 'busy-cpu', 'busy-cpu', 'busy-cpu'], capped: ['busy-cpu', 'busy-cpu'] });
  } finally {
    for (const [k, v] of Object.entries(prior)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    resetResourceFactsCache();
    rmSync(root, { recursive: true, force: true });
  }
});
