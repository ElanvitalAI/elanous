// GUARDIAN-ACT-BODY — 수호자 몸 장면 (대표 12-17 20:4x «수호자 왜 응답 안 하죠? 근본 결함 아닌가»). No shadow mode: the shipped
// door YAMLs (agent.yaml doors · doors/guardian-levers.yaml) ⊕ the shipped coordinator-authority.yaml organs.guardian ⊕ the shipped
// guardian-levers.yaml ranges, the shared runActDoor on a temp universe. Fakes: the ports (config · backpressure · ssh contexts · rail
// ledger · review-loop state) and the clock. Literal expectations.
//   REPLAY 12-17: #419157 · #419782 · #420088 · #420444 carried no ref → no door (the voice answered «실행한다» · act 0) — the same
//          orders with `lever:<id>` refs map to the guardian's levers · an unknown `lever:` ref is answered «No action door» (never the voice)
//          · harness.podPool pool-msb1@msb1:3 with msb1 pod-list-unavailable (the backpressure probe used the HQ-local context name on
//          msb1 · OP 21:xx — the launch path was fine) → act 0: a measurement fault is not a cap problem and the member is never renamed
//   EDGES  backpressure unreadable / partial → act 0 with the reason ·
//          queue 41 on a healthy pool → cap 3 → 5 · every member at cap_max → act 0 · the 3rd pull in an hour → capped (2/h) · a refused
//          pull is not retried the same hour · the undo snapshot exists BEFORE the act · rail: only an old-target refusal re-pulls main ·
//          review mix: never the last reviewer · the undo restores the previous overload entry
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agentDoors, matchDoor, unmappedRef } from '../mail-act-door/index.js';
import { actsPath, loadActDoors } from './act-doors.js';
import {
  GUARDIAN_LEVERS, durableWrite, loadGuardianLeverPolicy, parseBackpressure, readAppliedRecord, undoGuardianPull, writeAppliedRecord, podPoolPlan, podPoolProposal, pullGuardianLever, railDowngradeLever, reviewBinLever, undoReviewBin,
  type Backpressure, type ReviewBinApplied, type ReviewMixPorts,
} from './guardian-levers.js';
import { liveReviewSwapPorts, reviewerSwapLever, type ReviewSwapState } from './rx-levers-bodies.js';
import { MsgStore } from '../../msg/msg-store.js';
import { liveOwnInboxPass } from '../../loop-agent/own-inbox-pass.js';

const T0 = new Date('2026-12-17T11:45:00.000Z'); // 20:45 KST
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const POL = loadGuardianLeverPolicy();
const SPEC_1217 = 'pool-msb1@msb1:3#k3d-elanous-registry:5050';
const BP_1217: Backpressure = { queueDepth: 41, launchBudget: 0, reasons: ['pod-pool:msb1:pod-list-unavailable', 'unknown:podRecommended', 'queue-depth'] };
const ORDERS_1217 = [419157, 419782, 420088, 420444];


describe('GUARDIAN-ACT-BODY · the order → the lever (doors)', () => {
  const doors = agentDoors('guardian');
  test('the shipped guardian declares the lever door · the authority holds the two act doors (the Pod pool is observe-only)', () => {
    expect(doors.map(d => d.id)).toEqual(['resource', 'guardian-levers']);
    // HOST-SELF-HEAL-ACT: the host repair doors (bodies in kit/host-liveness/host-heal-act.ts · pulled by the pulse ⊕ the super-cover door)
    expect(loadActDoors('guardian').map(d => d.id)).toEqual(['rail-downgrade-guard', 'review-bin-supply', 'harness-pod-pool-gate', 'host-tailnet-reup', 'host-route-away', 'worktree-reclaim']);
    expect(loadActDoors('guardian').map(d => d.id)).toEqual([
      'rail-downgrade-guard',
      'review-bin-supply',
      'harness-pod-pool-gate',
      'host-tailnet-reup',
      'host-route-away',
      'worktree-reclaim',
    ]);
  });
  test('REPLAY 12-17: the four orders carried no ref → no door, no unmapped answer (the voice owned them — act 0)', () => {
    for (const id of ORDERS_1217) {
      expect(matchDoor(doors, { refs: [] })).toBeNull();
      expect(unmappedRef(doors, { refs: [] })).toBeNull();
      void id;
    }
  });
  test('the same orders with lever refs map to the lever intents (structured field · never the body)', () => {
    expect(matchDoor(doors, { refs: ['lever:harness-pod-pool-resize'] })?.intent.id).toBe('harness-pod-pool-resize');
    expect(matchDoor(doors, { refs: ['lever:rail-downgrade-guard'] })?.intent.id).toBe('rail-downgrade-guard');
    const m = matchDoor(doors, { refs: ['msg:419782', 'lever:review-bin-supply:grok'] });
    expect(m?.intent.id).toBe('review-bin-supply'); expect(m?.arg).toBe('grok');
    expect(m?.intent.run[0]!.argv.slice(0, 4)).toEqual(['eln', 'guardian', 'lever', 'review-bin-supply']);
  });
  test('an unknown lever ref is answered «No action door» with the levers there are — never handed to the voice', () => {
    const miss = unmappedRef(doors, { refs: ['lever:k3s-crashloop-heal'] });
    expect(miss?.ref).toBe('lever:k3s-crashloop-heal');
    expect(miss?.reply).toContain('No action door');
    expect(miss?.reply).toContain('lever:harness-pod-pool-resize');
    expect(miss?.reply).toContain('lever:review-bin-supply:<reviewer>');
    expect(unmappedRef(doors, { refs: ['lever:review-bin-supply'] })?.reply).toContain('No action door'); // no reviewer named
    expect(unmappedRef(doors, { refs: ['res:status'] })).toBeNull();
  });
});

describe('GUARDIAN-ACT-BODY · harness-pod-pool-resize plan', () => {
  test('REPLAY 12-17 (OP correction): msb1 pod-list-unavailable → act 0 · the member keeps its launch-kubeconfig name (never renamed)', () => {
    const r = podPoolPlan(SPEC_1217, BP_1217, POL.podPool);
    expect(r).toMatchObject({ ok: false, why: expect.stringContaining('pod-pool:msb1:pod-list-unavailable') });
    expect(r.ok).toBe(false);
  });
  test('edges: backpressure unreadable · no spec → act 0', () => {
    expect(podPoolPlan(SPEC_1217, null, POL.podPool)).toMatchObject({ ok: false, why: expect.stringContaining('never resize blind') });
    expect(podPoolPlan(null, BP_1217, POL.podPool)).toMatchObject({ ok: false });
  });
  test('r1 must 2: a partial / malformed backpressure read is never «healthy» — parse refuses, a partial reason blocks the cap', () => {
    expect(parseBackpressure('{"launchBudget":0,"reasons":[],"signals":{"queueDepth":41}}')).toEqual({ queueDepth: 41, launchBudget: 0, reasons: [] });
    expect(parseBackpressure('{"launchBudget":0,"signals":{"queueDepth":41}}')).toBeNull();          // reasons missing
    expect(parseBackpressure('{"launchBudget":0,"reasons":[1],"signals":{"queueDepth":41}}')).toBeNull(); // reasons not strings
    expect(parseBackpressure('{"reasons":[],"signals":{"queueDepth":41}}')).toBeNull();               // launchBudget missing
    expect(parseBackpressure('{"launchBudget":0,"reasons":[]}')).toBeNull();                           // queueDepth missing
    expect(parseBackpressure('not json {')).toBeNull();
    expect(parseBackpressure('')).toBeNull();
    const partial: Backpressure = { queueDepth: 41, launchBudget: 0, reasons: ['unknown:podRecommended.remote', 'queue-depth'] };
    expect(podPoolPlan(SPEC_1217, partial, POL.podPool)).toMatchObject({ ok: false, why: expect.stringContaining('measurement incomplete') });
  });

  test('a healthy pool with queue 41 → the first member cap + cap_step · at cap_max → act 0 · a short queue → act 0', () => {
    const healthy: Backpressure = { queueDepth: 41, launchBudget: 0, reasons: ['queue-depth'] };
    expect(podPoolPlan(SPEC_1217, healthy, POL.podPool)).toMatchObject({ ok: true, next: 'pool-msb1@msb1:5#k3d-elanous-registry:5050' });
    expect(podPoolPlan(`pool-msb1@msb1:${POL.podPool.capMax}`, healthy, POL.podPool)).toMatchObject({ ok: false, why: expect.stringContaining('cap_max') });
    expect(podPoolPlan(SPEC_1217, { ...healthy, queueDepth: 1 }, POL.podPool)).toMatchObject({ ok: false, why: expect.stringContaining('no resize needed') });
  });
});

describe('GUARDIAN-ACT-BODY · the act-door contract (undo first · cap · refusal memory) · the Pod pool observe-only', () => {
  const refusedRow = () => ({ rc: 3, detail: 'old target refused: main a775 behind installed 2706', endedAt: at(-1).toISOString(), requestedAt: null });
  test('rail pulls: the undo snapshot exists before the act · act row · the 3rd pull in the hour capped (2/h)', () => {
    const root = mkdtempSync(join(tmpdir(), 'guardian-act-'));
    try {
      const undoDir = join(root, 'elan', 'organs', 'guardian', 'undo');
      const seen: boolean[] = [];
      const mk = () => railDowngradeLever({ lastRail: refusedRow, railNow: () => { seen.push(existsSync(undoDir) && readdirSync(undoDir).some(f => f.startsWith('rail-downgrade-guard-'))); return { ok: true, line: 'ok' }; } }, POL.rail, T0, 'x');
      expect(pullGuardianLever({ stateRoot: root, id: 'rail-downgrade-guard', lever: mk(), now: T0, why: 'msg:420088' }).ok).toBe(true);
      expect(seen).toEqual([true]);
      const acts = readFileSync(actsPath(root, 'guardian'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
      expect(acts[0]).toMatchObject({ organ: 'guardian', door: 'rail-downgrade-guard', ok: true, version: 'rail.now' });
      expect(pullGuardianLever({ stateRoot: root, id: 'rail-downgrade-guard', lever: mk(), now: at(5), why: 'x' }).ok).toBe(true);
      expect(pullGuardianLever({ stateRoot: root, id: 'rail-downgrade-guard', lever: mk(), now: at(10), why: 'x' })).toMatchObject({ ok: false, why: 'cap 2/h reached — act 0' });
      expect(seen).toHaveLength(2);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('a refused pull keeps its reason and is not tried again the same hour (refusal memory)', () => {
    const root = mkdtempSync(join(tmpdir(), 'guardian-act-refuse-'));
    try {
      const l = () => railDowngradeLever({ lastRail: () => ({ rc: 0, detail: 'world-host install 4/4', endedAt: at(-1).toISOString(), requestedAt: null }), railNow: () => { throw new Error('must not emit'); } }, POL.rail, T0, 'x');
      const r1 = pullGuardianLever({ stateRoot: root, id: 'rail-downgrade-guard', lever: l(), now: T0, why: 'x' });
      expect(r1.ok).toBe(false); expect(r1.why).toContain('not an old-target refusal');
      expect(pullGuardianLever({ stateRoot: root, id: 'rail-downgrade-guard', lever: l(), now: at(1), why: 'x' }).why).toContain('was refused this hour');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('r1f scope cut: harness-pod-pool-resize has no act door (never written) · its mail ref runs the read-only proposal', () => {
    const root = mkdtempSync(join(tmpdir(), 'guardian-pool-observe-'));
    try {
      expect(pullGuardianLever({ stateRoot: root, id: 'harness-pod-pool-resize', lever: null, now: T0, why: 'x' }).why).toContain('no act door organs.guardian.decisions.harness-pod-pool-resize');
      const m = matchDoor(agentDoors('guardian'), { refs: ['lever:harness-pod-pool-resize'] });
      expect(m?.intent.run.map(r => r.argv)).toEqual([['eln', 'guardian', 'pod-pool-plan']]);
      const reads: string[] = [];
      const ports = { readSpec: () => { reads.push('spec'); return SPEC_1217; }, backpressure: () => ({ queueDepth: 41, launchBudget: 0, reasons: ['queue-depth'] }) };
      expect(podPoolProposal(ports, POL.podPool)).toMatchObject({ ok: true, why: expect.stringContaining('제안(observe · 쓰기 없음)') });
      expect(podPoolProposal({ ...ports, backpressure: () => BP_1217 }, POL.podPool)).toMatchObject({ ok: false, why: expect.stringContaining('measurement incomplete') });
      expect(Object.keys(ports)).toEqual(['readSpec', 'backpressure']); // the port has no write
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('an id with no act door / no body → act 0 with the reason (never a silent «실행한다»)', () => {
    const root = mkdtempSync(join(tmpdir(), 'guardian-act-none-'));
    try {
      expect(pullGuardianLever({ stateRoot: root, id: 'k3s-crashloop-heal', lever: null, now: T0, why: 'x' }).why).toContain('no act door organs.guardian.decisions.k3s-crashloop-heal');
      expect(pullGuardianLever({ stateRoot: root, id: 'rail-downgrade-guard', lever: null, now: T0, why: 'x' }).why).toContain('has no body');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('GUARDIAN-ACT-BODY · rail-downgrade-guard (no pin · re-pull main only after an old-target refusal)', () => {
  const refused = { rc: 3, detail: 'old target refused: main a775a98d7fb0 from repo.git is behind installed 27068ef4aaaa — install skipped', endedAt: at(-10).toISOString(), requestedAt: at(-11).toISOString() };
  test('REPLAY 12-17 09:05Z kind: the last rail refused an older target → rail.now (main\'s newest)', () => {
    const asked: string[] = [];
    const l = railDowngradeLever({ lastRail: () => refused, railNow: w => { asked.push(w); return { ok: true, line: '{"ticked":["rail"]}' }; } }, POL.rail, T0, 'msg:420088 OP');
    l.snapshot();
    expect(l.pull()).toMatchObject({ ok: true });
    expect(asked).toEqual(['guardian rail-downgrade-guard: msg:420088 OP']);
  });
  test('a normal last rail · an old refusal · an unreadable ledger → act 0 (the guard in rail run holds)', () => {
    const none = (row: typeof refused | null) => { const l = railDowngradeLever({ lastRail: () => row, railNow: () => { throw new Error('must not emit'); } }, POL.rail, T0, 'x'); l.snapshot(); return l.pull(); };
    expect(none({ ...refused, rc: 0, detail: 'world-host install 4/4 verified at 991e4a5e' })).toMatchObject({ ok: false, why: expect.stringContaining('not an old-target refusal') });
    expect(none({ ...refused, endedAt: at(-(POL.rail.refusalWindowMin + 1)).toISOString() })).toMatchObject({ ok: false, why: expect.stringContaining('older than') });
    expect(none(null)).toMatchObject({ ok: false, why: expect.stringContaining('unreadable') });
  });
});

const recorder = () => { const recs: unknown[] = []; return { recs, ctx: { record: (a: unknown) => { recs.push(a); return true; } } }; };

describe('GUARDIAN-ACT-BODY · review-bin-supply (the mix, never the last reviewer · under the review-loop lock)', () => {
  const ports = (s: ReviewSwapState, o: { reviewers?: string[]; missing?: boolean | null; between?: (s: ReviewSwapState) => ReviewSwapState } = {}) => {
    const box = { s, locked: 0 };
    const p: ReviewMixPorts = {
      reviewers: o.reviewers ?? ['terra', 'claude-acp', 'grok'], read: () => box.s, policy: () => ({ streakMax: 2, coolMin: 30 }),
      update: fn => { box.locked += 1; if (o.between) box.s = o.between(box.s); const r = fn(box.s); if (r.next) box.s = r.next; return { out: r.out }; },
      binaryMissing: () => ({ missing: o.missing === undefined ? true : o.missing, why: 'grok binary-missing' }),
    };
    return { p, box };
  };
  test('REPLAY #419782: grok binary missing → grok out of the mix for cool_min (inside the lock) · undo restores the previous entry', () => {
    const { p, box } = ports({ overload: { grok: { streak: 1, lastAt: at(-120).toISOString() } }, picks: [] });
    const l = reviewBinLever(p, 'grok', T0);
    l.snapshot();
    const rec = recorder();
    expect(l.pull(rec.ctx)).toMatchObject({ ok: true, why: expect.stringContaining('grok out of the review mix for 30 min') });
    expect(box.locked).toBe(1);
    expect(box.s.overload.grok).toEqual({ streak: 2, lastAt: T0.toISOString() });
    expect(l.verify().ok).toBe(true);
    const applied = rec.recs[0] as ReviewBinApplied;
    expect(applied).toEqual({ reviewer: 'grok', before: { streak: 1, lastAt: at(-120).toISOString() }, wrote: { streak: 2, lastAt: T0.toISOString() } });
    expect(undoReviewBin(p, applied)).toMatchObject({ ok: true });
    expect(box.s.overload.grok).toEqual({ streak: 1, lastAt: at(-120).toISOString() });
  });
  test('r1b must 2: the undo record is read INSIDE the write (a writer between snapshot and pull is kept) · a later writer\'s entry is never erased', () => {
    const mid = { streak: 1, lastAt: at(-3).toISOString() };
    const { p, box } = ports({ overload: {}, picks: [] }, { between: s => (s.overload.grok ? s : { ...s, overload: { ...s.overload, grok: mid } }) });
    const l = reviewBinLever(p, 'grok', T0);
    expect((l.snapshot() as { overload: unknown }).overload).toBeNull();    // the pre-lock read saw nothing
    const rec = recorder();
    expect(l.pull(rec.ctx).ok).toBe(true);
    const applied = rec.recs[0] as ReviewBinApplied;
    expect(applied.before).toEqual(mid);                                       // the in-lock read saw the other writer's entry
    box.s = { ...box.s, overload: { ...box.s.overload, grok: { streak: 3, lastAt: at(2).toISOString() } } }; // a later writer
    expect(undoReviewBin(p, applied)).toMatchObject({ ok: false, why: expect.stringContaining('changed since the pull') });
    expect(box.s.overload.grok).toEqual({ streak: 3, lastAt: at(2).toISOString() });
  });
  test('r1 must 1: another writer excludes the others between the snapshot and the pull → the fresh read under the lock refuses (last reviewer)', () => {
    const cool = at(-1).toISOString();
    const { p, box } = ports({ overload: {}, picks: [] }, { between: s => ({ ...s, overload: { terra: { streak: 2, lastAt: cool }, 'claude-acp': { streak: 2, lastAt: cool } } }) });
    const l = reviewBinLever(p, 'grok', T0); l.snapshot();
    expect(l.pull(recorder().ctx)).toMatchObject({ ok: false, why: expect.stringContaining('last reviewer standing') });
    expect(box.s.overload.grok).toBeUndefined();
    expect(box.s.overload.terra).toEqual({ streak: 2, lastAt: cool }); // the other writer's rows survive
  });
  test('a lock that stays busy → act 0 (nothing written)', () => {
    const p: ReviewMixPorts = { ...ports({ overload: {}, picks: [] }).p, update: () => ({ busy: 'review-loop state lock busy' }) };
    const l = reviewBinLever(p, 'grok', T0); l.snapshot();
    expect(l.pull(recorder().ctx)).toMatchObject({ ok: false, why: expect.stringContaining('lock busy') });
  });
  test('edge: the binary present or not verifiable here → never excluded · unknown reviewer · no reviewer → act 0', () => {
    const present = reviewBinLever(ports({ overload: {}, picks: [] }, { missing: false }).p, 'grok', T0); present.snapshot();
    expect(present.pull(recorder().ctx)).toMatchObject({ ok: false, why: expect.stringContaining('ACP binary present') });
    const unknown = reviewBinLever(ports({ overload: {}, picks: [] }, { missing: null }).p, 'terra', T0); unknown.snapshot();
    expect(unknown.pull(recorder().ctx)).toMatchObject({ ok: false, why: expect.stringContaining('not verifiable') });
    const u = reviewBinLever(ports({ overload: {}, picks: [] }).p, 'glm', T0); u.snapshot();
    expect(u.pull(recorder().ctx)).toMatchObject({ ok: false, why: expect.stringContaining('not a mix reviewer') });
    const n = reviewBinLever(ports({ overload: {}, picks: [] }).p, null, T0); n.snapshot();
    expect(n.pull(recorder().ctx)).toMatchObject({ ok: false, why: expect.stringContaining('no reviewer named') });
  });
});

describe('r1c · the undo record is durable BEFORE the write (record failure = act 0) · the undo reads only that record', () => {
  test('mutation scene: the recorder fails → nothing written · the pull fails with the reason', () => {
    const box = { s: { overload: { grok: { streak: 1, lastAt: at(-120).toISOString() } }, picks: [] } as ReviewSwapState };
    const p: ReviewMixPorts = { reviewers: ['terra', 'claude-acp', 'grok'], read: () => box.s, policy: () => ({ streakMax: 2, coolMin: 30 }),
      update: fn => { const r = fn(box.s); if (r.next) box.s = r.next; return { out: r.out }; }, binaryMissing: () => ({ missing: true, why: 'x' }) };
    const l = reviewBinLever(p, 'grok', T0); l.snapshot();
    expect(l.pull({ record: () => false })).toMatchObject({ ok: false, why: expect.stringContaining('undo record (applied) could not be written') });
    expect(box.s.overload.grok).toEqual({ streak: 1, lastAt: at(-120).toISOString() });
    expect(l.pull()).toMatchObject({ ok: false, why: expect.stringContaining('no undo recorder') });
  });
  test('through the runner: a failing recorder → act 0 · a working one → <undo>-applied.json written before the write · undo reads only it', () => {
    const root = mkdtempSync(join(tmpdir(), 'guardian-applied-'));
    try {
      const mk = () => { const box = { s: { overload: {}, picks: [] } as ReviewSwapState, seenRecordBeforeWrite: false };
        const p: ReviewMixPorts = { reviewers: ['terra', 'grok'], read: () => box.s, policy: () => ({ streakMax: 2, coolMin: 30 }), binaryMissing: () => ({ missing: true, why: 'x' }),
          update: fn => { const r = fn(box.s); if (r.next) { box.seenRecordBeforeWrite = existsSync(join(root, 'elan', 'organs', 'guardian', 'undo')) && readdirSync(join(root, 'elan', 'organs', 'guardian', 'undo')).some(f => f.endsWith('-applied.json')); box.s = r.next; } return { out: r.out }; } };
        return { box, p }; };
      const bad = mk();
      const r1 = pullGuardianLever({ stateRoot: root, id: 'review-bin-supply', lever: reviewBinLever(bad.p, 'grok', T0), now: T0, why: 'x', record: () => false });
      expect(r1.ok).toBe(false); expect(bad.box.s.overload).toEqual({});
      expect(readAppliedRecord(r1.undo!)).toMatchObject({ ok: false, why: expect.stringContaining('not restored from the pre-lock snapshot') });
      const good = mk();
      const r2 = pullGuardianLever({ stateRoot: root, id: 'review-bin-supply', lever: reviewBinLever(good.p, 'grok', at(61)), now: at(61), why: 'x' });
      expect(r2.ok).toBe(true); expect(good.box.seenRecordBeforeWrite).toBe(true);
      const rec = readAppliedRecord(r2.undo!);
      expect(rec).toMatchObject({ ok: true, applied: { reviewer: 'grok', before: null, wrote: { streak: 2, lastAt: at(61).toISOString() } } });
      expect(undoReviewBin(good.p, (rec as { applied: ReviewBinApplied }).applied)).toMatchObject({ ok: true });
      expect(good.box.s.overload).toEqual({});
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('r1d · the record is durable · one undo door per pull (eln guardian lever-undo)', () => {
  test('writeAppliedRecord: durable · an existing file / a file ancestor → false (act 0)', () => {
    const root = mkdtempSync(join(tmpdir(), 'guardian-rec-'));
    try {
      expect(writeAppliedRecord(join(root, 'a-applied.json'), T0, 'x', { k: 1 })).toBe(true);
      expect(writeAppliedRecord(join(root, 'a-applied.json'), T0, 'x', { k: 2 })).toBe(false);          // wx — never overwritten
      expect(writeAppliedRecord(join(root, 'no-dir', 'b-applied.json'), T0, 'x', { k: 1 })).toBe(true);       // r1e: the directory is made (durableWrite)
      expect(writeAppliedRecord(join(root, 'a-applied.json', 'c-applied.json'), T0, 'x', { k: 1 })).toBe(false); // an ancestor that is a file
      expect(JSON.parse(readFileSync(join(root, 'a-applied.json'), 'utf8')).applied).toEqual({ k: 1 });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('review mix: lever-undo goes through the in-lock record · rail: nothing to undo · unreadable file → refused', () => {
    const root = mkdtempSync(join(tmpdir(), 'guardian-undo-mix-'));
    try {
      const box = { s: { overload: {}, picks: [] } as ReviewSwapState };
      const mix: ReviewMixPorts = { reviewers: ['terra', 'grok'], read: () => box.s, policy: () => ({ streakMax: 2, coolMin: 30 }), binaryMissing: () => ({ missing: true, why: 'x' }),
        update: fn => { const r = fn(box.s); if (r.next) box.s = r.next; return { out: r.out }; } };
      const r = pullGuardianLever({ stateRoot: root, id: 'review-bin-supply', lever: reviewBinLever(mix, 'grok', T0), now: T0, why: 'x' });
      expect(r.ok).toBe(true); expect(box.s.overload).toHaveProperty('grok');
      const ports = { mix: () => mix };
      expect(undoGuardianPull(r.undo!, ports)).toMatchObject({ ok: true });
      expect(box.s.overload).toEqual({});
      const rail = railDowngradeLever({ lastRail: () => ({ rc: 3, detail: 'old target refused: x', endedAt: at(-1).toISOString(), requestedAt: null }), railNow: () => ({ ok: true, line: 'ok' }) }, POL.rail, T0, 'x');
      const rr = pullGuardianLever({ stateRoot: root, id: 'rail-downgrade-guard', lever: rail, now: T0, why: 'x' });
      expect(rr.ok).toBe(true);
      expect(undoGuardianPull(rr.undo!, ports)).toMatchObject({ ok: true, why: expect.stringContaining('nothing to undo') });
      expect(undoGuardianPull(join(root, 'nope.json'), ports)).toMatchObject({ ok: false, why: expect.stringContaining('unreadable') });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('r1e · durableWrite chain · the applied record carries its door', () => {
  test('durableWrite: makes the missing directories, writes wx, never overwrites · a non-directory ancestor → false', () => {
    const root = mkdtempSync(join(tmpdir(), 'guardian-durable-'));
    try {
      const deep = join(root, 'a', 'b', 'c', 'rec.json');
      expect(durableWrite(deep, '{"x":1}')).toBe(true);
      expect(readFileSync(deep, 'utf8')).toBe('{"x":1}');
      expect(durableWrite(deep, '{"x":2}')).toBe(false);
      expect(durableWrite(join(deep, 'under-a-file.json'), '{}')).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('the undo reads the door from the applied record (the snapshot may be gone)', () => {
    const root = mkdtempSync(join(tmpdir(), 'guardian-door-'));
    try {
      const box = { s: { overload: {}, picks: [] } as ReviewSwapState };
      const mix: ReviewMixPorts = { reviewers: ['terra', 'grok'], read: () => box.s, policy: () => ({ streakMax: 2, coolMin: 30 }), binaryMissing: () => ({ missing: true, why: 'x' }),
        update: fn => { const r = fn(box.s); if (r.next) box.s = r.next; return { out: r.out }; } };
      const r = pullGuardianLever({ stateRoot: root, id: 'review-bin-supply', lever: reviewBinLever(mix, 'grok', T0), now: T0, why: 'x' });
      expect(r.ok).toBe(true);
      expect(readAppliedRecord(r.undo!)).toMatchObject({ ok: true, door: 'review-bin-supply' });
      rmSync(r.undo!); // the snapshot gone
      expect(undoGuardianPull(r.undo!, { mix: () => mix })).toMatchObject({ ok: true });
      expect(box.s.overload).toEqual({});
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('r1b must 1 · the TC reviewer-swap lever writes review-loop state only under the shared lock', () => {
  test('reviewerSwapLever runs read → decide → write inside ports.locked · a busy lock → no swap, nothing written', () => {
    const state: ReviewSwapState = { overload: {}, headRuns: { '9@abc': { n: 3, at: at(-5).toISOString() } }, picks: [{ at: at(-10).toISOString(), pr: 9, reviewer: 'grok' }] };
    let inLock = false; const writes: boolean[] = [];
    const base = { reviewers: ['terra', 'grok'], read: () => state, policy: () => ({ streakMax: 2, coolMin: 30 }),
      write: (_s: ReviewSwapState) => { writes.push(inLock); return true; } };
    const ok = reviewerSwapLever({ ...base, locked: <T,>(fn: () => T): T => { inLock = true; try { return fn(); } finally { inLock = false; } } });
    expect(ok({} as never, T0)).toMatchObject({ ok: true });
    expect(writes).toEqual([true]);
    const busy = reviewerSwapLever({ ...base, locked: () => { throw new Error('review-loop state lock busy'); } });
    expect(busy({} as never, T0)).toMatchObject({ ok: false, why: expect.stringContaining('lock busy') });
    expect(writes).toEqual([true]);
  });
  test('the live swap ports carry the review-loop lock', () => {
    const root = mkdtempSync(join(tmpdir(), 'swap-lock-'));
    try { expect(typeof liveReviewSwapPorts(root).locked).toBe('function'); } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('GUARDIAN-ACT-BODY · the real inbox entry (liveOwnInboxPass) answers an unknown lever ref without the voice', () => {
  test.each(['request', 'info'] as const)('%s with an unknown lever gets one No action door reply without the voice', async intent => {
    const root = mkdtempSync(join(tmpdir(), 'guardian-inbox-'));
    const dbPath = join(root, 'msg', 'messages.db');
    try {
      const seed = new MsgStore(dbPath);
      // #48459: an order (intent request) naming an unknown lever is rejected at the order door (no-act-door receipt) — plain mail also gets the same explanation
      const id = seed.post({ from: 'OP', to: 'GUARDIAN', kind: intent, intent, body: 'Recover the workload', refs: ['lever:k3s-crashloop-heal'] }).id;
      seed.close();
      const voiced: string[] = [];
      await liveOwnInboxPass('guardian', { stateRoot: root, now: new Date(), voice: async m => { voiced.push(String(m.id)); return { reply: '실행한다', refs: [], folded: false }; },
        fallback: { address: 'GUARDIAN', l0: 'OP' }, answerOnly: true, openStore: () => { const store = new MsgStore(dbPath); return { store, close: () => store.close() }; } });
      const check = new MsgStore(dbPath);
      try {
        const rows = check.db.query('SELECT body FROM msg_messages WHERE reply_to = ? AND sender = ?').all(id, 'GUARDIAN') as Array<{ body: string }>;
        expect(voiced).toEqual([]);
        expect(rows).toHaveLength(1);
        expect(rows[0]!.body).toContain('No action door');
        expect(rows[0]!.body).toContain('lever:k3s-crashloop-heal');
      } finally { check.close(); }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
