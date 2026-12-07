// SIM-WORLD supervisors · TRIGGER-PRED-ABSENCE-MISMATCH (SCHEDULE-TIME-MAP 11-29 · A absent ranks 14 retired units, B mismatch 12):
// the two new structured predicate kinds on the REAL trigger registry (temp sqlite · real conditionStep · real edge dedupe ·
// real cooldown · real goal check). Only the outside is faked: the clock, the ledgers/JSON/mtimes the probes read, the mail
// time, the els seat count and the git refs.
//   TRIG-ABSENT-LOOP-VOICE    no voice line in ws:supervisors for 60 min while the loop agent ticks → one wake per silence;
//                             other channels never count · the agent stopped (guard false) → silent · resumed → the old silence fires once
//   TRIG-ABSENT-LANDING       ready PRs > 0 and no landing in 30 min → once; refusals never count · ready 0 holds it · ready again fires
//   TRIG-MISMATCH-SEAT-COUNT  fed snapshot hands-with-pane vs els seats-with-pane (11-28 night 0 vs 24) · 3 consecutive → once;
//                             a broken streak restarts · recovered then broken again = a new episode
//   TRIG-MISMATCH-SUPPLY      pulse supply vs fresh non-draft PR rows (141 vs 3) · tolerance 10 · bucket 50 · drift inside a bucket is
//                             one edge, crossing a bucket after the cooldown is the next
//   TRIG-NOFIRE-FLAP-COOLDOWN a mismatch that flaps with new values every other tick → one run, the rest held by the cooldown
//   TRIG-NOFIRE-EQUAL         equal values · steady occurrences inside the window · an unmeasured side → zero runs
//   TRIG-SHIPPED-OP-SILENCE   the shipped graphs/triggers/op-silence-absent.yaml (no shadow stage: the cutover marker is written
//                             before the first fire and both wakes run live · CEO 11-29 21:0x)
//   TRIG-SHIPPED-MIRROR-FRESH the shipped graphs/triggers/mirror-fresh-mismatch.yaml (no mirror = unmeasured · stuck mirror 8 evals → once,
//                             live from the first fire)
// Literal expectations (OPS-RULES 11) · LLM 0 · no ssh · no mail outside the universe.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parsePredicate, type ConditionProbes, type Predicate } from '../../../loops/trigger-conditions.js';
import { listTriggers, openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers, type TickEvent, type TriggerDecl,
  type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const t0 = Date.parse('2026-11-29T00:00:00Z');
const minute = 60_000; // 출처: one minute in ms (scenario clock unit, not a bound)
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
const iso = (m: number) => new Date(t0 + m * minute).toISOString();

/** One universe: the real registry plus fake, mutable outside data the probes read. */
function world(ctx: SimWorldScenarioContext) {
  const stateRoot = join(ctx.universeRoot, 'state'); const seatState = join(ctx.universeRoot, 'seat-state');
  mkdirSync(seatState, { recursive: true });
  const db = openTriggerRegistry(stateRoot);
  let clock = t0;
  const lines = new Map<string, string[]>(); const json = new Map<string, unknown>(); const mtimes = new Map<string, number>();
  const mail = new Map<string, number>(); const outside = { hands: 0, seats: 0 as number | null, revs: new Map<string, string>() };
  const runs: Array<{ minute: number; reason: string; stage: string }> = []; const events: TickEvent[] = [];
  const path = (rel: string) => join(stateRoot, rel);
  const probes: ConditionProbes = {
    now: () => new Date(clock), watch: async () => null,
    mtimeMs: p => mtimes.get(p) ?? null, readJson: p => json.get(p), readLines: p => lines.get(p) ?? [],
    cells: async () => [], idleSeats: async () => [], landedCount: async () => 0, handsUpCount: async () => outside.hands,
    publishedVersions: async () => [], installedVersion: async () => null,
    lastMailAt: async from => mail.get(from) ?? null,
    seatsWithPane: async () => { if (outside.seats === null) throw new Error('els ls exit 1'); return outside.seats; },
    gitRev: async (dir, ref, remote) => outside.revs.get(`${remote ?? dir}@${ref}`) ?? null,
  };
  const deps: TriggerTickDeps = {
    now: () => new Date(clock), vars: { seatState, stateRoot }, probes,
    runGraph: async (decl, input, runId) => {
      runs.push({ minute: (clock - t0) / minute, reason: input.reason ?? '', stage: input.stage });
      // the wake node's receipt line = the goal (graphs/triggers/*: ledger-line contains "window":"{window}")
      const goal = decl.goal.path.replaceAll('{stateRoot}', stateRoot);
      mkdirSync(join(goal, '..'), { recursive: true });
      appendFileSync(goal, `${JSON.stringify({ window: input.window, posted: input.stage === 'live' })}\n`);
      return { status: 'done', runId };
    },
    postCard: async () => 'card-none', scheduleAction: async () => {},
  };
  const row = (p: string, value: Record<string, unknown>) => lines.set(path(p), [...(lines.get(path(p)) ?? []), JSON.stringify(value)]);
  /** Tick every 2 min (the registry tick) over [from, to]; `step(m)` changes the outside first. */
  const run = async (from: number, to: number, step: (m: number) => void = () => {}) => {
    for (let m = from; m <= to; m += 2) { step(m); clock = t0 + m * minute; events.push(...await tickTriggers(db, deps)); }
  };
  return { db, stateRoot, seatState, path, lines, json, mtimes, mail, outside, runs, events, row, run, close: () => db.close() };
}

function decl(graphId: string, predicate: Predicate, cooldownMin: number): TriggerDecl {
  // 출처: TRIGGER-PRED-ABSENCE-MISMATCH sim policy literals (independent of the registry's DEFAULT_POLICY).
  return { graphId, file: 'graphs/triggers/sim.yaml', owner: 'SIM-OWNER', condition: { predicate, cooldownMin, onMaxWait: 'fire' },
    goal: { kind: 'ledger-line', path: '{stateRoot}/receipts.jsonl', contains: '"window":"{window}"' },
    goalDeadlineMin: 5, maxAttempts: 2, backoffSec: [60], cutoverAfter: 2, staleAfterMin: 30 };
}
const minutesOf = (w: ReturnType<typeof world>) => w.runs.map(r => r.minute);

async function loopVoice(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = world(ctx);
  try {
    registerTrigger(w.db, decl('sim-loop-voice', parsePredicate({ kind: 'absent', name: 'loop-voice', within_min: 60,
      source: { ledger: '{stateRoot}/voice.jsonl', match: { channel: 'ws:supervisors' } },
      while: { kind: 'not', of: { kind: 'absent', source: { file: '{stateRoot}/loop-agents/sim-agent/last-tick.json' }, within_min: 10 } } }), 30), { now: new Date(t0) });
    const tick = w.path('loop-agents/sim-agent/last-tick.json');
    const noise = new Set([10, 30, 50, 70, 90].map(m => m + 2 * Math.floor(ctx.random() * 5))); // other channels — never count
    const agentUp = (m: number) => m <= 110 || m >= 200;
    w.row('voice.jsonl', { channel: 'ws:supervisors', at: iso(0), text: 'kpi ok' });
    await w.run(0, 210, m => {
      if (agentUp(m) && m % 10 === 0) w.mtimes.set(tick, t0 + m * minute); // the agent ticks every 10 min while up
      if (noise.has(m)) w.row('voice.jsonl', { channel: 'ws:other', at: iso(m), text: 'noise' });
      if (m === 100) w.row('voice.jsonl', { channel: 'ws:supervisors', at: iso(100), text: 'back' });
    });
    ctx.recorder.event('trig:loop-voice', { runs: w.runs });
    if (JSON.stringify(minutesOf(w)) !== '[60,200]') return fail('absent-edges', minutesOf(w));
    if (w.runs[0]!.reason !== 'condition: absent loop-voice: last 2026-11-29T00:00:00.000Z (60m ago) · window 60m') return fail('absent-reason', w.runs[0]!.reason);
    if (w.runs[1]!.reason !== 'condition: absent loop-voice: last 2026-11-29T01:40:00.000Z (100m ago) · window 60m') return fail('absent-reason-2', w.runs[1]!.reason);
    return { ok: true };
  } finally { w.close(); }
}

async function landing(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = world(ctx);
  try {
    registerTrigger(w.db, decl('sim-landing', parsePredicate({ kind: 'absent', name: 'landing', within_min: 30,
      source: { ledger: '{stateRoot}/land-graph/ledger.jsonl', match: { event: 'landed' } },
      while: { quantity: { json: '{stateRoot}/board.json', field: 'readyPrs' }, at_least: 1 } }), 15), { now: new Date(t0) });
    const board = w.path('board.json');
    const refusals = new Set([1, 2, 3].map(() => 4 + 2 * Math.floor(ctx.random() * 25))); // refusals inside the silence — never a landing
    w.row('land-graph/ledger.jsonl', { event: 'landed', pr: 1, at: iso(0) });
    await w.run(0, 130, m => {
      w.json.set(board, { readyPrs: m < 70 ? 2 : m < 120 ? 0 : 3 });
      if (refusals.has(m)) w.row('land-graph/ledger.jsonl', { event: 'refused', pr: 9, at: iso(m) });
      if (m === 62) w.row('land-graph/ledger.jsonl', { event: 'landed', pr: 2, at: iso(62) });
    });
    ctx.recorder.event('trig:landing', { runs: w.runs });
    if (JSON.stringify(minutesOf(w)) !== '[30,120]') return fail('absent-edges', minutesOf(w));
    if (w.runs[1]!.reason !== 'condition: absent landing: last 2026-11-29T01:02:00.000Z (58m ago) · window 30m') return fail('absent-reason', w.runs[1]!.reason);
    const fired = w.events.filter(e => e.event === 'fired').length;
    if (fired !== 2) return fail('fired-count', fired);
    return { ok: true };
  } finally { w.close(); }
}

async function seatCount(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = world(ctx);
  try {
    registerTrigger(w.db, decl('sim-seat-count', parsePredicate({ kind: 'mismatch', name: 'seat-count', for: 3,
      a: { json: '{stateRoot}/fed/snapshot.json', field: 'handsWithPane' }, b: { value: 'seats-with-pane' } }), 10), { now: new Date(t0) });
    const snap = w.path('fed/snapshot.json');
    const stuckTill = 56 + 2 * Math.floor(ctx.random() * 3); // the broken snapshot persists to 56–60 (no refire while it does)
    w.outside.seats = 24;
    const broken = (m: number) => m === 22 || m === 24 || (m >= 28 && m <= stuckTill) || m >= 70;
    await w.run(0, 90, m => w.json.set(snap, { handsWithPane: broken(m) ? 0 : 24 }));
    ctx.recorder.event('trig:seat-count', { runs: w.runs });
    if (JSON.stringify(minutesOf(w)) !== '[32,74]') return fail('mismatch-edges', minutesOf(w));
    if (w.runs[0]!.reason !== 'condition: mismatch seat-count: a=0 b=24 (tolerance 0) · streak 3/3') return fail('mismatch-reason', w.runs[0]!.reason);
    return { ok: true };
  } finally { w.close(); }
}

async function supply(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = world(ctx);
  try {
    registerTrigger(w.db, decl('sim-supply', parsePredicate({ kind: 'mismatch', name: 'supply', for: 2, tolerance: 10, bucket: 50,
      a: { json: '{stateRoot}/pulse.json', field: 'supply' }, b: { count: '{stateRoot}/prs.jsonl', match: { draft: false, fresh: true } } }), 10), { now: new Date(t0) });
    for (let i = 0; i < 3; i += 1) w.row('prs.jsonl', { pr: 100 + i, draft: false, fresh: true });
    for (let i = 0; i < 2 + Math.floor(ctx.random() * 4); i += 1) w.row('prs.jsonl', { pr: 200 + i, draft: true, fresh: true });
    w.row('prs.jsonl', { pr: 300, draft: false, fresh: false });
    const pulse = w.path('pulse.json');
    await w.run(0, 50, m => w.json.set(pulse, { supply: m < 10 ? 5 : m === 10 || m === 12 ? 141 : m < 42 ? 141 + Math.floor(ctx.random() * 9) : 160 }));
    ctx.recorder.event('trig:supply', { runs: w.runs });
    if (JSON.stringify(minutesOf(w)) !== '[12,42]') return fail('mismatch-edges', minutesOf(w));
    if (w.runs[0]!.reason !== 'condition: mismatch supply: a=141 b=3 (tolerance 10) · streak 2/2') return fail('mismatch-reason', w.runs[0]!.reason);
    if (w.runs[1]!.reason !== 'condition: mismatch supply: a=160 b=3 (tolerance 10) · streak 17/2') return fail('mismatch-reason-2', w.runs[1]!.reason);
    return { ok: true };
  } finally { w.close(); }
}

async function flapCooldown(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = world(ctx);
  try {
    registerTrigger(w.db, decl('sim-flap', parsePredicate({ kind: 'mismatch', name: 'flap', a: { json: '{stateRoot}/a.json', field: 'v' }, b: { json: '{stateRoot}/b.json', field: 'v' } }), 30), { now: new Date(t0) });
    const base = 1 + Math.floor(ctx.random() * 50);
    w.json.set(w.path('b.json'), { v: 0 });
    // every other tick a NEW disagreement (new values → a new key), equal in between
    await w.run(2, 30, m => w.json.set(w.path('a.json'), { v: (m / 2) % 2 === 1 ? base + m : 0 }));
    const held = w.events.filter(e => e.event === 'cooldown-held').length;
    ctx.recorder.event('trig:flap', { runs: w.runs, held });
    if (JSON.stringify(minutesOf(w)) !== '[2]') return fail('flap-fired', minutesOf(w));
    if (held !== 7) return fail('flap-held', held);
    return { ok: true };
  } finally { w.close(); }
}

async function equal(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = world(ctx);
  try {
    registerTrigger(w.db, decl('sim-equal', parsePredicate({ kind: 'mismatch', name: 'equal', a: { json: '{stateRoot}/a.json', field: 'v' }, b: { value: 'seats-with-pane' } }), 0), { now: new Date(t0) });
    registerTrigger(w.db, decl('sim-steady', parsePredicate({ kind: 'absent', name: 'steady', within_min: 30, source: { ledger: '{stateRoot}/beats.jsonl' } }), 0), { now: new Date(t0) });
    const unmeasuredId = 'sim-unmeasured';
    registerTrigger(w.db, decl(unmeasuredId, parsePredicate({ kind: 'mismatch', name: 'unmeasured', a: { json: '{stateRoot}/missing.json', field: 'v' }, b: { value: 'seats-with-pane' } }), 0), { now: new Date(t0) });
    const n = 10 + Math.floor(ctx.random() * 20);
    w.outside.seats = n; w.json.set(w.path('a.json'), { v: n });
    const gap = 20 + 2 * Math.floor(ctx.random() * 5); // beats every 20–28 min: always inside the 30-min window
    await w.run(0, 120, m => { if (m % gap === 0) w.row('beats.jsonl', { at: iso(m) }); });
    w.outside.seats = null; // els unreadable → condition-error, never a fire
    await w.run(122, 126);
    const errors = [...new Set(w.events.filter(e => e.event === 'condition-error').map(e => `${e.graphId}: ${e.detail}`))].sort();
    ctx.recorder.event('trig:equal', { runs: w.runs, errors: errors.length });
    if (w.runs.length) return fail('equal-fired', w.runs);
    const unmeasured = (w.db.query('SELECT last_evidence FROM graph_trigger_conditions WHERE graph_id = ?').get(unmeasuredId) as { last_evidence: string | null } | null)?.last_evidence ?? '';
    if (!unmeasured.startsWith('mismatch unmeasured: a=unmeasured b=') || !unmeasured.endsWith('— unmeasured, not a disagreement')) return fail('unmeasured-evidence', unmeasured);
    if (JSON.stringify(errors) !== JSON.stringify(['sim-equal: els ls exit 1', 'sim-unmeasured: els ls exit 1'])) return fail('probe-error', errors);
    if (listTriggers(w.db).length !== 3) return fail('registered', listTriggers(w.db).length);
    return { ok: true };
  } finally { w.close(); }
}

async function shippedOpSilence(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = world(ctx);
  try {
    const d = readTriggerDecl(join('graphs', 'triggers', 'op-silence-absent.yaml'), repo);
    registerTrigger(w.db, d, { now: new Date(t0) });
    const who = (d.condition!.predicate as { source: { mail: { from: string } } }).source.mail.from; // the seat the YAML watches
    w.mail.set(who, t0);
    const extra = 2 * Math.floor(ctx.random() * 5);
    await w.run(0, 70 + extra, m => {
      w.outside.hands = m < 30 ? 0 : 2; // nothing waiting → silence is fine
      if (m === 40) w.mail.set(who, t0 + 40 * minute); // the seat spoke → a new silence starts
    });
    const marker = (d.legacy as { path: string }).path.replace('{seatState}', w.seatState); // the YAML's cutover marker
    ctx.recorder.event('trig:shipped-op-silence', { runs: w.runs });
    if (JSON.stringify(minutesOf(w)) !== '[30,60]') return fail('shipped-edges', minutesOf(w));
    if (w.runs[0]!.reason !== 'condition: absent op-mail: last 2026-11-29T00:00:00.000Z (30m ago) · window 20m') return fail('shipped-reason', w.runs[0]!.reason);
    if (d.cutoverAfter !== 0) return fail('shipped-cutover-after', d.cutoverAfter); // no declared shadow stage
    if (JSON.stringify(w.runs.map(r => r.stage)) !== '["live","live"]') return fail('shipped-stage', w.runs);
    const firstCutover = w.events.findIndex(e => e.event === 'cutover'); const firstFire = w.events.findIndex(e => e.event === 'fired');
    if (firstCutover < 0 || !existsSync(marker)) return fail('shipped-cutover', w.events.filter(e => e.event !== 'deduped').map(e => e.event));
    if (firstFire >= 0 && firstCutover > firstFire) return fail('shipped-cutover-order', w.events.filter(e => e.event !== 'deduped').map(e => e.event));
    if (!readFileSync(join(w.stateRoot, 'loops', 'absent-mismatch.jsonl'), 'utf8').includes(`"window":"${iso(60)}"`)) return fail('shipped-goal', 'no receipt line');
    return { ok: true };
  } finally { w.close(); }
}

async function shippedMirror(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = world(ctx);
  try {
    const d = readTriggerDecl(join('graphs', 'triggers', 'mirror-fresh-mismatch.yaml'), repo);
    registerTrigger(w.db, d, { now: new Date(t0) });
    const mirror = join(w.stateRoot, 'gh-proxy', 'mirror.git'); const upstream = 'https://example.invalid/sim/repo.git';
    const sha = (c: string) => c.repeat(40);
    const stuck = 52 + 2 * Math.floor(ctx.random() * 5);
    await w.run(0, 70, m => {
      if (m >= 6) w.json.set(join(w.stateRoot, 'gh-proxy', 'mirror.json'), { schema: 1, mirror, upstream }); // no mirror before 6 = unmeasured
      w.outside.revs.set(`${upstream}@refs/heads/main`, m < 10 ? sha('a') : sha('b'));
      w.outside.revs.set(`${mirror}@refs/heads/main`, m < stuck ? sha('a') : sha('b')); // the mirror stops following at 10
    });
    const evidence = (w.db.query('SELECT last_evidence FROM graph_trigger_conditions WHERE graph_id = ?').get(d.graphId) as { last_evidence: string }).last_evidence;
    ctx.recorder.event('trig:shipped-mirror', { runs: w.runs, evidence });
    if (JSON.stringify(minutesOf(w)) !== '[24]') return fail('shipped-edges', minutesOf(w));
    if (JSON.stringify(w.runs.map(r => r.stage)) !== '["live"]') return fail('shipped-stage', w.runs); // no declared shadow stage
    if (w.runs[0]!.reason !== 'condition: mismatch gh-mirror-main: a=aaaaaaaaaaaa b=bbbbbbbbbbbb (tolerance 0) · streak 8/8') return fail('shipped-reason', w.runs[0]!.reason);
    if (evidence !== 'mismatch gh-mirror-main: a=bbbbbbbbbbbb b=bbbbbbbbbbbb (tolerance 0) · streak 0/8') return fail('shipped-recovered', evidence);
    return { ok: true };
  } finally { w.close(); }
}

async function shippedAbsenceWindows(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = world(ctx);
  try {
    const loopStatus = readTriggerDecl('graphs/triggers/loop-status-notify-absent.yaml', repo);
    registerTrigger(w.db, loopStatus, { now: new Date(t0) });
    const artifact = w.path('logs/loop-check.json');
    w.mtimes.set(artifact, t0);
    await w.run(0, 6);
    if (w.runs.length) return fail('false alert before delayed heartbeat', w.runs);

    // The minute-5 write arrived at minute 7, between registry ticks. Then the writer stops.
    w.mtimes.set(artifact, t0 + 7 * minute);
    await w.run(8, 30);
    ctx.recorder.event('trig:shipped-absence-windows', { runs: w.runs });
    if (JSON.stringify(minutesOf(w)) !== '[18]' || w.runs[0]?.stage !== 'live') {
      return fail('expected one live alert after genuine silence', w.runs);
    }
    const receipt = join(w.stateRoot, 'loops', 'absent-mismatch.jsonl');
    if (!readFileSync(receipt, 'utf8').includes(`"window":"${iso(18)}"`)) {
      return fail('missing alert receipt', iso(18));
    }

    // Periodic file monitors. Mail, readbacks, guarded outcomes, and self-scheduled
    // maintenance floors have event/SLA windows rather than independent producer periods.
    const periodicMonitors: ReadonlyArray<{ file: string; periodMin: number }> = [
      { file: 'loop-status-notify-absent.yaml', periodMin: 5 }, // LOOP-CHECK1 cron
      { file: 'feed-sync-absent.yaml', periodMin: 10 }, // RES-FEED-SYNC cron
      { file: 'host-liveness-absent.yaml', periodMin: 15 }, // world-sweep.yaml
      { file: 'review-waiver-stale-absent.yaml', periodMin: 5 }, // review-waiver.yaml max_wait_min
    ];
    for (const { file, periodMin } of periodicMonitors) {
      const { condition, graphId } = readTriggerDecl(join('graphs/triggers', file), repo);
      const predicate = condition?.predicate;
      if (predicate?.kind !== 'absent' || predicate.withinMin < 2 * periodMin) {
        return fail('absence window must cover two producer periods', { graphId, periodMin, predicate });
      }
    }
    return { ok: true };
  } finally { w.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'TRIG-ABSENT-LOOP-VOICE', title: 'absent: no ws:supervisors voice line for 60 min while the loop agent ticks → one wake per silence · other channels never count · agent stopped holds it · resumed fires the old silence', run: loopVoice },
  { id: 'TRIG-ABSENT-LANDING', title: 'absent: ready PRs > 0 and no landing in 30 min → once · refusals never count · ready 0 holds it · ready again fires', run: landing },
  { id: 'TRIG-MISMATCH-SEAT-COUNT', title: 'mismatch: fed hands-with-pane 0 vs els seats-with-pane 24 on 3 consecutive evaluations → once · broken streak restarts · a recurrence is a new episode', run: seatCount },
  { id: 'TRIG-MISMATCH-SUPPLY', title: 'mismatch: pulse supply 141 vs 3 fresh non-draft PRs · tolerance 10 · bucket 50 → drift inside a bucket is one edge, the next bucket after the cooldown is the next', run: supply },
  { id: 'TRIG-NOFIRE-FLAP-COOLDOWN', title: 'no fire: a mismatch flapping with new values every other tick → one run, 7 held by the 30-min cooldown', run: flapCooldown },
  { id: 'TRIG-NOFIRE-EQUAL', title: 'no fire: equal values · steady occurrences inside the window · an unmeasured side · an unreadable probe (condition-error) → zero runs', run: equal },
  { id: 'TRIG-SHIPPED-OP-SILENCE', title: 'shipped op-silence-absent.yaml: silence with nothing waiting is fine · unread + 20 min silence → live wake (marker before the first fire · no shadow stage) · a new silence after it spoke → second', run: shippedOpSilence },
  { id: 'TRIG-SHIPPED-MIRROR-FRESH', title: 'shipped mirror-fresh-mismatch.yaml: no mirror = unmeasured · mirror main stuck behind GitHub for 8 evaluations → once, live · caught up resets the streak', run: shippedMirror },
  { id: 'LOOP-ABSENT-WINDOW-EQ-PERIOD', title: 'Periodic absence windows tolerate a delayed heartbeat and alert once on sustained silence', run: shippedAbsenceWindows },
];
