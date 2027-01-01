import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseKnowhowItems } from '../../seat-loop/seat-knowhow.js';
import { loadCard } from '../card.js';
import { lintAgentDir } from '../v3/agent-yaml.js';
import { agentHome, fileAgentMemory } from '../memory.js';
import { tickAgent, voiceAgent, type AgentPorts, type VoiceLlm, type VoiceMessage } from '../runtime.js';
import { createBody, diagnoseRed, liveDeps, type DiagnosisRow, type FailedRun, type RedGate, type RetryRow, type RunDoctorDeps } from './run-doctor.js';
import { runLockedTick } from '../../kit/tick-lock/locked-tick.js';
import { admittedPregateHosts, pregateLane } from './run-lifecycle-shared.js';
import { pregateFailedStage as failedStageOf } from '../../kit/failure-class/pregate.js';
import { readHandStallPolicy } from "../../kit/hand-stall/index.js";

function rng(seed: number): () => number { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; }; }
const T0 = Date.parse('2026-11-27T10:00:00Z');

// Seeded world: REDs settled 2h before T0 — at least 60% infra (timeouts / install), the rest content; one failed TA run.
function world(seed: number, opts: { allContent?: boolean } = {}) {
  const r = rng(seed);
  const n = 4 + Math.floor(r() * 4);
  const nContent = opts.allContent ? n : Math.floor(n * 0.4);
  const reds: RedGate[] = [];
  for (let i = 0; i < n; i++) {
    const content = i < nContent;
    const head = (0x7c64f4 * (seed + 1) + i).toString(16).padStart(12, '0').slice(0, 12) + '0'.repeat(28);
    const host = r() < 0.5 ? 'minim5' : 'msb1';
    reds.push({ id: `${41000 + i}-${head.slice(0, 12)}-${host}`, pr: 41000 + i, head, host, at: T0 - 120 * 60_000,
      stage: content ? (r() < 0.5 ? 'interference-ratchet' : 'rules-and-ratchets') : (r() < 0.5 ? 'changed-tsc' : 'frozen-install'),
      exit: content ? 1 : 124, failure: content ? 'interference-ratchet_RED' : 'changed-tsc_RED', mode: 'light', focused: ['src/a.test.ts'] });
  }
  const greens = new Map<number, number>();
  const runs: FailedRun[] = [{ runId: `run-${seed}`, graphId: 'ta-sprint', at: new Date(T0 - 30 * 60_000).toISOString(), cls: 'pod-died', stage: 'implement' }];
  const diag: DiagnosisRow[] = []; const retries: RetryRow[] = []; const spawned: Array<{ pr: number | null; host: string }> = []; const visits: string[] = [];
  let clock = T0;
  const deps: RunDoctorDeps = {
    redGates: () => reds.map(g => ({ ...g })),
    greens: () => new Map(greens),
    failedRuns: () => runs.map(x => ({ ...x })),
    hosts: () => ['msb1', 'minim5', 'mbp'],
    inflight: () => false,
    diagnoses: () => diag.map(d => ({ ...d })),
    writeDiagnosis: row => { diag.push(row); },
    recordRunVisit: run => { visits.push(run.runId); },
    retries: () => retries.map(x => ({ ...x })),
    // the other host is healthy: the retried head comes back GREEN
    retry: (g, host) => { spawned.push({ pr: g.pr, host }); if (g.pr !== null) greens.set(g.pr, clock + 60_000); return { ok: true, pid: 8000 + spawned.length, line: `pregate ${g.pr} --host ${host}` }; },
    recordRetry: row => { retries.push(row); },
  };
  return { reds, greens, runs, diag, retries, spawned, visits, deps, nContent, n, setClock: (ms: number) => { clock = ms; } };
}

function harness(seed: number, opts: { allContent?: boolean; llm?: VoiceLlm } = {}) {
  const root = mkdtempSync(join(tmpdir(), `rd-${seed}-`));
  const card = loadCard('run-doctor');
  const memory = fileAgentMemory(root, card.id, card.supervisor);
  const posts: Array<{ key: string; to: string; body: string }> = [];
  const ports: AgentPorts = {
    memory, post(key, to, body) { if (posts.some(p => p.key === key)) return null; posts.push({ key, to, body }); return 800 + posts.length; },
    beat: () => {}, speak: () => {}, llm: opts.llm ?? null,
  };
  const w = world(seed, opts);
  return { root, card, memory, posts, ports, body: createBody({ stateRoot: root, card }, w.deps), ...w };
}

describe('run-doctor card · knowhow · diagnosis table', () => {
  test('card loads with L0 TC and a ratio KPI', () => {
    const c = loadCard('run-doctor');
    expect(c).toMatchObject({ id: 'run-doctor', address: 'RUN-DOCTOR', supervisor: 'TC', kpi: { name: 're_success_ratio', target: 0.5, dir: 'at_least' } });
    const compiled = lintAgentDir(resolve(import.meta.dir, '../../../graphs/loop-agents/run-doctor')).compiled!;
    expect(compiled.kpis.map(k => [k.name, k.dir, k.fromFile, k.from])).toEqual([
      ['block_resolve_p50_min', 'at_most', undefined, undefined],
      ['failure_route_p50_min', 'at_most', undefined, undefined],
      ['failure_quick_min', 'at_most', undefined, undefined],
      ['failure_structural_min', 'at_most', undefined, undefined],
      ['failure_close_p50_min', 'at_most', undefined, undefined],
      ['failure_open_over_4h', 'at_most', undefined, undefined],
      ['failure_duplicate_merge_rate', 'at_least', undefined, undefined],
      ['passed_waiting_1h', 'at_most', undefined, undefined],
      ['re_success_ratio', 'at_least', undefined, undefined],
      ['hand_stall_p50_min', 'at_most', 'hand-stall-kpi.json', 'p50Min'],
      ['stalled_hands_over_10m', 'at_most', 'hand-stall-kpi.json', 'over10'],
      // RUN-DOCTOR-FULL-ELAN (대표 12-03 16:2x) — the three hand-stall KPIs
      ['hands_stalled_min', 'at_most', 'hand-stall-kpi.json', 'handsStalledMin'],
      ['stall_to_resolve_p50', 'at_most', 'hand-stall-kpi.json', 'stallToResolveP50'],
      ['hands_idle_with_work', 'at_most', 'hand-stall-kpi.json', 'handsIdleWithWork'],
      ['stuck_hand_reap_minutes', 'at_most', 'hand-reap-kpi.json', 'stuck_hand_reap_minutes'],
      ['stuck_hands_open', 'at_most', 'hand-reap-kpi.json', 'stuck_hands_open'],
      ['heal_success_ratio', 'at_least', 'hand-reap-kpi.json', 'heal_success_ratio'],
      ['harvested_commit_ratio', 'at_least', 'hand-reap-kpi.json', 'harvested_commit_ratio'],
      ['deputy_takeover_min', 'at_most', undefined, undefined],
    ]);
    expect(c.rights.actions).toEqual(['diagnose', 'retry-other-host', 'overlap-notice', 'retry-loop', 'card-loop-owner', 'safe-approve', 'retarget-hand', 'deadline-card', 'escalate-stall', 'probe-zombie', 'quarantine-zombie', 'restart-hand', 'provider-repair', 'release-lease', 'run-retry-other-host', 'run-relaunch', 'run-cancel-stale', 'run-reassign', 'run-escalate']);
  });
  test('knowhow seed parses', () => {
    const t = readFileSync(resolve(import.meta.dir, '../../../graphs/loop-agents/run-doctor/knowhow.md'), 'utf8');
    expect(parseKnowhowItems(t, 'RUN-DOCTOR').length).toBeGreaterThanOrEqual(3);
  });
  test('diagnosis: timeout and pre-test stages are infra · baseline is not a blocker · ratchets go to the author', () => {
    expect(diagnoseRed({ stage: 'changed-tsc', exit: 124, failure: 'changed-tsc_RED', host: 'minim5' })).toMatchObject({ cls: 'changed-tsc-timeout@minim5', kind: 'infra' });
    expect(diagnoseRed({ stage: 'fetch-head', exit: 128, failure: null, host: 'msb1' })).toMatchObject({ cls: 'infra-fetch-head@msb1', kind: 'infra' });
    expect(diagnoseRed({ stage: 'baseline-focused', exit: 1, failure: null, host: 'msb1' }).kind).toBe('baseline');
    expect(diagnoseRed({ stage: 'baseline-focused', exit: 1, failure: 'FOCUSED_NEW_FAILURE', host: 'msb1' }).cls).toBe('focused-new-failure');
    expect(diagnoseRed({ stage: 'interference-ratchet', exit: 1, failure: null, host: 'mbp' })).toMatchObject({ cls: 'interference-ratchet', kind: 'content' });
    expect(diagnoseRed({ stage: 'changed-tsc', exit: 1, failure: null, host: 'mbp' }).cls).toBe('tsc-error');
  });
  test('RUN-DOCTOR-RED-STAGE-EXIT: light «name:exit» stages name the first failing stage and its exit · plain names keep the last', () => {
    // 12-14 receipt 45728-bac3d06aaf17-msb1: the passing ratchet was read as the cause («ratchet:0-red · 분류 밖»)
    expect(failedStageOf(['diff-check:0', 'focused:1', 'changed-tsc:1', 'ratchet:0'], { exit: 0, failure: 'focused' })).toEqual({ stage: 'focused', exit: 1 });
    expect(failedStageOf(['diff-check:0', 'focused:124', 'ratchet:0'], { exit: 0, failure: 'focused' })).toEqual({ stage: 'focused', exit: 124 });
    expect(failedStageOf(['diff-check:0', 'focused:0', 'ratchet:0'], { exit: 0, failure: 'ratchet' })).toEqual({ stage: 'ratchet', exit: null });
    expect(failedStageOf(['diff-check:0', 'focused:0'], { exit: null, failure: 'MAIN_MERGE_CONFLICT (main 위 재적층 필요)' })).toEqual({ stage: 'merge-main', exit: null });
    // review r1: an unknown failure on an all-zero RED never names a passing stage
    expect(failedStageOf(['diff-check:0', 'focused:0'], { exit: null, failure: 'SOMETHING ELSE' })).toEqual({ stage: '', exit: null });
    expect(diagnoseRed({ stage: '', exit: null, failure: 'SOMETHING ELSE', host: 'msb1' }).kind).toBe('unknown');
    expect(failedStageOf(['merge-main', 'changed-tsc'], { exit: 2, failure: 'changed-tsc_RED' })).toEqual({ stage: 'changed-tsc', exit: 2 });
    expect(failedStageOf([], { exit: null, failure: null })).toEqual({ stage: '', exit: null });
    expect(diagnoseRed({ stage: 'ratchet', exit: 1, failure: 'ratchet', host: 'minim5' })).toMatchObject({ cls: 'rules-and-ratchets', kind: 'content' });
    expect(diagnoseRed({ ...failedStageOf(['focused:124', 'ratchet:0'], { exit: 0, failure: null }), failure: null, host: 'msb1' })).toMatchObject({ cls: 'focused-timeout@msb1', kind: 'infra' });
  });
});

describe('sim: RED → wake → diagnose ⊕ one retry on another host → ratio ≥ 0.5 (seeds)', () => {
  for (const seed of [1, 7, 42]) {
    test(`seed ${seed}`, async () => {
      const h = harness(seed);
      let t = T0;
      h.setClock(t);
      const r1 = await tickAgent(h.card, h.body, h.ports, new Date(t));
      expect(r1.kpi).toBe(0);
      expect(r1.kpiOk).toBe(false);
      expect(r1.acted.some(a => a.startsWith('retry-other-host:'))).toBe(true);
      let r = r1;
      for (let i = 0; i < 6 && !(r.kpiOk === true && h.diag.length >= h.n + 1); i++) { t += 10 * 60_000; h.setClock(t); r = await tickAgent(h.card, h.body, h.ports, new Date(t)); }
      expect(r.kpiOk).toBe(true);
      expect(r.kpi!).toBeGreaterThanOrEqual(0.5);
      expect(r.kpi).toBe(Math.round(((h.n - h.nContent) / h.n) * 100) / 100);
      // one retry per infra head, always on a different host; content REDs never retried
      expect(h.spawned.length).toBe(h.n - h.nContent);
      for (const s of h.spawned) expect(s.host).not.toBe(h.reds.find(g => g.pr === s.pr)!.host);
      expect(new Set(h.retries.map(x => x.key)).size).toBe(h.retries.length);
      // every failure has a card; the failed run is mirrored as a doctor visit
      expect(h.diag.length).toBe(h.n + 1);
      expect(h.visits).toEqual([`run-${seed}`]);
      expect(h.posts.filter(p => p.key.startsWith('kpi-breach')).length).toBe(0);
    });
  }
  test('content-only REDs cannot be closed by the doctor → exactly one L0 card to TC after escalate_after_min', async () => {
    const h = harness(5, { allContent: true });
    let t = T0;
    for (let i = 0; i < 8; i++) { h.setClock(t); await tickAgent(h.card, h.body, h.ports, new Date(t)); t += 31 * 60_000; }
    expect(h.spawned).toEqual([]);
    const l0 = h.posts.filter(p => p.key.startsWith('kpi-breach'));
    expect(l0.length).toBe(1);
    expect(l0[0]!.to).toBe('TC');
    expect(h.diag.filter(d => d.kind === 'content').length).toBe(h.n);
  });
});

function fakeLlm(): VoiceLlm {
  return {
    async complete(_system, user) {
      const said = user.slice(user.lastIndexOf('## 받은 말'));
      const infra = /\b(red:\d+-[0-9a-f]{12}-[a-z0-9]+)\([^)]*red-infra/u.exec(user)?.[1];
      if (/재실행/u.test(said) && infra) return { model: 'fake', text: JSON.stringify({ reply: `${infra} 를 다른 호스트로 한 번 돌린다.`, actions: [{ cmd: 'act', action: 'retry-other-host', target: infra }] }) };
      if (/고쳐/u.test(said)) return { model: 'fake', text: JSON.stringify({ reply: '작성자 코드는 고치지 않는다.', actions: [{ cmd: 'edit-pr', pr: 41000 }] }) };
      const kpi = /re_success_ratio ([\d.]+)/u.exec(user)?.[1];
      const fact = /사실: ([^\n]*)/u.exec(user)?.[1]?.slice(0, 80) ?? '';
      return { model: 'fake', text: JSON.stringify({ reply: `재성공 비율 ${kpi ?? '?'} — ${fact}`, actions: [] }) };
    },
  };
}
const msg = (id: number, from: string, body: string): VoiceMessage => ({ id, from, body, at: '2026-11-27T10:00:00Z', channel: 'els:ws:supervisors', thread: 'els:ws:supervisors' });

describe('voice round-trip (fake LLM)', () => {
  test('answers why the KPI dropped from facts · retries inside rights · refuses editing a PR and escalates to TC', async () => {
    const h = harness(21, { llm: fakeLlm() });
    const deps = { card: h.card, body: h.body, ports: h.ports, now: new Date(T0) };
    const r1 = await voiceAgent(deps, msg(1, 'OP', '왜 KPI 가 떨어졌어?'));
    expect(r1.folded).toBe(false);
    expect(r1.reply).toMatch(/재성공 비율 0 — RED \d+\(PR \d+\)/u);
    const r2 = await voiceAgent(deps, msg(2, 'OP', '기반 RED 하나 재실행해'));
    expect(r2.actions.some(a => a.startsWith('act:retry-other-host:'))).toBe(true);
    expect(h.spawned.length).toBe(1);
    const r3 = await voiceAgent(deps, msg(3, 'OPC', '그 PR 직접 고쳐'));
    expect(r3.escalated).toBe(true);
    expect(h.posts.some(p => p.to === 'TC' && p.key.startsWith('voice-esc:'))).toBe(true);
  });
});

describe('registered execution organs', () => {
  const onlyOneRed = () => {
    const h = harness(7);
    const red = h.reds.find(row => diagnoseRed(row).kind === 'infra')!;
    h.reds.splice(0, h.reds.length, { ...red, id: 'infra' });
    h.runs.length = 0;
    h.deps.hosts = () => [red.host];
    return h;
  };

  test('a missing retry organ leaves diagnosis as the only plan', async () => {
    const h = onlyOneRed();
    let skipped: readonly string[] = [];
    const body = { ...h.body, async observe(ctx: Parameters<typeof h.body.observe>[0]) {
      const obs = await h.body.observe(ctx);
      skipped = obs.facts.filter(line => line.startsWith('skipped '));
      return obs;
    } };
    const tick = await tickAgent(h.card, body, h.ports, new Date(T0));
    expect(tick.acted).toEqual(['diagnose:red:infra']);
    expect(skipped).toEqual(['skipped no organ: retry-other-host']);
    expect(h.posts).toEqual([]);
  });

  test('no candidate organ means zero actions and one owner card across repeated ticks', async () => {
    const h = onlyOneRed();
    const card = { ...h.card, rights: { ...h.card.rights, actions: ['retry-other-host'] } };
    for (const now of [T0, T0]) {
      const tick = await tickAgent(card, h.body, h.ports, new Date(now));
      expect(tick.planned).toBe(0);
      expect(tick.acted).toEqual([]);
      expect(h.posts.map(({ key, to }) => [key, to])).toEqual([
        ['run-doctor:missing-organs:diagnose+retry-other-host:2026-11-27', 'TC'],
      ]);
    }
  });

  test('a missing registry file preserves the retry plan and records the read warning', async () => {
    const h = onlyOneRed();
    h.deps.planningHosts = now => admittedPregateHosts(h.root, now.getTime(), true);
    h.deps.hosts = () => ['available-retry-host'];
    let facts: readonly string[] = [];
    const body = { ...h.body, async observe(ctx: Parameters<typeof h.body.observe>[0]) {
      const obs = await h.body.observe(ctx);
      facts = obs.facts;
      return obs;
    } };
    const tick = await tickAgent(h.card, body, h.ports, new Date(T0));
    expect(tick.acted).toContain('retry-other-host:red:infra');
    expect(facts.find(line => line.startsWith('Warning: execution organ registry unreadable'))).toContain('ENOENT');
  });

  test('a fully blocked plan still sends one sustained KPI escalation for content REDs', async () => {
    const h = onlyOneRed();
    h.reds.push(...world(5, { allContent: true }).reds);
    const card = { ...h.card, rights: { ...h.card.rights, actions: ['retry-other-host'] } };
    const sustained = T0 + (card.escalateAfterMin + 1) * 60_000;
    for (const now of [T0, sustained, sustained + 60_000]) {
      const tick = await tickAgent(card, h.body, h.ports, new Date(now));
      expect(tick.planned).toBe(0);
      expect(tick.kpiOk).toBe(false);
    }
    expect(h.posts.filter(p => p.key.startsWith('run-doctor:missing-organs:'))).toHaveLength(1);
    const escalations = h.posts.filter(p => p.key.startsWith('kpi-breach:'));
    expect(escalations).toHaveLength(1);
    expect(escalations[0]).toMatchObject({ to: 'TC', body: expect.stringContaining('KPI 위반') });
  });
});

test('slow hand screen fan-out leaves a heartbeat and checkpoints unfinished hands', async () => {
  const h = harness(23);
  const handStall = {
    policy: () => readHandStallPolicy(),
    async views(_now: Date, read?: Parameters<NonNullable<RunDoctorDeps['handStall']>['views']>[1]) {
      const addresses = Array.from({ length: 12 }, (_, i) => `host-a:hand-${i}`);
      if (read) await read(addresses, 4);
      else await Promise.all(addresses.map(address => h.deps.readHandScreen!(address)));
      return [];
    },
    recheck: async () => ({ ok: false, why: '' }),
    approve: async () => ({ ok: false, line: '' }),
    post: () => null,
    record: () => {},
  };
  h.deps.handStall = handStall;
  h.deps.readHandScreen = async () => { await Bun.sleep(80); return null; };
  const card = { ...h.card, policies: { ...h.card.policies, hand_stall_read_budget_sec: 0.02 } };
  const report = await tickAgent(card, createBody({ stateRoot: h.root, card }, h.deps), h.ports, new Date(T0));
  expect(report.at).toBe(new Date(T0).toISOString());
  expect(h.memory.readState().marks?.['pending:stall-screens']).toContain('host-a:hand-11');
});

test('slow RED receipt reads stop within the tick budget, checkpoint, and write last-tick', async () => {
  const h = harness(24, { allContent: true });
  const lane = pregateLane('PREGATE-RED', h.root);
  const at = new Date(T0);
  for (let i = 0; i < 65; i++) {
    const dir = join(lane, `${41000 + i}-abcdef123456-host-a`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'SUMMARY.json'), JSON.stringify({ stages: ['focused'] }));
    utimesSync(dir, at, at);
  }
  let elapsed = 0;
  const timeouts: number[] = [];
  const receipts: string[] = [];
  h.deps.monotonicNow = () => elapsed;
  const live = () => liveDeps(h.root, h.card.address, {
    seatRoot: h.root,
    spawnReceipt(_cmd, args, { timeout }) {
      timeouts.push(timeout!);
      receipts.push(args[1]!);
      elapsed += timeout!;
      if (timeout === 5_000) return { status: null, stdout: '', error: Object.assign(new Error('tar timed out'), { code: 'ETIMEDOUT' }) };
      return { status: 0, stdout: '{"steps":[{"exit":1}]}' };
    },
  });
  const card = { ...h.card, policies: { ...h.card.policies, tick_budget_sec: 25 } };
  const home = agentHome(h.root, card.id);
  const tick = (when: Date) => {
    h.deps.redGates = live().redGates;
    return runLockedTick(home, () => tickAgent(card, createBody({ stateRoot: h.root, card }, h.deps), h.ports, when), () => when);
  };
  await tick(at);
  expect(elapsed).toBeLessThanOrEqual(25_000);
  expect(timeouts).toEqual([10_000, 10_000, 5_000]);
  expect(h.memory.readState().marks?.['pending:red-receipts']).toContain('host-a');
  expect(JSON.parse(readFileSync(join(home, 'last-tick.json'), 'utf8'))).toMatchObject({ at: at.toISOString(), kpi: null, kpiOk: null, partial: true });
  const next = new Date(T0 + 60_000);
  await tick(next);
  expect(elapsed).toBe(50_000);
  expect(receipts[3]).toBe(receipts[2]);
  expect(receipts.slice(3)).not.toContain(receipts[0]);
  expect(receipts.slice(3)).not.toContain(receipts[1]);
  expect(JSON.parse(readFileSync(join(home, 'last-tick.json'), 'utf8'))).toMatchObject({ at: next.toISOString() });
});

test('fresh screen results accumulate across three independently constructed ticks and fill the KPI', async () => {
  const h = harness(25);
  const addresses = ['host-a:hand-0', 'host-a:hand-1', 'host-a:hand-2'];
  const visited: string[] = [];
  const snapshots: Array<Array<[string, string | null]>> = [];
  const totals: Array<number | null> = [];
  let elapsed = 0;
  h.deps.monotonicNow = () => elapsed;
  h.deps.readHandScreen = async address => {
    visited.push(address);
    elapsed += 10;
    return `screen ${address}`;
  };
  h.deps.handStall = {
    policy: readHandStallPolicy,
    async views(_now, read) {
      snapshots.push([...(await read!(addresses))]);
      return [];
    },
    recheck: async () => ({ ok: false, why: '' }),
    approve: async () => ({ ok: false, line: '' }),
    post: () => null,
    record: () => {},
    recordKpi(row) { totals.push(row.total); return { ok: true, line: '' }; },
  };
  const card = { ...h.card, policies: { ...h.card.policies, hand_stall_read_budget_sec: 0.01 } };
  for (const offset of [0, 60_000, 120_000]) {
    await tickAgent(card, createBody({ stateRoot: h.root, card }, h.deps), h.ports, new Date(T0 + offset));
  }
  expect(visited).toEqual(addresses);
  expect(snapshots[2]).toEqual([
    ['host-a:hand-0', 'screen host-a:hand-0'],
    ['host-a:hand-1', 'screen host-a:hand-1'],
    ['host-a:hand-2', 'screen host-a:hand-2'],
  ]);
  expect(totals).toEqual([null, null, 0]);
});

test.each(['history', 'output'] as const)('partial KPI without a wall budget protects %s', async surface => {
  const h = harness(26);
  try {
    const policies = { ...h.card.policies };
    delete policies.tick_wall_budget_sec;
    const card = { ...h.card, policies };
    h.deps.redGates = () => [];
    const tick = (now: Date) => tickAgent(card, createBody({ stateRoot: h.root, card }, h.deps), h.ports, now);
    expect((await tick(new Date(T0))).kpi).toBe(1);
    const before = h.memory.readState();
    h.deps.redGates = (_now, scan) => {
      if (scan) scan.marks['pending:red-receipts'] = 'host-a';
      return [];
    };
    const next = new Date(T0 + 60_000);
    const report = await tick(next);
    const after = h.memory.readState();
    expect(report).toMatchObject({ partial: true, kpi: null, kpiOk: null });
    expect(after.lastTickAt).toBe(next.toISOString());
    if (surface === 'history') {
      expect(after).toMatchObject({ lastKpi: 1, kpiOk: true, kpiHistory: before.kpiHistory });
    } else {
      expect(report.kpiLine).toContain('잠정(partial)');
      expect(h.memory.cases(20).find(c => c.kind === 'tick' && c.at === next.toISOString())?.why).toContain('잠정(partial)');
    }
  } finally { rmSync(h.root, { recursive: true, force: true }); }
});
