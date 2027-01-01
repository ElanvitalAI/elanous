// LOOP-EXCEPTION-WATCH — run-doctor's loop lane on the REAL runtime ⊕ the REAL kit/case-ledger (tmp root) with a fake trigger
// registry. Reconcile: 본다 → 정상화(사다리) → 다시 본다 → resolved, else escalated (one card) — never «seen» only.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadCard } from '../card.js';
import { fileAgentMemory } from '../memory.js';
import { tickAgent, voiceAgent, type AgentPorts, type VoiceLlm } from '../runtime.js';
import { readCases } from '../../kit/case-ledger/index.js';
import { fileDeskStore, submit } from '../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../kit/gate-desk/live.js';
import { readActs, actsPath } from '../../kit/elan-organ/act-doors.js';
import { liveDeps, createBody, type RunDoctorDeps } from './run-doctor.js';
import type { LoopExceptionDeps, LoopFault, LoopScan } from './loop-exceptions.js';

const T0 = Date.parse('2026-11-27T13:30:00Z');
const MIN = 60_000; // 출처: #40574 — 1 minute in ms (the scenario clock unit, not a bound)
const at = (m: number) => new Date(T0 + m * MIN);

/** A fake registry: one loop `release-traffic` (+ 2 healthy). `fail` = its next runs keep failing; `reason` = what the run leaves. */
function world(o: { failing: boolean; reason: string; railAtMin: number | null; failedAtMin: number }) {
  const root = mkdtempSync(join(tmpdir(), 'loopx-'));
  let status: string = 'exception'; let failAt = T0 + o.failedAtMin * MIN; let runN = 1;
  const retries: string[] = []; const posts: Array<{ key: string; to: string; body: string }> = [];
  const fault = (): LoopFault => ({ graphId: 'release-traffic', owner: 'OP', window: '2026-11-27T13:20', at: failAt, attempt: 2, runId: `run-${runN}`, error: null, node: 'tick', tail: o.reason });
  const loops: LoopExceptionDeps = {
    caseRoot: root,
    faults: (): LoopScan => ({ total: 3, faults: status === 'exception' ? [fault()] : [], status: { 'release-traffic': status, 'guardian-pulse': 'done', 'land-graph': 'done' } }),
    railAt: () => (o.railAtMin === null ? null : T0 + o.railAtMin * MIN),
    retry: (g, w) => { retries.push(`${g}@${w}`); status = 'retry-wait'; return { ok: true, line: `${g}@${w} re-armed` }; },
    post: (key, to, body) => { if (posts.some(p => p.key === key)) return null; posts.push({ key, to, body }); return 900 + posts.length; },
  };
  /** the registry's own run after a retry: done (normal) or exception again (with a new run id) */
  const settle = (m: number) => { if (status !== 'retry-wait') return; if (o.failing) { status = 'exception'; failAt = T0 + m * MIN; runN += 1; } else status = 'done'; };
  const deps: RunDoctorDeps = {
    redGates: () => [], greens: () => new Map(), failedRuns: () => [], hosts: () => [], inflight: () => false,
    diagnoses: () => [], writeDiagnosis: () => {}, recordRunVisit: () => {}, retries: () => [], retry: () => ({ ok: false, line: '' }), recordRetry: () => {},
    loops,
  };
  const card = loadCard('run-doctor');
  const memory = fileAgentMemory(root, card.id, card.supervisor);
  const ports: AgentPorts = { memory, post: () => null, beat: () => {}, speak: () => {}, llm: null };
  return { root, card, memory, ports, deps, retries, posts, settle, body: createBody({ stateRoot: root, card }, deps) };
}

const cases = (root: string) => readCases(root, 'loop-exception');

function deskWorld() {
  const w = world({ failing: true, reason: 'same failure', railAtMin: null, failedAtMin: 0 });
  const store = fileDeskStore(join(w.root, 'desk'), () => T0);
  const kinds = loadJobKinds();
  const live = liveDeps(w.root);
  const head = 'a'.repeat(40);
  const desk = () => ({ store, kinds, prs: [{ number: 1, headRefOid: head, files: [{ path: 'src/work.ts' }] }] });
  const deps: RunDoctorDeps = { ...w.deps, desk, diagnoses: live.diagnoses, writeDiagnosis: live.writeDiagnosis,
    retries: live.retries, recordRetry: live.recordRetry };
  const tick = (m: number) => tickAgent(w.card, createBody({ card: w.card, stateRoot: w.root }, deps), w.ports, at(m));
  const red = { id: 'timeout', head, pr: 1, host: hostname(), at: T0, stage: 'changed-tsc', exit: 124, failure: null, mode: 'light', focused: [] };
  return { ...w, store, kinds, deps, tick, red };
}

test('expired runner holds its attempt until exit, then permits reassignment', async () => {
  const { store, kinds, tick, red, card } = deskWorld();
  const ask = { kind: 'pregate-light', by: card.address, params: { pr: String(red.pr), head: red.head } };
  const { job } = submit(store, kinds, ask, T0);
  const child = Bun.spawn([process.execPath, '-e', 'setInterval(() => {}, 1000)']);
  try {
    store.write({ ...job, status: 'running', host: hostname(), runner: { host: hostname(), pid: child.pid } });
    await tick(90);
    expect(submit(store, kinds, ask, at(90).getTime()).job.status).toBe('running');
  } finally { child.kill(); await child.exited; }
  await tick(91);
  expect(store.read(job.key)?.status).toBe('cancelled');
  expect(submit(store, kinds, ask, at(91).getTime()).job.attempt).toBe(job.attempt + 1);
});

test('desk retry leaves one diagnosis with the infra classification and prescription', async () => {
  const { deps, red, tick } = deskWorld();
  deps.redGates = () => [red];
  await tick(6);
  expect(deps.retries()).toHaveLength(1);
  expect(deps.diagnoses()).toMatchObject([{ id: 'red:timeout', cls: `changed-tsc-timeout@${red.host}`, kind: 'infra', rx: expect.stringContaining('다른 호스트') }]);
});

test('inflight is a wait and resumes on the next tick', async () => {
  const { deps, red, tick, root, card } = deskWorld();
  deps.redGates = () => [red];
  deps.inflight = () => true;
  await tick(6);
  expect(deps.retries()).toHaveLength(0);
  deps.inflight = () => false;
  await tick(7);
  expect(deps.retries()).toHaveLength(1);
  expect(readActs(actsPath(root, card.id)).filter(r => r.door === 'run-retry-other-host').map(r => r.ok)).toEqual([true]);
});

test('desk relaunch respects normalization attempts and repeated deputy deadlines for the same failure', async () => {
  const w = deskWorld();
  await w.tick(6); w.settle(7);
  await w.tick(37); w.settle(38);
  await w.tick(68);
  expect(cases(w.root)[0]?.state).toBe('escalated');
  expect(w.retries).toHaveLength(2);
  await w.tick(70); w.settle(71);
  await w.tick(100);
  expect(w.retries).toHaveLength(3);
  await w.tick(130);
  expect(w.retries).toHaveLength(4);
  expect(w.posts).toHaveLength(1);
});

describe('run-doctor loop lane (LOOP-EXCEPTION-WATCH · reconcile)', () => {
  test('restart casualty (failed 3 min after a rail) → one registry retry → normal again → case resolved · no card', async () => {
    const w = world({ failing: false, reason: '{"outcome":"fail","why":"set msb1 pregateSlots 2→0 failed"}', railAtMin: -3, failedAtMin: 0 });
    const r1 = await tickAgent(w.card, w.body, w.ports, at(6));
    expect(r1.acted).toEqual(['retry-loop:loop:release-traffic@2026-11-27T13:20']);
    expect(w.retries).toEqual(['release-traffic@2026-11-27T13:20']);
    expect(cases(w.root).map(c => c.state)).toEqual(['acting']);
    w.settle(8);
    await tickAgent(w.card, w.body, w.ports, at(40));
    expect(cases(w.root).map(c => c.state)).toEqual(['resolved']);
    expect(w.posts).toEqual([]);
  });
  test('persistent without a reason → ① retry ② retry (reason captured) → still exception → one card to the owner saying no-reason · escalated · no more cards', async () => {
    const w = world({ failing: true, reason: '', railAtMin: null, failedAtMin: 0 });
    await tickAgent(w.card, w.body, w.ports, at(6)); w.settle(7);   // ① first failure of the day → normalize
    await tickAgent(w.card, w.body, w.ports, at(37)); w.settle(38); // ② continue the ladder
    const r3 = await tickAgent(w.card, w.body, w.ports, at(68));    // ladder exhausted (2) → escalate
    expect(w.retries.length).toBe(2);
    expect(r3.acted).toEqual(['card-loop-owner:loop:release-traffic@2026-11-27T13:20']);
    expect(w.posts.length).toBe(1);
    expect(w.posts[0]!.to).toBe('TC'); // DECISION-TIERS-COORDINATOR-OWN: an OP-owned loop exception → TC (기술 1차 응답)
    expect(w.posts[0]!.body).toContain('주인 OP · 결정 라우팅 loop-exception');
    expect(w.posts[0]!.body).toContain('런 run-3 · 실패 노드 tick');
    expect(w.posts[0]!.body).toContain('이유 출력 없음(no-reason)');
    expect(w.posts[0]!.body).toContain('정상화 2번');
    const c = cases(w.root)[0]!;
    expect([c.state, c.history.map(h => h.state)]).toEqual(['escalated', ['detected', 'acting', 'acting', 'escalated']]);
    expect(w.memory.cases(100).some(x => x.kind === 'act' && x.why.includes('no-reason'))).toBe(true);
    await tickAgent(w.card, w.body, w.ports, at(120));
    expect(w.posts.length).toBe(1); // escalated: the owner has it, no repeat
  });
  test('out of policy (same loop already failed today · not a rail window) → no retry, one card at once', async () => {
    const w = world({ failing: true, reason: 'boom', railAtMin: null, failedAtMin: 0 });
    // an earlier case of the same loop today
    const kit = await import('../../kit/case-ledger/index.js');
    kit.openCase(w.root, { domain: 'loop-exception', id: 'loop:release-traffic@2026-11-27T08:00', subject: 'earlier', owner: 'OP', slaMin: 60, by: 'RUN-DOCTOR', why: 'earlier' }, at(-300));
    kit.moveCase(w.root, 'loop-exception', 'loop:release-traffic@2026-11-27T08:00', 'resolved', { by: 'RUN-DOCTOR', why: 'normal again' }, at(-250));
    const r = await tickAgent(w.card, w.body, w.ports, at(6));
    expect(w.retries).toEqual([]);
    expect(r.acted).toEqual(['card-loop-owner:loop:release-traffic@2026-11-27T13:20']);
    expect(w.posts[0]!.body).toContain('출력 끝: boom');
  });
  test('SLA: a retry that never comes back to normal is escalated after loop_case_sla_min', async () => {
    const w = world({ failing: false, reason: 'x', railAtMin: -1, failedAtMin: 0 });
    await tickAgent(w.card, w.body, w.ports, at(6)); // retry → retry-wait, never settles
    await tickAgent(w.card, w.body, w.ports, at(40));
    expect(w.posts).toEqual([]);
    const r = await tickAgent(w.card, w.body, w.ports, at(70)); // 70 min since detection > 60
    expect(r.acted).toEqual(['card-loop-owner:loop:release-traffic@2026-11-27T13:20']);
    expect(cases(w.root)[0]!.state).toBe('escalated');
  });
  test('voice «루프 예외 지금 몇 개?» answers from the facts (fake LLM)', async () => {
    const w = world({ failing: true, reason: '', railAtMin: null, failedAtMin: 0 });
    let seen = '';
    const llm: VoiceLlm = { async complete(_s, user) { seen = user; const m = /루프 예외 (\d+)/u.exec(user); const u = /미정상화 사건 (\d+)/u.exec(user); return { model: 'fake', text: JSON.stringify({ reply: `루프 예외 ${m?.[1] ?? '?'}개 · 미정상화 사건 ${u?.[1] ?? '?'}`, actions: [] }) }; } };
    const v = await voiceAgent({ card: w.card, body: w.body, ports: { ...w.ports, llm }, now: at(7) }, { id: 1, from: 'OP', body: '루프 예외 지금 몇 개?', at: at(7).toISOString(), channel: 'mail', thread: 'mail' });
    expect(seen).toContain('루프 ok 2/3 · 루프 예외 1: release-traffic 7분 (이유 없음) · 미정상화 사건 1');
    expect(v.reply.split('\n')[0]).toBe('루프 예외 1개 · 미정상화 사건 1');
  });
});

// LANDING-HEAL-LOOP-DEAD-SELF-ESCALATE (12-04): landing-heal stayed in exception 2928 min after its owner card — RUN-DOCTOR treated an
// escalated case as «done» forever, carded every new 10-min window again, and an older window's SLA card said «런 ? · no-reason».
describe('run-doctor loop lane — dead-loop deputy (dead_loop_retry_min = 60 in agent.yaml)', () => {
  test('carded and still dead past 60 min → RUN-DOCTOR retries through the registry door · once per 60 min · no extra cards', async () => {
    const w = world({ failing: true, reason: 'collect: Error: GitHub repository unknown outside a git checkout — set GH_REPO', railAtMin: null, failedAtMin: 0 });
    await tickAgent(w.card, w.body, w.ports, at(6)); w.settle(7);   // ① normalize
    await tickAgent(w.card, w.body, w.ports, at(37)); w.settle(38); // ② normalize
    await tickAgent(w.card, w.body, w.ports, at(68));               // ladder exhausted → the owner card
    expect(w.posts.length).toBe(1);
    expect(w.posts[0]!.body).toContain('출력 끝: collect: Error: GitHub repository unknown outside a git checkout — set GH_REPO');
    expect(w.retries.length).toBe(2);
    const r4 = await tickAgent(w.card, w.body, w.ports, at(70));     // dead since 6 → 64 min ≥ 60 · no deputy yet → retry
    expect(r4.acted).toEqual(['retry-loop:loop:release-traffic@2026-11-27T13:20']);
    expect(w.retries.length).toBe(3);
    const c = cases(w.root)[0]!;
    expect(c.state).toBe('escalated'); // the deputy does not reopen the ladder — it notes its retry
    expect(c.history.filter(h => h.why.startsWith('deputy')).length).toBe(1);
    w.settle(71);
    await tickAgent(w.card, w.body, w.ports, at(100));               // 30 min after the deputy → wait
    expect(w.retries.length).toBe(3);
    w.settle(101);
    await tickAgent(w.card, w.body, w.ports, at(131));               // 61 min after the deputy → again
    expect(w.retries.length).toBe(4);
    expect(w.posts.length).toBe(1);
  });
  test('a younger dead loop (< 60 min since its first case) is not touched by the deputy', async () => {
    const w = world({ failing: true, reason: 'boom', railAtMin: null, failedAtMin: 0 });
    const kit = await import('../../kit/case-ledger/index.js');
    kit.openCase(w.root, { domain: 'loop-exception', id: 'loop:release-traffic@2026-11-27T13:20', subject: 's', owner: 'OP', slaMin: 60, by: 'RUN-DOCTOR', why: 'w' }, at(-10));
    kit.moveCase(w.root, 'loop-exception', 'loop:release-traffic@2026-11-27T13:20', 'escalated', { by: 'RUN-DOCTOR', why: 'carded' }, at(-5));
    const r = await tickAgent(w.card, w.body, w.ports, at(20)); // 30 min dead < 60
    expect(r.acted).toEqual([]);
    expect(w.retries).toEqual([]);
  });
  test('a new window of a loop already carded folds into the escalated case — no second card', async () => {
    const w = world({ failing: true, reason: 'boom', railAtMin: null, failedAtMin: 0 });
    const kit = await import('../../kit/case-ledger/index.js');
    kit.openCase(w.root, { domain: 'loop-exception', id: 'loop:release-traffic@2026-11-27T13:10', subject: 'earlier window', owner: 'OP', slaMin: 60, by: 'RUN-DOCTOR', why: 'earlier' }, at(-20));
    kit.moveCase(w.root, 'loop-exception', 'loop:release-traffic@2026-11-27T13:10', 'escalated', { by: 'RUN-DOCTOR', why: 'escalated to TC #1' }, at(-15));
    const r = await tickAgent(w.card, w.body, w.ports, at(6)); // same loop failed today → out of policy → card … folded
    expect(r.acted).toEqual(['card-loop-owner:loop:release-traffic@2026-11-27T13:20']);
    expect(w.posts).toEqual([]);
    const folded = cases(w.root).find(c => c.id === 'loop:release-traffic@2026-11-27T13:20')!;
    expect([folded.state, folded.history.at(-1)!.why.startsWith('folded into loop:release-traffic@2026-11-27T13:10')]).toEqual(['escalated', true]);
  });
  test('an older window past its SLA is carded with the loop\'s CURRENT run · node · reason (was «런 ? · 실패 노드 ? · no-reason»)', async () => {
    const w = world({ failing: true, reason: 'boom-now', railAtMin: null, failedAtMin: 0 });
    const kit = await import('../../kit/case-ledger/index.js');
    kit.openCase(w.root, { domain: 'loop-exception', id: 'loop:release-traffic@2026-11-27T12:00', subject: 'old window', owner: 'OP', slaMin: 60, by: 'RUN-DOCTOR', why: 'old' }, at(-90));
    await tickAgent(w.card, w.body, w.ports, at(6));
    const old = w.posts.find(p => p.key.includes('2026-11-27T12:00'))!;
    expect(old.body).toContain('런 run-1 · 실패 노드 tick');
    expect(old.body).toContain('출력 끝: boom-now');
    expect(old.body).not.toContain('no-reason');
  });
});
