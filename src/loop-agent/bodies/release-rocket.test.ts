import { describe, expect, test } from 'bun:test';
import { withPolicies } from '../policy-context.js';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseKnowhowItems } from '../../seat-loop/seat-knowhow.js';
import { loadCard } from '../card.js';
import { fileAgentMemory } from '../memory.js';
import { tickAgent, voiceAgent, type AgentPorts, type VoiceLlm, type VoiceMessage } from '../runtime.js';
import { createBody, defaultClock, milestones, type Clock, type ReleaseRocketDeps, type ReleaseView, type RunView, type YellowCell } from './release-rocket.js';
import { cutDueOf, rehearsalDueOf, type CutDue } from '../../release-loop/release-graph-knob.js';

function rng(seed: number): () => number { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; }; }
// 22:00 / 04:00 / 06:00 KST written in UTC.
const CLOCK: Clock = { rehearsalAt: '2026-11-27T13:00:00.000Z', cutAt: '2026-11-27T19:00:00.000Z', publishAt: '2026-11-27T21:00:00.000Z' };
const at = (iso: string, plusMin: number) => new Date(Date.parse(iso) + plusMin * 60_000);
const NONE: RunView = { exists: false, done: false, hardStop: null, steps: {} };

// Seeded release world: yellow cells (some critical) · a rehearsal that nobody started · the cut done at cut time by the
// release graph (or never, `stuckCut`).
function world(seed: number, opts: { stuckCut?: boolean; rehearsalDone?: boolean; failStart?: boolean } = {}) {
  const r = rng(seed);
  const yellow: YellowCell[] = [];
  const n = 3 + Math.floor(r() * 5);
  for (let i = 0; i < n; i++) { const crit = r() < 0.3; yellow.push({ id: `C-${seed}-${i}`, critical: crit, why: crit ? 'P0' : 'P2' }); }
  if (!yellow.some(c => !c.critical)) yellow.push({ id: `C-${seed}-x`, critical: false, why: 'P2' });
  const state = { rehearsal: opts.rehearsalDone ? { exists: true, done: true, hardStop: null, steps: {} } as RunView : NONE, run: NONE, published: false };
  const mails: Array<{ key: string; to: string; body: string }> = [];
  const started: string[] = []; const archived: string[] = [];
  let now = new Date(CLOCK.rehearsalAt);
  const deps: ReleaseRocketDeps = {
    readRelease: (): ReleaseView => {
      // the release graph cuts at cut time (unless stuck) — a run with the cut step done
      if (!opts.stuckCut && now.getTime() >= Date.parse(CLOCK.cutAt) && !state.run.exists) state.run = { exists: true, done: false, hardStop: null, steps: { cut: 'done', publish: 'pending' } };
      return { version: '0.3.40', published: state.published, clock: CLOCK, clockSource: 'schedule', run: state.run, rehearsal: state.rehearsal, yellow };
    },
    startRehearsal: (v) => { if (opts.failStart) return { ok: false, line: 'createRehearsal: EACCES' }; started.push(v); state.rehearsal = { exists: true, done: false, hardStop: null, steps: { cut: 'would-run' } }; return { ok: true, line: `예행 런 ${v}-rehearsal 생성` }; },
    archiveRehearsal: (v) => { if (!state.rehearsal.exists) return null; archived.push(v); state.rehearsal = NONE; return `/tmp/release-graph/${v}-rehearsal#1`; },
    post: (key, to, body) => { if (mails.some(m => m.key === key)) return null; mails.push({ key, to, body }); return 700 + mails.length; },
  };
  return { yellow, state, mails, started, archived, deps, setNow: (d: Date) => { now = d; } };
}

function harness(seed: number, opts: { stuckCut?: boolean; rehearsalDone?: boolean; failStart?: boolean; llm?: VoiceLlm } = {}) {
  const root = mkdtempSync(join(tmpdir(), `rr-${seed}-`));
  const card = loadCard('release-rocket');
  const memory = fileAgentMemory(root, card.id, card.supervisor);
  const posts: Array<{ key: string; to: string; body: string }> = []; const spoken: string[] = [];
  const ports: AgentPorts = { memory, post(key, to, body) { if (posts.some(p => p.key === key)) return null; posts.push({ key, to, body }); return 900 + posts.length; },
    beat: () => {}, speak: l => { spoken.push(l); }, llm: opts.llm ?? null };
  const w = world(seed, opts);
  const body = createBody({ stateRoot: root, card }, w.deps);
  const tick = (d: Date) => { w.setNow(d); return tickAgent(card, body, ports, d); };
  return { root, card, memory, posts, spoken, ports, body, tick, ...w };
}

describe('release-rocket card', () => {
  test('card loads · address = id upper · knowhow parses', () => {
    const c = loadCard('release-rocket');
    expect(c).toMatchObject({ id: 'release-rocket', address: 'RELEASE-ROCKET', supervisor: 'OP', name: '발행 매니저', kpi: { name: 'late_milestones', dir: 'at_most', target: 0 } });
    expect(c.rights.actions).toEqual(['start-rehearsal', 'archive-rehearsal', 'start-cut-run', 'wake-after-cut', 'propose-waiver', 'kick-tick']);
    expect(c.rights.neverAuto).not.toContain('컷 실행');
    const kh = readFileSync(resolve(import.meta.dir, '../../../graphs/loop-agents/release-rocket/knowhow.md'), 'utf8');
    expect(parseKnowhowItems(kh, 'RELEASE-ROCKET').length).toBeGreaterThanOrEqual(3);
  });
  test('milestones: grace · default clock judges only the rehearsal', () => withPolicies(loadCard('release-rocket').policies, async () => {
    const v: ReleaseView = { version: '0.3.40', published: false, clock: CLOCK, clockSource: 'schedule', run: NONE, rehearsal: NONE, yellow: [] };
    expect(milestones(v, at(CLOCK.rehearsalAt, 10)).find(m => m.id === 'rehearsal')!.state).toBe('pending');
    expect(milestones(v, at(CLOCK.rehearsalAt, 16)).find(m => m.id === 'rehearsal')!.state).toBe('late');
    expect(milestones(v, at(CLOCK.cutAt, 16)).find(m => m.id === 'cut')!.why).toBe('발행 런 없음');
    expect(milestones({ ...v, clockSource: 'default' }, at(CLOCK.cutAt, 16)).map(m => m.id)).toEqual(['rehearsal']);
    const d = defaultClock(new Date(2026, 10, 27, 12, 0));
    expect(new Date(d.publishAt).getHours()).toBe(6); expect(new Date(d.cutAt).getHours()).toBe(4); expect(new Date(d.rehearsalAt).getHours()).toBe(22);
    expect(Date.parse(d.publishAt)).toBeGreaterThan(Date.parse(d.rehearsalAt));
  }));
});

describe('release-rocket sim: clock → wake → rehearsal / waiver proposal → KPI', () => {
  for (const seed of [1, 6, 13]) {
    test(`seed ${seed}`, async () => {
      const h = harness(seed);
      const r1 = await h.tick(at(CLOCK.rehearsalAt, 20)); // 22:20 — rehearsal due, not started
      expect(r1.kpi).toBe(1); expect(r1.breach).toBe('new');
      expect(r1.acted).toEqual(['start-rehearsal:0.3.40']);
      expect(h.started).toEqual(['0.3.40']);
      const r2 = await h.tick(at(CLOCK.rehearsalAt, 30));
      expect(r2.kpi).toBe(0); expect(r2.breach).toBe('recovered');
      expect(h.memory.cases(100).some(c => c.kind === 'act' && (c.extra as { undo?: string } | undefined)?.undo?.startsWith('archiveRehearsal 0.3.40'))).toBe(true);
      // 04:30 — cut done by the release graph · publish in 90 min → one waiver proposal to OP (mail only)
      const r3 = await h.tick(at(CLOCK.cutAt, 30));
      expect(r3.kpi).toBe(0);
      expect(r3.acted).toEqual(['propose-waiver:0.3.40']);
      const prop = h.mails.filter(m => m.key.startsWith('release-waiver:'));
      expect(prop.length).toBe(1); expect(prop[0]!.to).toBe('OP');
      for (const c of h.yellow) expect(prop[0]!.body.includes(c.id)).toBe(!c.critical);
      const r4 = await h.tick(at(CLOCK.cutAt, 45));
      expect(r4.acted).toEqual([]); // cooldown 60 min · no second proposal
      expect(h.posts.filter(p => p.key.startsWith('kpi-breach')).length).toBe(0);
    });
  }
  test('a late cut the body cannot close → exactly one L0 card to OP', async () => {
    const h = harness(3, { stuckCut: true, rehearsalDone: true });
    for (let m = 20; m <= 80; m += 10) await h.tick(at(CLOCK.cutAt, m));
    const l0 = h.posts.filter(p => p.key.startsWith('kpi-breach'));
    expect(l0.length).toBe(1); expect(l0[0]!.to).toBe('OP');
    expect(h.memory.cases(200).filter(c => c.kind === 'act' && c.subject.startsWith('start-rehearsal')).length).toBe(0);
  });
});

function fakeLlm(): VoiceLlm {
  return {
    async complete(_system, user) {
      const said = user.slice(user.lastIndexOf('## 받은 말'));
      if (/예행 열어/u.test(said)) return { model: 'fake', text: JSON.stringify({ reply: '0.3.40 예행을 연다.', actions: [{ cmd: 'act', action: 'start-rehearsal', target: '0.3.40' }] }) };
      if (/발행해/u.test(said)) return { model: 'fake', text: JSON.stringify({ reply: '발행은 내 권한이 아니다.', actions: [{ cmd: 'publish', version: '0.3.40' }] }) };
      const kpi = /late_milestones (\d+)/u.exec(user)?.[1];
      const late = /0\.3\.40:(\w+)\(milestone-late/u.exec(user)?.[1];
      return { model: 'fake', text: JSON.stringify({ reply: `늦은 이정표 ${kpi ?? '?'} — ${late ?? '없음'} 이 막고 있다.`, actions: [] }) };
    },
  };
}
const msg = (id: number, from: string, body: string): VoiceMessage => ({ id, from, body, at: CLOCK.rehearsalAt, channel: 'els:ws:supervisors', thread: 'els:ws:supervisors' });

describe('release-rocket voice (fake LLM)', () => {
  test('answers from facts · opens the rehearsal inside rights · refuses publish and escalates to OP', async () => {
    const h = harness(8, { llm: fakeLlm() });
    const now = at(CLOCK.rehearsalAt, 20); h.setNow(now);
    const deps = { card: h.card, body: h.body, ports: h.ports, now };
    const r1 = await voiceAgent(deps, msg(1, 'OP', '뭐가 막고 있어? 왜 KPI 가 떨어졌어?'));
    expect(r1.folded).toBe(false);
    expect(r1.reply).toContain('늦은 이정표 1 — rehearsal');
    const r2 = await voiceAgent(deps, msg(2, 'OP', '예행 열어'));
    expect(r2.actions).toContain('act:start-rehearsal:0.3.40');
    expect(h.started).toEqual(['0.3.40']);
    const r3 = await voiceAgent(deps, msg(3, 'OPC', '지금 발행해'));
    expect(r3.escalated).toBe(true);
    expect(h.posts.some(p => p.to === 'OP' && p.key.startsWith('voice-esc:'))).toBe(true);
  });
});

// ── RELEASE-CUT-TRIGGER-OWNER (대표 11-30 05:2x) ─────────────────────────────────────────────────────────────────────────
// 0.3.40 shape: knob on 0.3.39 (published) · 0.3.40 cut 04:00 KST · no run. Literal schedule rows (KST in UTC).
const ROWS = [
  { version: '0.3.39', rehearsalAt: '2026-11-28T13:00:00.000Z', cutAt: '2026-11-28T19:00:00.000Z', publishAt: '2026-11-28T21:00:00.000Z' },
  { version: '0.3.40', rehearsalAt: '2026-11-29T13:00:00.000Z', cutAt: '2026-11-29T19:00:00.000Z', publishAt: '2026-11-29T21:00:00.000Z' },
  { version: '0.4.1', rehearsalAt: '2026-11-30T13:00:00.000Z', cutAt: '2026-11-30T19:00:00.000Z', publishAt: '2026-11-30T21:00:00.000Z' },
];
describe('release-rocket cut owner: cutDueOf (pure)', () => {
  const base = { schedules: ROWS, hasRun: () => false, published: (v: string) => v === '0.3.39' };
  test('cut time passed · knob stale · no run → the cut version, with the schedule clock', () => {
    expect(cutDueOf({ ...base, now: new Date('2026-11-29T19:02:00.000Z'), graph: { mode: 'live', version: '0.3.39' } })).toEqual({
      version: '0.3.40', clock: { rehearsalAt: '2026-11-29T13:00:00.000Z', cutAt: '2026-11-29T19:00:00.000Z', publishAt: '2026-11-29T21:00:00.000Z' },
      graphVersion: '0.3.39', graphMode: 'live', hasRun: false, handCut: null });
  });
  test('before the cut · knob on it with a run · knob ahead (never back) · published → null', () => {
    expect(cutDueOf({ ...base, now: new Date('2026-11-29T18:59:00.000Z'), graph: { mode: 'live', version: '0.3.39' } })).toBe(null);
    expect(cutDueOf({ ...base, hasRun: v => v === '0.3.40', now: new Date('2026-11-29T19:30:00.000Z'), graph: { mode: 'live', version: '0.3.40' } })).toBe(null);
    expect(cutDueOf({ ...base, now: new Date('2026-11-29T19:30:00.000Z'), graph: { mode: 'live', version: '0.4.1' } })).toBe(null);
    expect(cutDueOf({ ...base, published: () => true, now: new Date('2026-11-30T19:30:00.000Z'), graph: { mode: 'live', version: '0.3.40' } })).toBe(null);
  });
  test('knob already on the version but no run → due (the run is opened) · a hand cut is named · two passed cuts → the newest', () => {
    expect(cutDueOf({ ...base, now: new Date('2026-11-29T19:30:00.000Z'), graph: { mode: 'live', version: '0.3.40' }, handCut: () => '692c858aaaaa' })?.handCut).toBe('692c858aaaaa');
    expect(cutDueOf({ ...base, published: () => false, now: new Date('2026-11-30T19:05:00.000Z'), graph: { mode: 'shadow', version: '0.3.39' } })?.version).toBe('0.4.1');
  });
});

function cutWorld(opts: { mode?: string; failStart?: boolean } = {}) {
  const st = { knob: '0.3.39', run: NONE as RunView, woken: false, wakes: 0, starts: [] as string[] };
  const due = (now: Date): CutDue | null => cutDueOf({ now, schedules: ROWS, graph: { mode: opts.mode ?? 'live', version: st.knob },
    hasRun: v => v === st.knob && st.run.exists, published: v => v === '0.3.39' });
  const deps: ReleaseRocketDeps = {
    readRelease: (now): ReleaseView => ({ version: st.knob, published: st.knob === '0.3.39', clock: st.knob === '0.3.40' ? { rehearsalAt: ROWS[1]!.rehearsalAt, cutAt: ROWS[1]!.cutAt, publishAt: ROWS[1]!.publishAt } : null,
      clockSource: st.knob === '0.3.40' ? 'schedule' : null, run: st.run, rehearsal: NONE, yellow: [], cutDue: due(now), cutWoken: st.woken }),
    startRehearsal: () => ({ ok: false, line: 'not in this world' }), archiveRehearsal: () => null, post: () => null,
    startCutRun: (v) => {
      if (opts.failStart) return { ok: false, line: 'config.json EACCES' };
      st.starts.push(v); const from = st.knob; st.knob = v; st.run = { exists: true, done: false, hardStop: null, steps: { cut: 'pending' }, rolledOver: false, createdBy: 'release-rocket' };
      return { ok: true, line: `컷 런 ${v} 열림`, from };
    },
    wakeAfterCut: (v) => { st.wakes++; st.woken = true; return { ok: true, line: `${v} wake` }; },
  };
  return { st, deps };
}
function cutHarness(seed: number, opts: { mode?: string; failStart?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), `rr-cut-${seed}-`));
  const card = loadCard('release-rocket');
  const memory = fileAgentMemory(root, card.id, card.supervisor);
  const posts: Array<{ key: string; to: string; body: string }> = [];
  const ports: AgentPorts = { memory, post(key, to, body) { if (posts.some(p => p.key === key)) return null; posts.push({ key, to, body }); return 900 + posts.length; }, beat: () => {}, speak: () => {}, llm: null };
  const w = cutWorld(opts);
  const body = createBody({ stateRoot: root, card }, w.deps);
  return { ...w, posts, memory, tick: (d: Date) => tickAgent(card, body, ports, d) };
}

describe('release-rocket cut owner: cut time → start-cut-run → cut done → one wake', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    test(`seed ${seed}`, async () => {
      const h = cutHarness(seed);
      const t0 = new Date(Date.parse('2026-11-29T19:00:00.000Z') + seed * 60_000); // 04:01…04:05 KST
      expect((await h.tick(new Date('2026-11-29T18:58:00.000Z'))).acted).toEqual([]); // 03:58 — not yet
      const r1 = await h.tick(t0);
      expect(r1.acted).toEqual(['start-cut-run:0.3.40']);
      expect(h.st.knob).toBe('0.3.40'); expect(h.st.starts).toEqual(['0.3.40']);
      expect(h.memory.cases(50).some(c => c.kind === 'act' && (c.extra as { undo?: string } | undefined)?.undo?.startsWith('release.graph.version 0.3.39 으로 되돌림'))).toBe(true);
      expect((await h.tick(new Date(t0.getTime() + 2 * 60_000))).acted).toEqual([]); // knob ⊕ run in place — nothing due
      // the graph cuts (or adopts a hand cut); rollover not yet → no wake
      h.st.run = { ...h.st.run, steps: { cut: 'done' }, rolledOver: false };
      expect((await h.tick(new Date(t0.getTime() + 4 * 60_000))).acted).toEqual([]);
      h.st.run = { ...h.st.run, rolledOver: true };
      expect((await h.tick(new Date(t0.getTime() + 6 * 60_000))).acted).toEqual(['wake-after-cut:0.3.40']);
      for (const m of [8, 10, 70, 130]) expect((await h.tick(new Date(t0.getTime() + m * 60_000))).acted).toEqual([]);
      expect(h.st.wakes).toBe(1); expect(h.st.starts).toEqual(['0.3.40']);
      expect(h.posts.filter(p => p.key.startsWith('kpi-breach')).length).toBe(0);
    });
  }
  test('a stale unpublished knob version with its own late rehearsal is superseded: only start-cut-run, no rehearsal for it', async () => {
    const h = cutHarness(13);
    // the knob version 0.3.39 is NOT published here and carries a clock (as in the 11-30 test universe 0.9.39)
    const read = h.deps.readRelease;
    const deps: ReleaseRocketDeps = { ...h.deps, readRelease: (now) => { const v = read(now)!; return v.version === '0.3.39' ? { ...v, published: false, clock: { rehearsalAt: ROWS[1]!.rehearsalAt, cutAt: ROWS[1]!.cutAt, publishAt: ROWS[1]!.publishAt }, clockSource: 'schedule' } : v; } };
    const root = mkdtempSync(join(tmpdir(), 'rr-cut-sup-'));
    const card = loadCard('release-rocket');
    const memory = fileAgentMemory(root, card.id, card.supervisor);
    const ports: AgentPorts = { memory, post: () => null, beat: () => {}, speak: () => {}, llm: null };
    const r = await tickAgent(card, createBody({ stateRoot: root, card }, deps), ports, new Date('2026-11-29T19:02:00.000Z'));
    expect(r.acted).toEqual(['start-cut-run:0.3.40']);
    expect(r.kpi).toBe(0);
  });
  test('mode shadow → no start (mode is the OP knob) · the stale-knob late cut counts and reaches OP once', async () => {
    const h = cutHarness(9, { mode: 'shadow' });
    const reports = [];
    for (let m = 1; m <= 80; m += 10) reports.push(await h.tick(new Date(Date.parse('2026-11-29T19:00:00.000Z') + m * 60_000)));
    expect(reports.flatMap(r => r.acted)).toEqual([]);
    expect(h.st.starts).toEqual([]);
    expect(reports[reports.length - 1]!.kpi).toBe(1);
    const l0 = h.posts.filter(p => p.key.startsWith('kpi-breach'));
    expect(l0.length).toBe(1); expect(l0[0]!.to).toBe('OP');
  });
  test('a failing start (config unwritable) is journaled as failed, not acted, and escalates once', async () => {
    const h = cutHarness(11, { failStart: true });
    for (let m = 1; m <= 80; m += 10) await h.tick(new Date(Date.parse('2026-11-29T19:00:00.000Z') + m * 60_000));
    expect(h.memory.cases(100).filter(c => c.kind === 'act-failed' && c.subject === 'start-cut-run:0.3.40').length).toBeGreaterThanOrEqual(1);
    expect(h.posts.filter(p => p.key.startsWith('kpi-breach')).length).toBe(1);
  });
});

// RELEASE-ROCKET-TICK-WATCHDOG (0.4.10 · 12-10): the countdown executor's tick starved behind LLM turns (74 min · 2 h 15 min) while
// the run was open; OP ran `release graph run --watch` by hand twice. The supervisor now reads the executor's heartbeat
// (last-tick.json age) and kicks one tick through the executor's own door — never a step, never a completion.
describe('release-rocket tick watchdog', () => {
  function tickWorld(tickAgeMin: number | null | undefined, run: RunView) {
    const root = mkdtempSync(join(tmpdir(), 'rr-tick-'));
    const card = loadCard('release-rocket');
    const memory = fileAgentMemory(root, card.id, card.supervisor);
    const kicks: string[] = [];
    const deps: ReleaseRocketDeps = {
      readRelease: (): ReleaseView => ({ version: '0.4.11', published: false, clock: CLOCK, clockSource: 'run', run, rehearsal: NONE, yellow: [], ...(tickAgeMin !== undefined ? { tickAgeMin } : {}) }),
      startRehearsal: () => ({ ok: false, line: 'unused' }), archiveRehearsal: () => null, post: () => null,
      kickTick: (v) => { kicks.push(v); return { ok: true, line: `tick ${v}` }; },
    };
    const ports: AgentPorts = { memory, post: () => null, beat: () => {}, speak: () => {}, llm: null };
    const body = createBody({ stateRoot: root, card }, deps);
    return { kicks, tick: (d: Date) => tickAgent(card, body, ports, d) };
  }
  const OPEN: RunView = { exists: true, done: false, hardStop: null, steps: { cut: 'done', prepare: 'running' } };
  const now = at(CLOCK.cutAt, 40);

  test('open run · last tick 74 min ago (the 0.4.10 gap) → one kick-tick through the executor door', async () => {
    const w = tickWorld(74, OPEN);
    const r = await w.tick(now);
    expect(r.acted).toContain('kick-tick:0.4.11');
    expect(w.kicks).toEqual(['0.4.11']);
  });

  test('fresh tick · finished run · no run · unmeasured heartbeat → never kicks', async () => {
    for (const [age, run] of [[2, OPEN], [74, { ...OPEN, done: true }], [74, NONE], [undefined, OPEN]] as Array<[number | undefined, RunView]>) {
      const w = tickWorld(age, run);
      const r = await w.tick(now);
      expect(r.acted.filter(a => a.startsWith('kick-tick'))).toEqual([]);
      expect(w.kicks).toEqual([]);
    }
  });

  test('threshold and wake cadence come from agent.yaml (tick_stale_min ≤ the clock wake)', () => {
    const yaml = readFileSync(resolve(import.meta.dir, '../../../graphs/loop-agents/release-rocket/agent.yaml'), 'utf8');
    const stale = Number(/tick_stale_min:\s*(\d+)/u.exec(yaml)?.[1]);
    const maxWait = Number(/max_wait_min:\s*(\d+)/u.exec(yaml)?.[1]);
    expect(stale).toBeGreaterThan(2); // > the 2-min cron: one missed window is not a stall
    expect(maxWait).toBeGreaterThanOrEqual(stale);
    expect(maxWait).toBeLessThanOrEqual(15);
  });
});

describe('release-rocket next rehearsal: rehearsalDueOf (pure) & waiting', () => {
  const ROWS = [
    { version: '0.4.27', rehearsalAt: '2026-12-23T13:00:00.000Z', cutAt: '2026-12-23T19:00:00.000Z', publishAt: '2026-12-23T21:00:00.000Z' },
    { version: '0.4.28', rehearsalAt: '2026-12-24T13:00:00.000Z', cutAt: '2026-12-24T19:00:00.000Z', publishAt: '2026-12-24T21:00:00.000Z' },
  ];
  const base = { schedules: ROWS, hasRun: () => false, hasRehearsal: () => false, published: (v: string) => v === '0.4.27' };

  test('before rehearsalAt · after cutAt · already rehearsed · published · invalid now → null', () => {
    expect(rehearsalDueOf({ ...base, now: new Date('2026-12-24T12:59:00.000Z') })).toBe(null);
    expect(rehearsalDueOf({ ...base, now: new Date('2026-12-24T19:00:00.000Z') })).toBe(null);
    expect(rehearsalDueOf({ ...base, hasRehearsal: v => v === '0.4.28', now: new Date('2026-12-24T13:05:00.000Z') })).toBe(null);
    expect(rehearsalDueOf({ ...base, published: () => true, now: new Date('2026-12-24T13:05:00.000Z') })).toBe(null);
    expect(rehearsalDueOf({ ...base, now: new Date('invalid') })).toBe(null);
  });

  test('at rehearsalAt → returns next version; otherRunning names active cut/publish', () => {
    expect(rehearsalDueOf({ ...base, now: new Date('2026-12-24T13:05:00.000Z') })).toEqual({
      version: '0.4.28',
      clock: { rehearsalAt: '2026-12-24T13:00:00.000Z', cutAt: '2026-12-24T19:00:00.000Z', publishAt: '2026-12-24T21:00:00.000Z' },
      blockedByRun: null,
    });
    expect(rehearsalDueOf({ ...base, now: new Date('2026-12-24T13:05:00.000Z'), otherRunning: () => '0.4.27' })?.blockedByRun).toBe('0.4.27');
  });

  test('when another version cut/publish is running, start-rehearsal waits; starts once when finished', async () => {
    const root = mkdtempSync(join(tmpdir(), 'rr-next-reh-'));
    const card = loadCard('release-rocket');
    const memory = fileAgentMemory(root, card.id, card.supervisor);
    let otherDone = false;
    let rehearsed = false;
    const started: string[] = [];
    const deps: ReleaseRocketDeps = {
      readRelease: (now): ReleaseView => ({
        version: '0.4.27',
        published: otherDone,
        clock: { rehearsalAt: ROWS[0]!.rehearsalAt, cutAt: ROWS[0]!.cutAt, publishAt: ROWS[0]!.publishAt },
        clockSource: 'run',
        run: { exists: true, done: otherDone, hardStop: null, steps: { cut: 'done', publish: otherDone ? 'done' : 'running' } },
        rehearsal: NONE,
        yellow: [],
        rehearsalDue: rehearsalDueOf({
          now, schedules: ROWS, hasRun: () => false, hasRehearsal: v => v === '0.4.28' && rehearsed,
          published: v => v === '0.4.27' && otherDone, otherRunning: () => otherDone ? null : '0.4.27',
        }),
      }),
      startRehearsal: (v) => { started.push(v); rehearsed = true; return { ok: true, line: `rehearsal ${v} created` }; },
      archiveRehearsal: () => null,
      post: () => null,
    };
    const ports: AgentPorts = { memory, post: () => null, beat: () => {}, speak: () => {}, llm: null };
    const body = createBody({ stateRoot: root, card }, deps);
    const t = new Date('2026-12-24T13:05:00.000Z');
    const rWait = await tickAgent(card, body, ports, t);
    expect(rWait.acted).toEqual([]);
    otherDone = true;
    const rGo = await tickAgent(card, body, ports, new Date(t.getTime() + 60_000));
    expect(rGo.acted).toEqual(['start-rehearsal:0.4.28']);
    const rSecond = await tickAgent(card, body, ports, new Date(t.getTime() + 120_000));
    expect(rSecond.acted).toEqual([]);
    expect(started).toEqual(['0.4.28']);
  });
});
