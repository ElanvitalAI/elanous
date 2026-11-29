// SIM-WORLD supervisors · TRIGGER-ABSENT-BOUNDARY — the `absent` window edges that broke Prefect's proactive triggers
// (PrefectHQ/prefect#17685 «events outside `within` suppressed» · «after one fire later events are never caught»), on the REAL
// trigger registry (temp sqlite · real conditionStep · pred_memo persisted across a close/reopen = a restart). Only the outside is
// faked: the clock (including jumps), the ledgers / mtimes / JSON / mail time the probes read, and unreadable sources.
//   TRIG-ABS-NEVER-GRACE    a never-seen source waits out grace_min from its first watch (default = within) · a restart mid-grace
//                           keeps the watch start · a late registration starts its own
//   TRIG-ABS-RESTART        registry down across the boundary (gap ≤ within) → one fire at restart · reopen again → none ·
//                           down longer than within → the window restarts at resume (fires within later, once)
//   TRIG-ABS-REARM          occurrence → silence → fire · new occurrence → silence → fire again (new key) × 3
//   TRIG-ABS-BOUNDARY       exactly at within fires (inclusive) · a second-offset occurrence fires with latency in [within, within + tick)
//   TRIG-ABS-UNKNOWN        unreadable ledger · unparsable JSON · zone-less newest row → never a fire · one card after 3 unknown in a
//                           row, per episode
//   TRIG-ABS-TIME-MIX       mail ISO Z · file mtime · ledger +09:00 text · ledger epoch seconds = one instant → same fire minute
//   TRIG-ABS-GUARD-FLICKER  a guard flicker inside the window does not reset it · a boundary crossed while the guard is false fires on
//                           the first true tick, once
//   TRIG-ABS-CLOCK-JUMP     sleep/wake (+3 h) and NTP (−40 min) → no false fire · the window restarts at the jump
// Literal expectations (OPS-RULES 11) · LLM 0 · no ssh · no mail outside the universe.
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Database } from 'bun:sqlite';
import { parsePredicate, type ConditionProbes } from '../../../loops/trigger-conditions.js';
import { openTriggerRegistry, registerTrigger, tickTriggers, type TickEvent, type TriggerDecl, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const t0 = Date.parse('2026-11-29T00:00:00Z');
const minute = 60_000; // 출처: one minute in ms (scenario clock unit, not a bound)
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
const iso = (m: number) => new Date(t0 + m * minute).toISOString();

function world(ctx: SimWorldScenarioContext) {
  const stateRoot = join(ctx.universeRoot, 'state'); const seatState = join(ctx.universeRoot, 'seat-state');
  mkdirSync(seatState, { recursive: true });
  let db: Database = openTriggerRegistry(stateRoot);
  let clock = t0;
  const lines = new Map<string, string[]>(); const json = new Map<string, unknown>(); const mtimes = new Map<string, number>();
  const mail = new Map<string, number>(); const broken = new Set<string>();
  const runs: Array<{ graphId: string; minute: number; reason: string }> = []; const cards: string[] = []; const events: TickEvent[] = [];
  const path = (rel: string) => join(stateRoot, rel);
  const probes: ConditionProbes = {
    now: () => new Date(clock), watch: async () => null,
    mtimeMs: p => mtimes.get(p) ?? null, readJson: p => json.get(p),
    readLines: p => { if (broken.has(p)) throw new Error('EACCES: permission denied'); return lines.get(p) ?? []; },
    cells: async () => [], idleSeats: async () => [], landedCount: async () => 0, handsUpCount: async () => 0,
    publishedVersions: async () => [], installedVersion: async () => null, lastMailAt: async from => mail.get(from) ?? null,
  };
  const deps: TriggerTickDeps = {
    now: () => new Date(clock), vars: { seatState, stateRoot }, probes,
    runGraph: async (d, input, runId) => {
      runs.push({ graphId: d.graphId, minute: (clock - t0) / minute, reason: input.reason ?? '' });
      const goal = d.goal.path.replaceAll('{stateRoot}', stateRoot);
      mkdirSync(join(goal, '..'), { recursive: true });
      appendFileSync(goal, `${JSON.stringify({ window: input.window })}\n`);
      return { status: 'done', runId };
    },
    postCard: async (owner, body) => { cards.push(`${owner}|${body}`); return `card-${cards.length}`; },
    scheduleAction: async () => {},
  };
  const row = (p: string, value: Record<string, unknown>) => lines.set(path(p), [...(lines.get(path(p)) ?? []), JSON.stringify(value)]);
  const register = (d: TriggerDecl, m = 0) => registerTrigger(db, d, { now: new Date(t0 + m * minute) });
  /** Tick every 2 min (the registry tick) over [from, to]; `step(m)` changes the outside first. The clock may jump. */
  const run = async (from: number, to: number, step: (m: number) => void = () => {}) => {
    for (let m = from; m <= to; m += 2) { step(m); clock = t0 + m * minute; events.push(...await tickTriggers(db, deps)); }
  };
  /** A restart: the registry process (and its probes) go away; only the sqlite file stays. */
  const reopen = () => { db.close(); db = openTriggerRegistry(stateRoot); };
  const at = (graphId: string) => runs.filter(r => r.graphId === graphId).map(r => r.minute);
  const evidence = (graphId: string) => (db.query('SELECT last_evidence FROM graph_trigger_conditions WHERE graph_id = ?').get(graphId) as { last_evidence: string | null } | null)?.last_evidence ?? '';
  return { path, lines, json, mtimes, mail, broken, runs, cards, events, row, register, run, reopen, at, evidence, close: () => db.close() };
}

function decl(graphId: string, predicate: Record<string, unknown>): TriggerDecl {
  // 출처: TRIGGER-ABSENT-BOUNDARY sim policy literals (independent of the registry's DEFAULT_POLICY).
  return { graphId, file: 'graphs/triggers/sim.yaml', owner: 'SIM-OWNER', condition: { predicate: parsePredicate({ kind: 'absent', ...predicate }), cooldownMin: 0, onMaxWait: 'fire' },
    goal: { kind: 'ledger-line', path: '{stateRoot}/receipts.jsonl', contains: '"window":"{window}"' },
    goalDeadlineMin: 5, maxAttempts: 2, backoffSec: [60], cutoverAfter: 2, staleAfterMin: 30 };
}

async function neverGrace(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = world(ctx);
  try {
    const g = 'sim-never-grace'; const d = 'sim-never-default'; const late = 'sim-never-late';
    w.register(decl(g, { name: 'g', source: { ledger: '{stateRoot}/never-a.jsonl' }, within_min: 30, grace_min: 45 }));
    w.register(decl(d, { name: 'd', source: { ledger: '{stateRoot}/never-b.jsonl' }, within_min: 30 }));
    const restartAt = 10 + 2 * Math.floor(ctx.random() * 10); // a restart somewhere in 10–28: the watch start survives it
    await w.run(0, restartAt);
    w.reopen();
    await w.run(restartAt + 2, 44);
    const mid = w.evidence(g);
    await w.run(46, 48);
    w.register(decl(late, { name: 'l', source: { ledger: '{stateRoot}/never-c.jsonl' }, within_min: 30 }), 50);
    await w.run(50, 90);
    ctx.recorder.event('trig-abs:never', { restartAt, runs: w.runs });
    if (mid !== 'absent g: never seen (watching since 2026-11-29T00:00:00.000Z · grace 45m)') return fail('never-evidence', mid);
    if (JSON.stringify([w.at(g), w.at(d), w.at(late)]) !== '[[46],[30],[80]]') return fail('never-edges', [w.at(g), w.at(d), w.at(late)]);
    return { ok: true };
  } finally { w.close(); }
}

async function restart(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = world(ctx);
  try {
    const id = 'sim-restart';
    w.register(decl(id, { name: 'restart', source: { ledger: '{stateRoot}/r.jsonl' }, within_min: 30 }));
    w.row('r.jsonl', { at: iso(0) });
    const downFrom = 22 + 2 * Math.floor(ctx.random() * 2); // down across the 30-min boundary, back at 36 (gap ≤ within)
    await w.run(0, downFrom);
    w.reopen(); await w.run(36, 60);
    w.reopen(); await w.run(62, 80, m => { if (m === 70) w.row('r.jsonl', { at: iso(70) }); });
    w.reopen(); await w.run(150, 200); // down 80 → 150 (gap 70 > within): the window restarts at 150
    ctx.recorder.event('trig-abs:restart', { downFrom, runs: w.runs });
    if (JSON.stringify(w.at(id)) !== '[36,180]') return fail('restart-edges', w.at(id));
    const second = w.runs[1]!.reason;
    if (second !== 'condition: absent restart: last 2026-11-29T01:10:00.000Z (110m ago) · window 30m · window restarted 2026-11-29T02:30:00.000Z (evaluator gap)') return fail('restart-reason', second);
    return { ok: true };
  } finally { w.close(); }
}

async function rearm(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = world(ctx);
  try {
    const id = 'sim-rearm';
    w.register(decl(id, { name: 'rearm', source: { ledger: '{stateRoot}/e.jsonl', match: { kind: 'beat' } }, within_min: 30 }));
    w.row('e.jsonl', { kind: 'beat', at: iso(0) });
    const noise = 4 + 2 * Math.floor(ctx.random() * 50); // a non-matching row never re-arms
    await w.run(0, 140, m => {
      if (m === noise) w.row('e.jsonl', { kind: 'other', at: iso(m) });
      if (m === 40) w.row('e.jsonl', { kind: 'beat', at: iso(40) });
      if (m === 76) w.row('e.jsonl', { kind: 'beat', at: iso(75) });
    });
    ctx.recorder.event('trig-abs:rearm', { runs: w.runs });
    if (JSON.stringify(w.at(id)) !== '[30,70,106]') return fail('rearm-edges', w.at(id));
    return { ok: true };
  } finally { w.close(); }
}

async function boundary(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = world(ctx);
  try {
    const exact = 'sim-exact'; const offset = 'sim-offset';
    w.register(decl(exact, { name: 'exact', source: { file: '{stateRoot}/exact.txt' }, within_min: 30 }));
    w.register(decl(offset, { name: 'offset', source: { file: '{stateRoot}/offset.txt' }, within_min: 30 }));
    const sec = 1 + Math.floor(ctx.random() * 599); // the occurrence lands 1–599 s after t0 (not on a tick)
    w.mtimes.set(w.path('exact.txt'), t0); w.mtimes.set(w.path('offset.txt'), t0 + sec * 1000);
    await w.run(0, 60);
    const f = w.at(offset)[0] ?? -1;
    const latencyMs = (t0 + f * minute) - (t0 + sec * 1000);
    ctx.recorder.event('trig-abs:boundary', { sec, f, latencyMs });
    if (JSON.stringify(w.at(exact)) !== '[30]') return fail('boundary-inclusive', w.at(exact));
    if (w.at(offset).length !== 1 || latencyMs < 30 * minute || latencyMs >= 32 * minute) return fail('boundary-latency', { sec, f, latencyMs });
    return { ok: true };
  } finally { w.close(); }
}

async function unknown(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = world(ctx);
  try {
    const led = 'sim-unknown-ledger'; const js = 'sim-unknown-json'; const naive = 'sim-unknown-naive';
    w.register(decl(led, { name: 'led', source: { ledger: '{stateRoot}/u.jsonl' }, within_min: 30 }));
    w.register(decl(js, { name: 'js', source: { json: '{stateRoot}/u.json', field: 'lastOkAt' }, within_min: 30 }));
    w.register(decl(naive, { name: 'naive', source: { ledger: '{stateRoot}/n.jsonl' }, within_min: 30 }));
    w.broken.add(w.path('u.jsonl'));
    w.mtimes.set(w.path('u.json'), t0); // the file exists, but readJson cannot parse it (the fake returns undefined)
    w.row('n.jsonl', { at: iso(-60) }); w.row('n.jsonl', { at: '2026-11-29 00:00:00' }); // newest row has no zone
    const flap = 2 * Math.floor(ctx.random() * 3); // readable again at 20–24
    await w.run(0, 70, m => {
      if (m === 20 + flap) { w.broken.delete(w.path('u.jsonl')); w.row('u.jsonl', { at: iso(18) }); }
      if (m === 30 + flap) w.broken.add(w.path('u.jsonl')); // unreadable again before the 30-min boundary of the 18 row
    });
    const byGraph = [led, js, naive].map(g => w.cards.filter(c => c.startsWith(`SIM-OWNER|[graph-trigger unknown] ${g}:`)).length);
    ctx.recorder.event('trig-abs:unknown', { runs: w.runs, byGraph });
    if (w.runs.length) return fail('unknown-fired', w.runs);
    if (JSON.stringify(byGraph) !== '[2,1,1]') return fail('unknown-cards', { byGraph, cards: w.cards });
    const first = w.cards.find(c => c.startsWith(`SIM-OWNER|[graph-trigger unknown] ${led}:`)) ?? '';
    if (!first.startsWith('SIM-OWNER|[graph-trigger unknown] sim-unknown-ledger: absent led: source unreadable on 3 consecutive evaluations since 2026-11-29T00:00:00.000Z — EACCES: permission denied'))
      return fail('unknown-card-text', first);
    if (!w.evidence(naive).startsWith('absent naive: source unknown (newest matching row has at="2026-11-29 00:00:00" (no zone / not a time))')) return fail('naive-evidence', w.evidence(naive));
    return { ok: true };
  } finally { w.close(); }
}

async function timeMix(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = world(ctx);
  try {
    const ids = ['sim-mix-mail', 'sim-mix-file', 'sim-mix-offset', 'sim-mix-seconds'];
    w.register(decl(ids[0]!, { name: 'mix', source: { mail: { from: 'sim-seat' } }, within_min: 30 }));
    w.register(decl(ids[1]!, { name: 'mix', source: { file: '{stateRoot}/m.txt' }, within_min: 30 }));
    w.register(decl(ids[2]!, { name: 'mix', source: { ledger: '{stateRoot}/off.jsonl' }, within_min: 30 }));
    w.register(decl(ids[3]!, { name: 'mix', source: { ledger: '{stateRoot}/sec.jsonl', at_field: 'ts' }, within_min: 30 }));
    w.mail.set('SIM-SEAT', Date.parse('2026-11-29T00:00:00Z')); // msg createdAt (UTC ISO)
    w.mtimes.set(w.path('m.txt'), t0); // filesystem mtime (epoch ms)
    w.row('off.jsonl', { at: '2026-11-29T09:00:00+09:00' }); // a KST ledger string
    w.row('sec.jsonl', { ts: t0 / 1000 }); // epoch seconds
    await w.run(0, 40 + 2 * Math.floor(ctx.random() * 5));
    const fires = ids.map(id => w.at(id));
    const reasons = [...new Set(w.runs.map(r => r.reason))];
    ctx.recorder.event('trig-abs:time-mix', { fires });
    if (JSON.stringify(fires) !== '[[30],[30],[30],[30]]') return fail('mix-edges', fires);
    if (JSON.stringify(reasons) !== JSON.stringify(['condition: absent mix: last 2026-11-29T00:00:00.000Z (30m ago) · window 30m'])) return fail('mix-reason', reasons);
    return { ok: true };
  } finally { w.close(); }
}

async function guardFlicker(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = world(ctx);
  try {
    const id = 'sim-flicker';
    w.register(decl(id, { name: 'flicker', source: { ledger: '{stateRoot}/f.jsonl' }, within_min: 30, while: { quantity: { json: '{stateRoot}/g.json', field: 'ready' }, at_least: 1 } }));
    w.row('f.jsonl', { at: iso(0) });
    const blip = 10 + 2 * Math.floor(ctx.random() * 3); // a short false inside the first window
    await w.run(0, 100, m => {
      const off = (m >= blip && m <= blip + 4) || (m >= 68 && m <= 74);
      w.json.set(w.path('g.json'), { ready: off ? 0 : 2 });
      if (m === 40) w.row('f.jsonl', { at: iso(40) });
    });
    ctx.recorder.event('trig-abs:flicker', { blip, runs: w.runs });
    if (JSON.stringify(w.at(id)) !== '[30,76]') return fail('flicker-edges', w.at(id));
    if (w.runs[1]!.reason !== 'condition: absent flicker: last 2026-11-29T00:40:00.000Z (36m ago) · window 30m') return fail('flicker-reason', w.runs[1]!.reason);
    return { ok: true };
  } finally { w.close(); }
}

async function clockJump(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = world(ctx);
  try {
    const id = 'sim-jump';
    w.register(decl(id, { name: 'jump', source: { ledger: '{stateRoot}/j.jsonl' }, within_min: 30 }));
    w.row('j.jsonl', { at: iso(0) });
    await w.run(0, 10 + 2 * Math.floor(ctx.random() * 3)); // awake 0–14
    await w.run(190, 228); // slept 3 h: the first tick after waking must not fire
    const afterWake = w.at(id).length;
    await w.run(230, 240, m => { if (m === 230) w.row('j.jsonl', { at: iso(230) }); });
    await w.run(200, 270); // NTP set the clock back 40 min: the 230 row is «in the future» = just seen
    ctx.recorder.event('trig-abs:clock-jump', { runs: w.runs });
    if (JSON.stringify(w.at(id)) !== '[220,260]') return fail('jump-edges', w.at(id));
    if (afterWake !== 1 || w.runs[0]!.reason !== 'condition: absent jump: last 2026-11-29T00:00:00.000Z (220m ago) · window 30m · window restarted 2026-11-29T03:10:00.000Z (evaluator gap)')
      return fail('jump-reason', w.runs[0]?.reason ?? '-');
    return { ok: true };
  } finally { w.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'TRIG-ABS-NEVER-GRACE', title: 'absent never-seen: waits grace_min from the first watch (default within) · restart mid-grace keeps the watch start · late registration starts its own', run: neverGrace },
  { id: 'TRIG-ABS-RESTART', title: 'absent across restarts: boundary crossed while down (gap ≤ within) → one fire at restart · reopen again → none · down > within → window restarts at resume, fires once', run: restart },
  { id: 'TRIG-ABS-REARM', title: 'absent re-arm: occurrence → silence → fire, three times with three keys · non-matching rows never re-arm', run: rearm },
  { id: 'TRIG-ABS-BOUNDARY', title: 'absent boundary: exactly within fires (inclusive) · off-tick occurrence fires with latency in [within, within + one 2-min tick)', run: boundary },
  { id: 'TRIG-ABS-UNKNOWN', title: 'absent unknown ≠ absent: unreadable ledger · unparsable JSON · zone-less newest row → no fire · one card per 3-in-a-row unknown episode', run: unknown },
  { id: 'TRIG-ABS-TIME-MIX', title: 'absent time sources: mail ISO Z · file mtime · ledger +09:00 · ledger epoch seconds normalise to one instant → same fire minute and evidence', run: timeMix },
  { id: 'TRIG-ABS-GUARD-FLICKER', title: 'absent guard: a flicker inside the window never resets it · a boundary crossed while false fires on the first true tick, once', run: guardFlicker },
  { id: 'TRIG-ABS-CLOCK-JUMP', title: 'absent clock jumps: sleep/wake +3 h and NTP −40 min → no false fire · the window restarts at the jump', run: clockJump },
];
