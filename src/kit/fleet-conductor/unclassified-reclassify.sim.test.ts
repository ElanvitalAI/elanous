// FLEET-UNCLASSIFIED-RECLASSIFY ⊕ FLEET-SPOT-IDLE-LOST-BATCH (12-06 대표 «스팟에 개발 미션을 왜 안 주나») — focused tests against the shipped
// policy with the live 12-06 summaries as literals: 138 of 160 carded goals were «unclassified» machine failures, three spot batches
// stayed `placed` on hosts the guardian had already reclaimed, a harvest that shipped four branches died at its 600 s bound before its
// one ledger save (the lock then held 30 min), and every «no slots» refusal burned an attempt of all six goals.
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readBatchOutcome, readBatchScript } from './batch-read.js';
import { loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, nodeRoute, readLedger, takeLock, type ConductorPorts } from './graph-nodes.js';
import { conductorTestDir } from './conductor-test-dir.js';
import { classifyEnvelope } from './index.js';

const policy = loadFleetConductorPolicy();
const NOW = new Date('2026-12-06T09:40:00.000Z');

const row = (id: string, over: Record<string, unknown>) => ({
  id, version: '0.4.7', kind: 'implement', world: 'ops', priority: 'P0', title: 't', done: 'd', route: 'goal', why: 'unclassified',
// 출처: 내부 문서 `WORKER-CONTRACT` · a fresh carded row — no attempt spent yet (ledger GoalRow)
  status: 'carded', attempts: 0, at: '2026-12-04T05:00:00.000Z', triedHosts: [], cls: 'unclassified', ...over,
});
const events = (dir: string) => readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(x => JSON.parse(x) as Record<string, unknown>);

describe('FLEET-UNCLASSIFIED-RECLASSIFY', () => {
  test('capsule stage evidence names an otherwise unclassified failure, without inventing a diagnosis', () => {
    const dir = conductorTestDir('fc-capsule-stage-');
    try {
      const goals = {
        fresh: row('fresh', { status: 'autopsy', batch: 'capsule', summary: 'error TS2345' }),
        old: row('old', { batch: 'capsule', summary: 'error TS2345' }),
        unknown: row('unknown', { status: 'autopsy', batch: 'capsule', summary: 'unknown', reason: 'bogus/reason' }),
        mission: row('mission', { status: 'autopsy', batch: 'mission', summary: 'error TS2345' }),
        timeout: row('timeout', { status: 'autopsy', batch: 'capsule', summary: 'stopped: goal timeout: over 40 min' }),
      };
      const batches = {
        capsule: { id: 'capsule', host: 'synthetic', goals: ['fresh', 'old', 'unknown', 'timeout'], at: NOW.toISOString(), state: 'harvested', account: null, executionPath: 'capsule' },
        mission: { id: 'mission', host: 'synthetic', goals: ['mission'], at: NOW.toISOString(), state: 'harvested', account: null, executionPath: 'mission' },
      };
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches, pregates: {} }));
      const d = { dir, now: NOW, runId: 'stage', policy, ports: {} as ConductorPorts };
      nodeAutopsy(d); nodeRoute(d); nodeRoute(d);
      const l = readLedger(d);
      expect(l.goals.fresh).toMatchObject({ cls: 'verify/tsc-red', status: 'card', stage: 'S6', owner: 'TC' });
      expect(l.goals.old).toMatchObject({ cls: 'verify/tsc-red', status: 'carded', summary: 'error TS2345' });
      expect(l.goals.unknown).toMatchObject({ cls: 'unclassified', status: 'autopsy', wait: { code: 'cause-unnamed' } });
      expect(l.goals.mission).toMatchObject({ cls: 'unclassified', status: 'autopsy', wait: { code: 'cause-unnamed' } });
      expect(l.goals.timeout).toMatchObject({ cls: 'goal-timeout', status: 'verified' });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test('GOAL-LAND-REPAIR-45887-PROOF: autopsy retries a brain supply failure and route recovers an existing card', () => {
    const dir = conductorTestDir('fc-brain-supply-');
    try {
      const goals = {
        fresh: row('fresh', { status: 'autopsy', summary: 'brain supply: no brain supplied for code (fleet-batch · capsule)' }),
        saved: row('saved', { summary: 'agy:gemini-4-hydrogen-medium — tool calls 0 — the brain answe' }),
      };
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
      const d = { dir, now: NOW, runId: 'brain-supply', policy, ports: {} as ConductorPorts };
      expect(nodeAutopsy(d).decided).toEqual({ fresh: 'brain-supply-none→verified' });
      expect(nodeRoute(d).recarded).toEqual(['saved']);
      const ledger = readLedger(d);
      expect(ledger.goals.fresh).toMatchObject({ status: 'verified', cls: 'brain-supply-none' });
      expect(ledger.goals.saved).toMatchObject({ status: 'routed', cls: 'brain-supply-none' });
      expect(ledger.goals.fresh?.attempts).toBe(1);
      expect(ledger.goals.saved?.attempts).toBe(1);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test('the live 12-06 summaries each get a class', () => {
    const cases: Array<[string, string, string]> = [
      ['child-harness spawn: repair target #40568 is CLOSED — nothing to repair', 'repair-target-gone', 'next'],
      ['child-harness spawn: repair target #41001 is MERGED — nothing to repair', 'repair-target-gone', 'next'],
      ['child-harness spawn: repair target #41332: the PR could not be read', 'repair-pr-unreadable', 'retry'],
      ['incomplete blocked · repair: the head of feat/op-rhythm-one-pulse-1 could not be read (run: terminal gate-failed (failed))', 'repair-pr-unreadable', 'retry'],
      ['decompose LAND-REPAIR-39960: needs a person (size → route → scout → decompose → verify-plan → register → needs-human)', 'needs-decompose', 'human'],
      ['over 40 min · incomplete blocked · stopped: goal timeout: over 40 min · CAPSULE_KEPT capsule-1c2 branch=capsule/1c2 head=ab', 'goal-timeout', 'retry'],
      ['incomplete blocked · stage error is not a terminal of the graph · turns 3 · session none · last reply: graph error', 'graph-error', 'retry'],
      ['incomplete blocked · terminal parked (failed) · turns 2', 'parked', 'retry'],
      ['over 40 min · incomplete blocked · stopped: goal timeout: over 40 min · salvage push failed: Command failed: git push', 'goal-timeout', 'retry'],
      ['incomplete blocked · stage error is not a terminal of the graph · salvage push failed: Command failed: git -C', 'graph-error', 'retry'],
      ['to https://github.com/o/r/pull/43001 (draft · capsule/9b1ace-2) — continue there · rules-gate r', 'salvaged-draft', 'repair'],
      ['· RECEIPT-DELTA-CARRY-1: 본부는 unknown gen unknown — 원장 쓰기는 지금 본부로 보내라 (수동 우회: --hq-override, 관측)', 'hq-unknown', 'retry'],
    ];
    expect(cases.map(([s]) => { const c = classifyEnvelope(s, policy); return [c.cls, c.action]; })).toEqual(cases.map(([, cls, action]) => [cls, action]));
  });

  test('route: gone repair targets dropped · retry classes routed again (≤ recard_per_tick) · a person\'s class named, still carded', () => {
    const dir = conductorTestDir('fc-reclass-');
    try {
      const goals = {
        'LAND-REPAIR-40568': row('LAND-REPAIR-40568', { kind: 'land-repair', summary: 'child-harness spawn: repair target #40568 is CLOSED — nothing to repair' }),
        // 출처: 내부 문서 `WORKER-CONTRACT` · attempts under placement.retry_max (3) → still retried
        'A-TIMEOUT': row('A-TIMEOUT', { attempts: 1, goal: 'old', summary: 'over 40 min · incomplete blocked · stopped: goal timeout: over 40 min · turns 9' }),
        // 출처: 내부 문서 `WORKER-CONTRACT` · attempts = placement.retry_max (3) → retries spent
        'B-SPENT': row('B-SPENT', { attempts: 3, summary: 'incomplete blocked · stage error is not a terminal of the graph · turns 2' }),
        'C-DECOMP': row('C-DECOMP', { summary: 'decompose C-DECOMP: needs a person (size → route → scout → decompose → verify-plan → needs-human)' }),
        'D-DESIGN': row('D-DESIGN', { route: 'human', why: 'needs a design decision a person makes', cls: undefined }),
        'E-UNKNOWN': row('E-UNKNOWN', { summary: 'segfault' }),
      };
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
      const out = nodeRoute({ now: NOW, dir, runId: 'r1', policy, ports: {} as ConductorPorts });
      expect(out.recarded).toEqual(['A-TIMEOUT']);
      const l = readLedger({ dir });
      expect([l.goals['LAND-REPAIR-40568']!.status, l.goals['LAND-REPAIR-40568']!.cls]).toEqual(['failed', 'repair-target-gone']);
      // 출처: 내부 문서 `WORKER-CONTRACT` · the re-route spends one attempt (1 → 2)
      expect(l.goals['A-TIMEOUT']).toMatchObject({ status: 'routed', cls: 'goal-timeout', attempts: 2, why: 'recarded: goal-timeout' });
      expect(l.goals['A-TIMEOUT']!.goal).toBeUndefined();
      expect(l.goals['B-SPENT']).toMatchObject({ status: 'carded', cls: 'graph-error', why: 'graph-error · retries spent' });
      expect(l.goals['C-DECOMP']).toMatchObject({ status: 'carded', cls: 'needs-decompose', why: 'needs-decompose' });
      expect(l.goals['D-DESIGN']).toMatchObject({ status: 'carded', why: 'needs a design decision a person makes' });
      expect(l.goals['E-UNKNOWN']).toMatchObject({ status: 'carded', cls: 'unclassified' });
      expect(events(dir).map(e => `${e.kind}:${e.cell}`)).toEqual(['recarded:LAND-REPAIR-40568', 'recarded:A-TIMEOUT', 'reclassified:B-SPENT', 'reclassified:C-DECOMP']);
      // a second tick changes nothing (every row already carries its class)
      expect(nodeRoute({ now: NOW, dir, runId: 'r2', policy, ports: {} as ConductorPorts }).recarded).toBeUndefined();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('FLEET-SPOT-IDLE-LOST-BATCH', () => {
  const placed = (id: string, over: Record<string, unknown>) => row(id, { status: 'placed', why: 'w', cls: undefined, goal: 'Task: synthetic work', ...over });

  test('harvest: a batch on a host gone from placement past lost_after_min is lost (goals placed again, no attempt, host never read) · no slots spends no attempt', () => {
    const dir = conductorTestDir('fc-lost-');
    try {
      const goals = {
        G1: placed('G1', { batch: 'fc-old', host: 'spot-gone', attempts: 1 }),
        G2: placed('G2', { batch: 'fc-young', host: 'spot-new' }),
        G3: placed('G3', { batch: 'fc-mbp', host: 'mbp', attempts: 2 }),
      };
      const batches = {
        'fc-old': { id: 'fc-old', host: 'spot-gone', goals: ['G1'], at: '2026-12-04T22:34:32.174Z', state: 'placed', account: null },
        'fc-young': { id: 'fc-young', host: 'spot-new', goals: ['G2'], at: '2026-12-06T09:00:00.000Z', state: 'placed', account: null },
        'fc-mbp': { id: 'fc-mbp', host: 'mbp', goals: ['G3'], at: '2026-12-06T09:15:29.282Z', state: 'placed', account: null },
      };
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches, pregates: {} }));
      const read: string[] = [];
      const ports = {
        hosts: () => ['mbp', 'msb1'],
        readBatch: (host: string, id: string) => { read.push(id); return host === 'mbp' ? JSON.stringify({ plan: { slots: { slots: 0 } }, envelopes: [] }) : null; },
      } as unknown as ConductorPorts;
      nodeHarvest({ now: NOW, dir, runId: 'r1', policy, ports });
      expect(read).toEqual(['fc-young', 'fc-mbp']);   // the lost one is never read · a young batch on an unlisted host is still waited for
      const l = readLedger({ dir });
      expect([l.batches['fc-old']!.state, l.batches['fc-young']!.state, l.batches['fc-mbp']!.state]).toEqual(['lost', 'placed', 'refused']);
      expect(l.goals.G1).toMatchObject({ status: 'verified', attempts: 1, cls: 'infra', infraRequeues: 1 });
      expect(l.goals.G3).toMatchObject({ status: 'verified', attempts: 2, cls: 'infra', infraRequeues: 1 });
      expect(Object.keys(l.hostHolds ?? {}).sort()).toEqual(['mbp', 'spot-gone']);
      const launches: string[][] = [];
      const placePorts = { ...ports, batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 60000, cpus: 8, load1: 7 }),
        accountPin: () => ({ account: null, why: 'test' }),
        launch: (_host: string, _batch: string, goals: Array<{ id: string }>) => { launches.push(goals.map(g => g.id)); return { ok: true, detail: 'ok' }; } } as unknown as ConductorPorts;
      expect(nodePlace({ now: NOW, dir, runId: 'r2', policy, ports: placePorts }).outcome).toBe('placed');
      expect(launches).toEqual([['G1']]);

    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  // 12-22 13:57: one of eight batches on a 16-core host failed to start (credential mirror) and the host sat out 20 minutes as «no slots».
  const harvestPair = (bad: string, good: string | null, goodAt = '2026-12-06T09:15:29.282Z') => {
    const dir = conductorTestDir('fc-onefault-');
    try {
      const goals = { A1: placed('A1', { batch: 'fc-a', host: 'pad', attempts: 1 }), A2: placed('A2', { batch: 'fc-b', host: 'pad', attempts: 0 }) };
      const batches = {
        'fc-a': { id: 'fc-a', host: 'pad', goals: ['A1'], at: '2026-12-06T09:15:29.282Z', state: 'placed', account: null },
        'fc-b': { id: 'fc-b', host: 'pad', goals: ['A2'], at: goodAt, state: 'placed', account: null },
      };
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches, pregates: {} }));
      const ports = { hosts: () => ['pad'], readBatch: (_h: string, id: string) =>
        id === 'fc-b' ? good : readBatchOutcome({ status: 0, stdout: bad }) } as unknown as ConductorPorts;
      nodeHarvest({ now: NOW, dir, runId: 'r1', policy, ports });
      const l = readLedger({ dir });
      return { held: l.hostHolds?.pad?.why, goal: l.goals.A1!, not: events(dir).find(e => e.kind === 'host-fault-not-held') };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  };
  const MIRROR = 'FLEET_BATCH_EXIT 87\ncredential-mirror failed: refusing to start';
  const DONE = JSON.stringify({ plan: { slots: { slots: 2 } }, envelopes: [{ goal: 'A2', state: 'failed', summary: 'agent gave up' }] });

  test('one failed launch does not hold a host whose other batch came back, and the event names the real reason', () => {
    const r = harvestPair(MIRROR, DONE);
    expect(r.held).toBeUndefined();
    expect(String(r.not?.why)).toContain('credential-mirror failed');
    expect(r.goal).toMatchObject({ status: 'verified', attempts: 1, triedHosts: ['pad'] });
  });

  test('the read of a batch that ended with no output carries the last error line', () => {
    const home = mkdtempSync(join(tmpdir(), 'fc-readerr-'));
    try {
      const work = join(home, 'work'); mkdirSync(work);
      writeFileSync(join(work, 'batch.rc'), '87\n'); writeFileSync(join(work, 'batch.out'), '');
      writeFileSync(join(work, 'batch.err'), 'first line\ncredential-mirror failed: refusing to start\n');
      const read = () => { const r = Bun.spawnSync(['bash', '-c', readBatchScript('~/work', 'fc-a')], { env: { ...process.env, HOME: home } });
        return readBatchOutcome({ status: r.exitCode, stdout: r.stdout.toString() }); };
      expect(read()).toEqual({ died: 'remote batch exit 87 without a usable outcome: credential-mirror failed: refusing to start' });
      writeFileSync(join(work, 'batch.err'), ''); // nothing said
      expect(read()).toEqual({ died: 'remote batch exit 87 without a usable outcome' });
      writeFileSync(join(work, 'batch.out'), DONE);
      expect(read()).toBe(DONE);
    } finally { rmSync(home, { recursive: true, force: true }); }
  });

  test('with no other batch back the host is held, under the real reason instead of «no slots»', () => {
    const r = harvestPair(MIRROR, null);
    expect(r.held).toContain('credential-mirror failed');
    expect(r.held).not.toContain('no slots');
  });

  test('a named host fault holds the host even when another batch came back', () => {
    expect(harvestPair('FLEET_BATCH_EXIT 1\nwrite failed: No space left on device', DONE).held).toContain('no space left');
  });

  test('FLEET-SLOTS0-WITH-ENVELOPES: a plan that read slots 0 but launched and wrote envelopes is harvested, not refused · no host hold', () => {
    const dir = conductorTestDir('fc-slots0-');
    try {
      const goals = { S1: placed('S1', { batch: 'fc-aws', host: 'aws2', attempts: 0 }) };
      const batches = { 'fc-aws': { id: 'fc-aws', host: 'aws2', goals: ['S1'], at: '2026-12-06T09:15:29.282Z', state: 'placed', account: null } };
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches, pregates: {} }));
      const out = { plan: { slots: { slots: 0, cpuSlots: 0, limitedBy: 'cpu' } }, envelopes: [{ id: 'S1', state: 'failed', summary: 'incomplete blocked · terminal aborted (failed)' }] };
      const ports = { hosts: () => ['aws2'], readBatch: () => JSON.stringify(out) } as unknown as ConductorPorts;
      nodeHarvest({ now: NOW, dir, runId: 'r1', policy, ports });
      const l = readLedger({ dir });
      expect(l.batches['fc-aws']!.state).toBe('harvested');
      expect(l.goals.S1!.status).not.toBe('verified');            // its result is read, not re-placed as «nothing ran»
      expect(l.goals.S1!.infraRequeues ?? 0).toBe(0);
      expect(Object.keys(l.hostHolds ?? {})).not.toContain('aws2');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test('harvest: the ledger is saved before shipping · no new ship past ship.budget_sec (the rest wait for the next tick)', () => {
    const dir = conductorTestDir('fc-ship-');
    try {
      const ship = (id: string) => row(id, { status: 'ship', why: 'w', host: 'spot-a', ship: { host: 'spot-a', branch: `capsule/${id.toLowerCase()}`, tries: 0 } });
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { S1: ship('S1'), S2: ship('S2'), S3: ship('S3') }, batches: {}, pregates: {} }));
      let t = 0;
      const shippedSeen: string[] = [];
      const ports = {
        hosts: () => ['spot-a'],
        readBatch: () => null,
        clock: () => t,
        shipToHq: ({ goalId }: { goalId: string }) => {
          // the ledger on disk already has every earlier ship
          shippedSeen.push(Object.values(readLedger({ dir }).goals).filter(g => g.status === 'done').map(g => g.id).join(','));
          t += (policy.ship.budgetSec - 1) * 1000 / 1;   // each ship takes almost the whole budget
          return { ok: true as const, pr: goalId === 'S1' ? 1 : 2, head: 'a'.repeat(40) };
        },
      } as unknown as ConductorPorts;
      const out = nodeHarvest({ now: NOW, dir, runId: 'r1', policy, ports }, 'spot-a');
      expect(out.shipped).toEqual({ S1: '#1', S2: '#2' });
      expect(shippedSeen).toEqual(['', 'S1']);
      const l = readLedger({ dir });
      expect([l.goals.S1!.status, l.goals.S2!.status, l.goals.S3!.status]).toEqual(['done', 'done', 'ship']);
      expect(events(dir).filter(e => e.kind === 'ship-deferred').map(e => e.cell)).toEqual(['S3']);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test('lock: a holder whose graph run has ended is taken over at once (a node killed at its bound never released it)', () => {
    const dir = conductorTestDir('fc-lock-');
    try {
      writeFileSync(join(dir, 'conductor.lock'), JSON.stringify({ run: 'dead-run', at: '2026-12-06T09:35:00.000Z' }));
      const alive = takeLock({ now: NOW, dir, runId: 'r1', policy, ports: { runEnded: () => false } as unknown as ConductorPorts });
      expect(alive).toEqual({ ok: false, holder: 'dead-run', ageMin: 5 });
      const ended = takeLock({ now: NOW, dir, runId: 'r2', policy, ports: { runEnded: (r: string) => r === 'dead-run' } as unknown as ConductorPorts });
      expect(ended).toEqual({ ok: true });
      expect(events(dir).at(-1)).toMatchObject({ kind: 'lock-takeover', from: 'dead-run', ended: true });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
