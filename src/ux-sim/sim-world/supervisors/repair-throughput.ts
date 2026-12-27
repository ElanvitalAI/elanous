// SIM-WORLD supervisors · REPAIR-THROUGHPUT (대표 12-01 10:2x «틱당 상한은 당연히 올려야 · 틱을 올리고 처리 속도를 올릴 방안을 같이»).
// 10:02 the first live tick of the repair lane measured 147 waiting at per_tick_max 3 · */30 → 6/h (a day+). This world runs the
// SHIPPED policy (src/kit/smart-merge/policy.yaml repair_lane · graphs/landing/landing-heal.yaml cron) and the real land-side run
// (src/land-graph/repair-run.ts repairRun: pre-sort · order · parallel · rows · board) over a synthetic queue of 150 PRs. Only the
// outside is faked: the pre-sort answer per PR (a/b/c/d by index), the repair (no git), the clock (each tick's makespan from the
// scene's durations over `parallel` workers), the remote hosts. Durations (scene literals): HQ merge 30 s · remote focused 180 s.
//   Q   150 = 15 vanished (a) ⊕ 15 semantic (c) ⊕ 45 mechanical (b) ⊕ 75 normal (d): tick 1 settles a ⊕ c without a slot (15 vanished
//       rows · 15 rework rows) · b before d · 120 repaired by minute 70 (8 ticks) · the old lane (3 per */30) needs 1200 min
//   P   a roster P0 PR (normal) jumps the mechanical queue on the tick it appears
//   H   focused tests: gate-a down → gate-b / gate-c take them · every run on a listed remote host (HQ 0) · all down → transient (no
//       failed row · the next tick repairs it)
//   E   the land graph refuses one PR·head twice (re-recorded) → repair-wake.json written once (dedupe) · the woken PR goes first
//   D   repaired heads waiting for a land slot over cap × land_wait_alarm_per_cap → landAlarm · under → no alarm
// Literal expectations (rule 11 — counted from how the world is built) · LLM 0 · no ssh · no git · no mail.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadRepairPolicy, readRepairRows, readRepairWake, remoteFocused, hostOrderFor, type RepairOutcome, type RepairPolicy, type Target, type TargetClass } from '../../../kit/smart-merge/repair-lane.js';
import { appendLedger, type PrInfo } from '../../../land-graph/land-graph.js';
import { nextRuns } from '../../../domains/next-runs.js';
import { repairRun } from '../../../land-graph/repair-run.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const T0 = Date.parse('2026-12-01T01:00:00.000Z');
const MIN = 60_000; // 출처: one minute in ms (scene clock unit)
const MERGE_S = 30; const FOCUSED_S = 180; // 출처: scene durations (HQ merge · remote focused) — not policy
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });

/** index → class: i % 10 = 0 vanished · 1 semantic · 2-4 mechanical · else normal (150 → 15 · 15 · 45 · 75). */
const classOf = (i: number): TargetClass => { const k = i % 10; return k === 0 ? 'vanished' : k === 1 ? 'semantic' : k <= 4 ? 'mechanical' : 'normal'; };
const pr = (n: number, i: number): PrInfo => ({ number: n, head: `h${n}`, base: 'main', draft: false, state: 'OPEN', title: `pr ${n}`, author: 'sim', files: [], headRef: `b${n}`,
  createdAt: new Date(T0 - (1000 - i) * MIN).toISOString() });

/** The makespan of one tick: the targets in order over `parallel` workers (the next item to the first free worker). */
function makespanS(targets: readonly Target[], parallel: number, dur: (t: Target) => number): number {
  const free = Array.from({ length: parallel }, () => 0);
  for (const t of targets) { const i = free.indexOf(Math.min(...free)); free[i]! += dur(t); }
  return Math.max(0, ...free);
}

interface Lane { state: string; prs: PrInfo[]; cls: Map<number, TargetClass>; hostsDown: Set<string>; focusedOn: string[] }
function lane(n: number, base = 1000): Lane {
  const prs = Array.from({ length: n }, (_, i) => pr(base + i, i));
  return { state: mkdtempSync(join(tmpdir(), 'repair-throughput-')), prs, cls: new Map(prs.map((p, i) => [p.number, classOf(i)] as const)), hostsDown: new Set(), focusedOn: [] };
}
const HOSTS = ['gate-a', 'gate-b', 'gate-c']; // placeholder names of the test-run hosts (the registry's · the HQ host never listed)

async function tick(x: Lane, policy: RepairPolicy, at: number, o: { p0?: Set<number>; landCap?: number | null } = {}) {
  const open = x.prs.filter(p => p.state === 'OPEN');
  const r = await repairRun({ stateRoot: x.state, now: new Date(at), prs: open, policy, incident: null, synthetic: true, behind: hd => (hd.endsWith('-m') ? 0 : 999), // a repaired head is on main
    classify: t => ({ cls: x.cls.get(t.pr)!, why: 'scene' }), p0: () => o.p0 ?? new Set(), landCap: () => o.landCap ?? null,
    repair: (t, i): RepairOutcome => {
      // a normal repair runs its focused tests on a remote host (rotated per worker) · a mechanical one runs none (fast lane)
      if (t.cls === 'normal') {
        const f = remoteFocused(hostOrderFor(HOSTS, i), (h) => { if (x.hostsDown.has(h)) return { kind: 'infra', why: 'ssh down' }; x.focusedOn.push(h); return { kind: 'ran', ok: true, out: 'pass' }; })('wt', ['x.test.ts'], `${t.head}-m`);
        if (!f.ok) return { pr: t.pr, head: t.head, result: 'transient', why: f.why };
      }
      const p = x.prs.find(q => q.number === t.pr)!;
      p.head = `${t.head}-m`; // the repair pushed a new head (the land graph lands it later)
      return { pr: t.pr, head: t.head, result: 'repaired', why: t.cls ?? '', newHead: p.head };
    }, post: () => undefined });
  return r;
}

/** Only uniform, hourly minute schedules are representable by this interval model. */
export function cronMinutes(cron: string): number | null {
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== 5 || fields.slice(1).some(f => f !== '*')) return null;
  const minute = fields[0]!;
  const step = /^\*\/([1-9]\d*)$/u.exec(minute);
  if (minute === '*') return 1;
  if (step) { const n = Number(step[1]); return n <= 60 && 60 % n === 0 ? n : null; }
  if (!/^\d+(?:,\d+)*$/u.test(minute)) return null;
  const minutes = minute.split(',').map(Number).sort((a, b) => a - b);
  if (minutes.some(n => n > 59) || new Set(minutes).size !== minutes.length) return null;
  const gap = 60 / minutes.length;
  return minutes.every((n, i) => ((minutes[(i + 1) % minutes.length]! - n + 60) % 60 || 60) === gap) ? gap : null;
}

async function run(_ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = loadRepairPolicy();
  if (!policy) return fail('policy', 'repair_lane unreadable');
  const cron = (readGraphFile(join(repo, 'graphs/landing/landing-heal.yaml')) as { loop: { trigger: { cron: string } } }).loop.trigger.cron;
  const every = cronMinutes(cron);
  if (every === null || policy.perTickMax < 12 || policy.parallel < 2) return fail('shipped', { cron, every, perTickMax: policy.perTickMax, parallel: policy.parallel });
  const cleanup: string[] = [];
  try {
    // Q — the 150 queue
    const q = lane(150); cleanup.push(q.state);
    const nextMinute = (after: number) => (Date.parse(nextRuns(cron, new Date(T0 + after * MIN), 1, { timeZone: 'UTC' })[0]!) - T0) / MIN;
    let t = nextMinute(-1 / MIN); const log: string[] = []; let first: Awaited<ReturnType<typeof tick>> | null = null; let repaired = 0;
    let lastStartMin = 0; let lastMakespanS = 0; let seenNormal = false; let orderOk = true;
    for (let k = 0; k < 60 && q.prs.some(p => p.head === `h${p.number}` && (q.cls.get(p.number) === 'mechanical' || q.cls.get(p.number) === 'normal')); k++) {
      const r = await tick(q, policy, T0 + t * MIN); first ??= r;
      const done = r.outcomes.filter(o => o.result === 'repaired').length; repaired += done;
      const bCount = r.targets.filter(x => x.cls === 'mechanical').length;
      const dCount = r.targets.filter(x => x.cls === 'normal').length;
      for (const target of r.targets) {
        if (target.cls === 'mechanical' && seenNormal) orderOk = false;
        if (target.cls === 'normal') seenNormal = true;
      }
      const m = makespanS(r.targets, policy.parallel, x => MERGE_S + (x.cls === 'normal' ? FOCUSED_S : 0));
      lastStartMin = t; lastMakespanS = m;
      log.push(`${t}:${bCount}b${dCount}d/${Math.round(m)}s`);
      t = nextMinute(t + m / 60);
    }
    const rows = readRepairRows(q.state);
    const count = (k: string) => rows.filter(r => r.result === k).length;
    if (JSON.stringify(first!.byClass) !== '{"vanished":15,"mechanical":45,"semantic":15,"normal":75}') return fail('Q-presort', first!.byClass);
    if (count('vanished') !== 15 || count('rework') !== 15 || count('repaired') !== 120 || repaired !== 120) return fail('Q-rows', { v: count('vanished'), rw: count('rework'), rp: count('repaired') });
    if (!orderOk || log.length !== Math.ceil(120 / policy.perTickMax)) return fail('Q-ticks', { orderOk, log });
    // Old baseline: 3 per 30 min = 6/h -> 1200 min for 120 repairs; the shipped policy must finish much faster.
    const totalMin = lastStartMin + lastMakespanS / 60;
    const perHour = Math.round(120 / (totalMin / 60));
    if (perHour <= 6 || totalMin >= 1200) return fail('Q-throughput', { perHour, totalMin });
    if (q.focusedOn.length !== 75 || q.focusedOn.some(h => !HOSTS.includes(h))) return fail('Q-remote', { n: q.focusedOn.length }); // every focused run on a listed remote host — the HQ host has no path to run one
    const spread = HOSTS.map(h => `${h}:${q.focusedOn.filter(x => x === h).length}`).join(' ');
    if (spread !== 'gate-a:25 gate-b:25 gate-c:25') return fail('Q-spread', spread);

    // P — a roster P0 (normal) jumps the mechanical queue
    const p = lane(20, 5000); cleanup.push(p.state);
    const rp = await tick(p, policy, T0, { p0: new Set([5007]) });
    if (rp.targets.map(x => x.pr).slice(0, 3).join(',') !== '5007,5002,5003') return fail('P-order', rp.targets.map(x => x.pr));

    // H — gate-a down → the next host · all down → transient (no failed row) · back → repaired next tick
    const h = lane(10, 6000); cleanup.push(h.state); h.hostsDown.add('gate-a');
    await tick(h, policy, T0);
    if (h.focusedOn.includes('gate-a') || h.focusedOn.length !== 5) return fail('H-down', h.focusedOn);
    const all = lane(10, 7000); cleanup.push(all.state); for (const x of HOSTS) all.hostsDown.add(x);
    const ra = await tick(all, policy, T0);
    const res = ra.outcomes.map(o => `${o.pr}:${o.result}`).join(',');
    if (res !== '7002:repaired,7003:repaired,7004:repaired,7005:transient,7006:transient,7007:transient,7008:transient,7009:transient') return fail('H-all-down', res);
    all.hostsDown.clear(); const rb = await tick(all, policy, T0 + 10 * MIN);
    if (rb.outcomes.map(o => `${o.pr}:${o.result}`).join(',') !== '7005:repaired,7006:repaired,7007:repaired,7008:repaired,7009:repaired' || readRepairRows(all.state).some(r => r.result === 'failed')) return fail('H-retry', rb.outcomes);

    // E — the event entrance: a churn refusal re-recorded on the same head writes the wake once · the woken PR goes first
    const e = lane(20, 8000); cleanup.push(e.state);
    const ref = (n: number, m: number) => appendLedger(e.state, { at: new Date(T0 + m * MIN).toISOString(), pr: n, head: `h${n}`, mode: 'live', event: 'refused', cls: 'merge-conflict', why: 'sim' });
    ref(8019, 0); const w1 = readFileSync(join(e.state, 'land-graph', 'repair-wake.json'), 'utf8'); ref(8019, 1); ref(8019, 2);
    const w2 = readFileSync(join(e.state, 'land-graph', 'repair-wake.json'), 'utf8');
    if (w1 !== w2 || readRepairWake(e.state)?.prs.length !== 1) return fail('E-dedupe', { w1, w2 });
    const re = await tick(e, policy, T0 + 3 * MIN);
    if (re.targets[0]?.pr !== 8019 || re.outcomes.filter(o => o.pr === 8019).length !== 1) return fail('E-first', re.targets.map(x => x.pr));
    const re2 = await tick(e, policy, T0 + 4 * MIN);
    if (re2.outcomes.some(o => o.pr === 8019)) return fail('E-once', re2.outcomes);

    // D — downstream: 12 repaired heads waiting · cap 3 × 3 = 9 → alarm · cap 4 × 3 = 12 → no alarm
    const d = lane(20, 9000); cleanup.push(d.state);
    const rd = await tick(d, policy, T0, { landCap: 3 });
    if (!rd.landAlarm || rd.board.landWait?.repairedWaiting !== 12) return fail('D-alarm', rd.board);
    const d2 = await tick(d, policy, T0 + 10 * MIN, { landCap: 8 });
    if (d2.landAlarm || d2.board.landWait?.landCap !== 8) return fail('D-under', d2.board);
    _ctx.recorder.event('repair-throughput', { log, perHour, totalMin, repaired, spread });
    return { ok: true };
  } finally { for (const s of cleanup) rmSync(s, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REPAIR-THROUGHPUT',
  title: 'repair lane throughput on the shipped policy (*/10 · 12 per tick · 6 at once): a synthetic 150 queue (15 vanished · 15 semantic · 45 mechanical · 75 normal) → pre-sort settles 30 without a slot · 120 repaired in 97 min (≈ 74/h vs 6/h) · focused tests remote only (HQ 0 · spread over 3 hosts) · host down → next host · all down → transient, retried · P0 first · a churn refusal wakes the lane once (dedupe) and goes first · repaired-waiting over land cap × 3 → guardian alarm',
  run,
}];
