// OP-CEO-TICK-TIMEOUT-1218 (#47710 r1b must 1 · proof) — the real tick entry (buildLiveTick → runCeoTick, the same wiring the live
// main uses) with ONLY the external CLIs (eln · ps · lsof · git · the revive spawn) and the clock mocked: every call hangs until its own
// timeout on a fake clock. The tick must end inside tick.budget_sec (< the recipe's 180 s) and still land its ceo-ticks row and its
// decisions ledger. 12-18 04:46 KST onward the live tick died at 180 s with neither.
import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claimLaunch, finishLaunch } from '../../loops/trigger-launch.js';
import { openTriggerRegistry } from '../../loops/trigger-registry.js';
import { loadOpDecide } from '../op-decide/index.js';
import { hqReliefStatePath } from '../host-load-relief/hq.js';
import { loadMandate } from './index.js';
import { verifyTick, buildLiveTick, liveFacts, runCeoTick, tickCalls, ticksPath, type Started } from './live.js';

const pol = loadOpDecide();
const m = loadMandate();
const NOW = Date.parse('2026-12-18T06:00:00Z');
const DAY = 24 * 3_600_000;
const RECIPE_TIMEOUT_MS = 180_000; // graphs/triggers/recipes.yaml op-ceo-tick-run

function world() {
  const base = mkdtempSync(join(tmpdir(), 'op-ceo-tick-live-'));
  const root = join(base, 'state');
  const hqRoot = join(base, 'hq');
  // 114 OP worktrees (the 12-18 count) — 104 untouched for days · 10 just touched
  const wt = join(hqRoot, m.hq_overload.worktrees.seats, 'OP', m.hq_overload.worktrees.sub);
  for (let n = 0; n < 114; n++) {
    const d = join(wt, `w${String(n).padStart(3, '0')}`);
    mkdirSync(d, { recursive: true });
    const t = (n < 104 ? NOW - 2 * DAY - n * 60_000 : NOW - 60_000) / 1000;
    utimesSync(d, t, t);
  }
  // the decide inbox: super-cover cases (relaunch ⊕ order doors — the second 12-18 cost after the sweep)
  const inbox = join(root, pol.paths.inbox);
  mkdirSync(join(inbox, '..'), { recursive: true });
  writeFileSync(inbox, ['JUDGE-BUTLER', 'RAIL-CANARY', 'TRAIN-MANAGER'].map(sub =>
    JSON.stringify({ at: new Date(NOW - 60_000).toISOString(), from: 'TC', key: `breach:${sub}`, body: `${sub} silent`, ref: `super-cover:TC:breach:${sub}:2026-12-17T18:00:00.000Z` })).join('\n') + '\n');
  return { root, hqRoot, close: () => rmSync(base, { recursive: true, force: true }) };
}

/** every external call hangs for its whole timeout on one fake clock */
function hangingIo(w: { root: string; hqRoot: string }) {
  let t = 0;
  const log: { what: string; ms: number }[] = [];
  const hang = (what: string, ms: number) => { log.push({ what, ms }); t += ms; };
  const start = (_argv: readonly string[]): Started => ({ pid: 4242, exited: new Promise<number | null>(() => {}), unref: () => {}, tail: () => '' });
  return {
    log, clock: () => t,
    io: {
      root: w.root, hqRoot: w.hqRoot, nowMs: NOW, clock: () => t, readbackMs: 1,
      loadPerCpu: () => 100, // the HQ overloaded → the cause probes run too (ps · lsof · git)
      spawn: (argv: readonly string[], ms: number) => { hang(`eln ${argv.slice(0, 3).join(' ')}`, ms); return { status: null, stdout: '', stderr: '' }; },
      ps: (ms: number) => { hang('ps', ms); return null; },
      git: (_cwd: string, args: readonly string[], ms: number) => { hang(`git ${args[0]}`, ms); return null; },
      cwds: (ms: number) => { hang('lsof', ms); return [] as string[]; },
      start,
    },
  };
}

test('worst-case live tick: every external call hangs to its timeout — the tick ends inside tick.budget_sec and lands its row and decisions', async () => {
  const w = world();
  try {
    const h = hangingIo(w);
    const t = await buildLiveTick(h.io);
    const row = await runCeoTick({ root: w.root, nowMs: NOW, version: '0.4.19', door: t.door, detach: t.detach, ports: t.ports, mandate: t.mandate, noReader: t.noReader, decide: t.decide });
    // elapsed on the real call order ≤ the tick budget · the budget leaves 30 s of the recipe timeout for bun start ⊕ in-process ⊕ append
    expect(h.clock()).toBeLessThanOrEqual(pol.tick.budget_sec * 1000);
    expect(pol.tick.budget_sec * 1000 + 30_000).toBeLessThanOrEqual(RECIPE_TIMEOUT_MS);
    expect(h.log.length).toBeGreaterThan(0);
    // the ceo-ticks row landed (one row · this tick)
    const rows = readFileSync(ticksPath(w.root, m), 'utf8').trim().split('\n');
    expect(rows.length).toBe(1);
    expect((JSON.parse(rows[0]!) as { at: string }).at).toBe(row.at);
    // the decisions ledger landed with this tick's decisions (the inbox cases at least)
    const ledger = join(w.root, pol.paths.ledger);
    expect(existsSync(ledger)).toBe(true);
    const decided = readFileSync(ledger, 'utf8').trim().split('\n').map(l => JSON.parse(l) as { key: string });
    expect(decided.some(d => d.key.startsWith('breach:'))).toBe(true);
  } finally { w.close(); }
});

test('quiet live tick (every call answers at once) — same wiring, row and ledger land, nothing deferred by the budget', async () => {
  const w = world();
  try {
    const h = hangingIo(w);
    const io = { ...h.io, spawn: (_a: readonly string[], _ms: number) => ({ status: 0, stdout: 'null', stderr: '' }), ps: () => '', git: () => null, cwds: () => [] as string[] };
    const t = await buildLiveTick(io);
    await runCeoTick({ root: w.root, nowMs: NOW, version: '0.4.19', door: t.door, detach: t.detach, ports: t.ports, mandate: t.mandate, noReader: t.noReader, decide: t.decide });
    expect(h.clock()).toBe(0);
    expect(readFileSync(ticksPath(w.root, m), 'utf8').trim().split('\n').length).toBe(1);
    expect(existsSync(join(w.root, pol.paths.ledger))).toBe(true);
  } finally { w.close(); }
});

test('OP-ELAN-IDLE-HAND-AUDIT: the flow audit rides the same tick — worst case stays inside the budget · an init failure is flow.error, the row still lands', async () => {
  const w = world();
  try {
    const h = hangingIo(w);
    const t = await buildLiveTick(h.io);
    const row = await runCeoTick({ root: w.root, nowMs: NOW, version: '0.4.19', door: t.door, detach: t.detach, ports: t.ports, mandate: t.mandate, noReader: t.noReader, decide: t.decide, flow: t.flow }) as { flow?: { red?: unknown; error?: string } };
    expect(h.clock()).toBeLessThanOrEqual(pol.tick.budget_sec * 1000);
    expect(row.flow?.error).toBeUndefined();
    expect(row.flow?.red).toEqual({ lands: false, idle: false }); // every read hung → unmeasured, never a guessed violation
    const broken = { facts: (): never => { throw new Error('op-flow-audit.yaml: lands.floor must be a number ≥ 0'); }, ports: {} };
    const again = await runCeoTick({ root: w.root, nowMs: NOW + 900_000, version: '0.4.19', door: t.door, ports: t.ports, mandate: t.mandate, flow: broken }) as { flow?: { error?: string } };
    expect(again.flow?.error).toContain('lands.floor');
    expect(readFileSync(ticksPath(w.root, m), 'utf8').trim().split('\n').length).toBe(2);
  } finally { w.close(); }
});

/** the organs are up and the guardian has its diagnosis, so the HQ load is the first deviation */
function allUp(root: string, at: number) {
  const touch = (p: string) => { mkdirSync(join(p, '..'), { recursive: true }); if (!existsSync(p)) writeFileSync(p, '{}'); utimesSync(p, at / 1000, at / 1000); };
  for (const f of m.inputs.guardian_diagnosis!.files ?? []) touch(join(root, f));
  for (const f of Object.values(m.inputs.elan_reports!.elans ?? {})) touch(join(root, 'loop-agents', f));
}

test('CEO-ORDER-CARRY: reads that hang still leave time for the orders · an order cut by the deadline is saved in the row and posted first by the next tick', async () => {
  const w = world();
  try {
    const PS = '1 0 100.0 bun test\n2 0 100.0 fseventsd\n'; // two causes over their floor: tests-gates and file-watch
    const h = hangingIo(w);
    let killPosts = true;
    const calls: string[] = [];
    const io = { ...h.io, ps: () => PS, cwds: () => [] as string[], spawn: (a: readonly string[], ms: number) => {
      calls.push(a.slice(0, 2).join(' '));
      if ((a[0] === 'msg' && a[1] === 'post') || a[0] === 'release') return killPosts ? { status: 143, stdout: '', stderr: '' } : { status: 0, stdout: 'posted #7', stderr: '' };
      return h.io.spawn(a, ms);
    } };
    const tick = async (at: number) => {
      allUp(w.root, at);
      const t = await buildLiveTick({ ...io, nowMs: at });
      return runCeoTick({ root: w.root, nowMs: at, version: '0.4.24', door: t.door, detach: t.detach, ports: t.ports, mandate: t.mandate, noReader: t.noReader, decide: t.decide });
    };
    const first = await tick(NOW);
    expect(first.unsent?.map(x => x.cause)).toContain('tests-gates');
    expect(readFileSync(ticksPath(w.root, m), 'utf8')).toContain('"unsent"');
    killPosts = false;
    calls.length = 0;
    const second = await tick(NOW + 15 * 60_000);
    expect(calls[0]).toBe('msg post'); // before any read, and by the same route as the first try: tests-gates has an act door now
    expect(second.resent?.every(x => x.rc === 0)).toBe(true);
    expect(second.resent?.length).toBe(first.unsent?.length);
    expect(second.unsent).toBeUndefined();
    // the same order is not posted a second time in the tick that carried it
    expect(second.heal?.orders?.filter(x => x.cause === 'tests-gates').every(x => x.held === 'resent')).toBe(true);
  } finally { w.close(); }
});

test('ORDER-REACHES-WHO-CAN: an owner without an act door opens one cell, not a refusal in silence every tick', async () => {
  const w = world();
  try {
    const h = hangingIo(w);
    const cards: string[] = []; const seen: string[][] = [];
    const io = { ...h.io, ps: () => '1 0 100.0 fseventsd\n', cwds: () => [] as string[], git: () => null, spawn: (a: readonly string[]) => {
      const body = a[a.indexOf('--body') + 1] ?? '';
      if (a[0] === 'msg' && a[1] === 'post' && a[a.indexOf('--to') + 1] === 'RUN-DOCTOR') return { status: 2, stdout: '', stderr: 'msg: no-act-door: RUN-DOCTOR has none' };
      if (a[0] === 'release' && a[2] === 'add') cards.push(a[3]!);
      return { status: 0, stdout: 'null', stderr: '' };
    } };
    for (const at of [NOW, NOW + 15 * 60_000, NOW + 30 * 60_000]) {
      allUp(w.root, at);
      const t = await buildLiveTick({ ...io, nowMs: at });
      const row = await runCeoTick({ root: w.root, nowMs: at, version: '0.4.24', door: t.door, detach: t.detach, ports: t.ports, mandate: t.mandate, noReader: t.noReader, decide: t.decide });
      seen.push((row.heal?.orders ?? []).map(x => x.cause));
    }
    expect(cards).toEqual(['GUARDIAN-FILE-WATCH-RESTART']);
    // worktrees folder count (114) is never selected as a load cause without measured CPU share
    expect(seen.map(c => c.includes('worktrees'))).toEqual([false, false, false]);
  } finally { w.close(); }
});

/** 12-22 14:17: TRAIN-MANAGER's report file was half an hour old, the HQ was overloaded and the greens were short of their goal */
async function threeDeviations(w: ReturnType<typeof world>, at: number, progressAgeMin: number | null) {
  const h = hangingIo(w);
  const posts: { to: string; body: string }[] = [];
  const io = { ...h.io, ps: () => '1 0 100.0 bun test\n', cwds: () => [] as string[], git: () => null, spawn: (a: readonly string[]) => {
    if (a[0] === 'msg' && a[1] === 'post') posts.push({ to: a[a.indexOf('--to') + 1]!, body: a[a.indexOf('--body') + 1]! });
    return { status: 0, stdout: 'null', stderr: '' };
  } };
  allUp(w.root, at);
  const report = join(w.root, 'loop-agents', m.inputs.elan_reports!.elans!['TRAIN-MANAGER']!);
  const age = (p: string, minutes: number) => { const t = at / 1000 - minutes * 60; if (!existsSync(p)) writeFileSync(p, '{}'); utimesSync(p, t, t); };
  age(report, 60);
  if (progressAgeMin !== null) age(join(report, '..', 'tick-progress.json'), progressAgeMin);
  const t = await buildLiveTick({ ...io, nowMs: at });
  const ports = { ...t.ports, fedKpi: () => ({ landedPerHour: 0, aux: { greens: 2 } }) };
  const row = await runCeoTick({ root: w.root, nowMs: at, version: '0.4.24', door: t.door, detach: t.detach, ports, mandate: t.mandate, noReader: t.noReader, decide: t.decide });
  return { row, posts };
}

test('CEO-TICK-EVERY-DEVIATION: a tick that revives one Elan still sends the HQ load and the missed goal to their own owners', async () => {
  const w = world();
  try {
    const { row, posts } = await threeDeviations(w, NOW, null);
    expect(row.heal?.key).toBe('elans-down:TRAIN-MANAGER');
    expect(row.heal?.door).toBe('revive');
    expect(new Set(row.also?.map(h => h.symptom))).toEqual(new Set(row.deviations.slice(1).map(d => d.symptom)));
    // the test cores on the HQ: GATE-DESK has no act for them, so the order reached the one who builds it (ORDER-REACHES-WHO-CAN)
    expect(row.routed?.some(r => JSON.stringify(r).includes('GATE-DESK'))).toBe(true);
    // 12-22 17:16: the greens and the landings were both short and neither got an order; each now has an owner and a deadline
    const kpis = row.also!.filter(h => h.symptom === 'kpi-below-target');
    expect(kpis.map(h => h.key).sort()).toEqual(['kpi-below-target:greens_per_hour', 'kpi-below-target:lands_per_hour']);
    for (const h of kpis) expect(posts.some(p => p.to === h.owner && p.body.includes(`기한 ${m.order_due_min}분`) && p.body.includes(h.key.split(':')[1]!))).toBe(true);
    // the next tick says the same thing to nobody twice
    const again = await threeDeviations(w, NOW + 15 * 60_000, null);
    expect(again.row.routed ?? []).toEqual([]);
    expect(again.posts).toEqual([]);
    expect(again.row.also?.filter(h => h.symptom === 'kpi-below-target').map(h => h.held)).toEqual(['cooldown', 'cooldown']);
  } finally { w.close(); }
});

test('CEO-TICK-EVERY-DEVIATION: an organ in the middle of a long tick is alive · one whose progress stopped too is down', async () => {
  const moving = world(); const stopped = world();
  try {
    expect((await threeDeviations(moving, NOW, 2)).row.deviations.map(d => d.key)).not.toContain('elans-down:TRAIN-MANAGER');
    expect((await threeDeviations(stopped, NOW, 59)).row.deviations.map(d => d.key)).toContain('elans-down:TRAIN-MANAGER');
  } finally { moving.close(); stopped.close(); }
});

test('a read that comes back cut is written on the row as unread, never taken for an empty answer', async () => {
  const w = world();
  try {
    allUp(w.root, NOW);
    const h = hangingIo(w);
    const t = await buildLiveTick({ ...h.io, ps: () => '', cwds: () => [] as string[], git: () => null, spawn: (a: readonly string[]) => ({ status: 0, stdout: a[0] === 'side' ? '{"panes":[{"seat":"A"' : 'null', stderr: '' }) });
    const row = await runCeoTick({ root: w.root, nowMs: NOW, version: '0.4.24', door: t.door, detach: t.detach, ports: t.ports, mandate: t.mandate, noReader: t.noReader, decide: t.decide });
    expect(row.unread?.some(x => x.startsWith('side ls --json') && x.includes('broken JSON'))).toBe(true);
  } finally { w.close(); }
});

test('WAITING-IS-NOT-DOWN: an old tick whose next run waits for a slot is neither down nor revived · a stopped or failed one still is', async () => {
  const seen: Record<string, { down: boolean; revived: boolean; waiting: string | undefined }> = {};
  for (const [name, last, waits] of [['waits', 'done', true], ['stopped', 'done', false], ['failed', 'failed', true], ['never ran', null, true]] as const) {
    const w = world();
    const db = openTriggerRegistry(w.root);
    try {
      const file = join(w.root, 'loop-agents', m.inputs.elan_reports!.elans!['RUN-DOCTOR']!);
      mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, '{}');
      utimesSync(file, (NOW - 40 * 60_000) / 1000, (NOW - 40 * 60_000) / 1000);
      const graphId = m.revival.triggers!['RUN-DOCTOR']!;
      db.exec('CREATE TABLE tick_waits (graph TEXT PRIMARY KEY, since TEXT NOT NULL)');
      if (waits) db.query('INSERT INTO tick_waits VALUES (?, ?)').run(graphId, new Date(NOW - 35 * 60_000).toISOString());
      if (last) {
        claimLaunch(db, { runId: 'r1', graphId, graphPath: 'x', window: 'w', attempt: 1, launchKey: 'k', timeoutSec: 60, startedAt: new Date(NOW - 42 * 60_000).toISOString(), inputJson: '{}' });
        finishLaunch(db, 'r1', last, new Date(NOW - 40 * 60_000).toISOString(), last === 'done' ? null : 'boom');
      }
      const t = await buildLiveTick(hangingIo(w).io);
      const row = await runCeoTick({ root: w.root, nowMs: NOW, version: '0.4.19', door: t.door, detach: t.detach, ports: t.ports, mandate: t.mandate, noReader: t.noReader, decide: t.decide });
      const lines = row.deviations.filter(d => d.symptom === 'elans-down' || d.symptom === 'elan-report-missing');
      seen[name] = { down: lines.some(d => d.detail.includes('RUN-DOCTOR')), revived: !!row.heal?.revive?.some(r => r.address === 'RUN-DOCTOR'), waiting: row.waiting?.['RUN-DOCTOR'] };
    } finally { db.close(); w.close(); }
  }
  expect(seen).toEqual({
    waits: { down: false, revived: false, waiting: new Date(NOW - 35 * 60_000).toISOString() },
    stopped: { down: true, revived: true, waiting: undefined }, failed: { down: true, revived: true, waiting: undefined }, 'never ran': { down: true, revived: true, waiting: undefined },
  });
});

const liveRow = async (w: ReturnType<typeof world>) => {
  const t = await buildLiveTick(hangingIo(w).io);
  return runCeoTick({ root: w.root, nowMs: NOW, version: '0.4.19', door: t.door, detach: t.detach, ports: t.ports, mandate: t.mandate, noReader: t.noReader, decide: t.decide });
};

test('WAITING-IS-NOT-DOWN: with no tick file at all, Elans that only wait are not a missing report · without the waits they are', async () => {
  for (const waits of [true, false]) {
    const w = world(); const db = openTriggerRegistry(w.root);
    try {
      db.exec('CREATE TABLE tick_waits (graph TEXT PRIMARY KEY, since TEXT NOT NULL)');
      for (const [n, graphId] of Object.values(m.revival.triggers!).entries()) {
        if (waits) db.query('INSERT INTO tick_waits VALUES (?, ?)').run(graphId, new Date(NOW - 35 * 60_000).toISOString());
        claimLaunch(db, { runId: `r${n}`, graphId, graphPath: 'x', window: 'w', attempt: 1, launchKey: `k${n}`, timeoutSec: 60, startedAt: new Date(NOW - 42 * 60_000).toISOString(), inputJson: '{}' });
        finishLaunch(db, `r${n}`, 'done', new Date(NOW - 40 * 60_000).toISOString(), null);
      }
      const row = await liveRow(w);
      const known = Object.keys(m.inputs.elan_reports!.elans!).filter(a => m.revival.triggers![a]);
      expect(Object.keys(row.waiting ?? {}).sort()).toEqual(waits ? known.sort() : []);
      expect(row.observe.missing.includes('elan_reports')).toBe(!waits);
    } finally { db.close(); w.close(); }
  }
});

test('WAITING-IS-NOT-DOWN: an unreadable registry hides nothing — an old tick is still down and revived', async () => {
  const w = world();
  try {
    const file = join(w.root, 'loop-agents', m.inputs.elan_reports!.elans!['RUN-DOCTOR']!);
    mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, '{}');
    utimesSync(file, (NOW - 40 * 60_000) / 1000, (NOW - 40 * 60_000) / 1000);
    writeFileSync(join(w.root, 'graph-trigger-registry.db'), 'not a database');
    const row = await liveRow(w);
    expect(row.waiting).toBeUndefined();
    expect(row.deviations.some(d => d.symptom === 'elans-down' && d.detail.includes('RUN-DOCTOR'))).toBe(true);
    expect(row.heal?.revive?.some(r => r.address === 'RUN-DOCTOR')).toBe(true);
  } finally { w.close(); }
});

test('an order refused until its time is over reaches the Director as one card a day', async () => {
  const w = world();
  try {
    const h = hangingIo(w);
    const io = { ...h.io, ps: () => '', cwds: () => [] as string[], git: () => null, spawn: (a: readonly string[]) =>
      a[0] === 'msg' && a[1] === 'post' && !a.includes('decision') ? { status: 1, stdout: '', stderr: 'msg: store busy' } : { status: 0, stdout: 'null', stderr: '' } };
    const carded: string[] = []; const waits: number[] = [];
    for (let k = 0; k < 14; k++) {
      const at = NOW + k * 15 * 60_000;
      allUp(w.root, at);
      const t = await buildLiveTick({ ...io, nowMs: at });
      const row = await runCeoTick({ root: w.root, nowMs: at, version: '0.4.25', door: t.door, detach: t.detach, ports: { ...t.ports, loadPerCpu: () => 0, fedKpi: () => ({ landedPerHour: 0 }) }, mandate: t.mandate, noReader: t.noReader, decide: t.decide });
      waits.push(row.unsent?.length ?? 0);
      carded.push(...(row.undelivered ?? []).filter(x => x.carded).map(x => x.cause));
    }
    expect(waits.slice(0, 4)).toEqual([1, 1, 1, 1]);
    expect(carded).toEqual(['kpi-below-target:lands_per_hour']);
  } finally { w.close(); }
});

test('a Director card that could not go out is asked again on the next tick, also when the tick between them could not decide, and once it is out it is not repeated', async () => {
  const w = world();
  try {
    const h = hangingIo(w);
    let down = true; const cards: string[] = [];
    const io = { ...h.io, ps: () => '', cwds: () => [] as string[], git: () => null, spawn: (a: readonly string[]) => {
      if (a[0] === 'msg' && a[1] === 'post') {
        if (!a.includes('decision') || down) return { status: null, stdout: '', stderr: '' };
        if (a.at(-1)!.includes('was never delivered')) cards.push(a.at(-1)!);
      }
      return { status: 0, stdout: 'null', stderr: '' };
    } };
    const seen: string[] = []; const verdicts: unknown[] = [];
    for (let k = 0; k < 14; k++) {
      const at = NOW + k * 15 * 60_000;
      allUp(w.root, at);
      const mute = seen.length === 1; // this tick has no decision step: the failed card must stay on the row
      if (seen.length === 3) down = false;
      const t = await buildLiveTick({ ...io, nowMs: at });
      const row = await runCeoTick({ root: w.root, nowMs: at, version: '0.4.25', door: t.door, detach: t.detach, ports: { ...t.ports, loadPerCpu: () => 0, fedKpi: () => ({ landedPerHour: 0 }) }, mandate: t.mandate, noReader: t.noReader, ...(mute ? {} : { decide: t.decide }) });
      if (mute) verdicts.push(verifyTick(w.root, t.mandate, at, 30).outcome);
      seen.push(...(row.undelivered ?? []).flatMap(x => x.carded ? ['carded'] : x.cardFailed ? ['failed'] : []));
    }
    expect(seen).toEqual(['failed', 'failed', 'failed', 'carded']);
    expect(verdicts).toEqual(['fail']); // its orders have no exit code, and that is not a success
    expect(cards.length).toBe(1);
  } finally { w.close(); }
});

test('a failed order beside a delivered first one fails the tick · a decline of a resent order is found by its new message id', async () => {
  const w = world();
  try {
    const h = hangingIo(w);
    let post = 0;
    const io = { ...h.io, ps: () => '', cwds: () => [] as string[], git: () => null, spawn: (a: readonly string[]) => {
      if (a[0] === 'msg' && a[1] === 'post') return ++post === 1 ? { status: 0, stdout: 'posted #700', stderr: '' } : { status: null, stdout: '', stderr: '' };
      return { status: 0, stdout: 'null', stderr: '' };
    } };
    allUp(w.root, NOW);
    for (const f of m.inputs.guardian_diagnosis!.files ?? []) rmSync(join(w.root, f), { force: true });
    const t = await buildLiveTick({ ...io, nowMs: NOW });
    const row = await runCeoTick({ root: w.root, nowMs: NOW, version: '0.4.25', door: t.door, detach: t.detach, ports: { ...t.ports, fedKpi: () => ({ landedPerHour: 0 }) }, mandate: t.mandate, noReader: t.noReader, decide: t.decide });
    expect(row.heal?.failed ?? row.heal?.orders?.[0]?.failed).toBeUndefined();
    expect(row.also?.some(x => x.failed || x.orders?.some(o => o.failed))).toBe(true);
    expect(row.rc).not.toBe(0);

    const asked: number[] = [];
    const prev = [{ ...row, heal: null, also: [], resent: [{ owner: 'TC', cause: 'tests-gates', rc: 0, msgId: 912 }] }];
    const facts = liveFacts(w.root, t.mandate, NOW + 60_000, { ...t.ports, loadPerCpu: () => 100, replies: id => { asked.push(id); return [{ body: 'no action', atMs: NOW + 30_000 }]; } }, prev);
    expect(asked).toEqual([912]);
    expect(facts.hq.declines?.map(d => d.cause)).toEqual(['tests-gates']);
    // HQ-LOAD-WATCH-HEALS: the guardian's measure of the origins stands on the facts while it is fresh, and not after
    const file = hqReliefStatePath(w.root); mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, JSON.stringify({ relief: { hosts: {} }, acts: [], retryAt: {}, origins: { at: new Date(NOW).toISOString(), until: new Date(NOW + 60_000).toISOString(), sec: 10, rows: [{ name: 'pool.py', cpuSec: 23, starts: 42 }] } }));
    const origins = (at: number) => liveFacts(w.root, t.mandate, at, { ...t.ports, loadPerCpu: () => 100 }, []).hq.origins;
    expect([origins(NOW), origins(NOW + 60_000)]).toEqual([['pool.py 23s cpu 42 starts'], undefined]);
  } finally { w.close(); }
});

test("OP's own part runs when an order to someone else comes first in the same tick", async () => {
  const w = world();
  try {
    const h = hangingIo(w);
    allUp(w.root, NOW);
    for (const f of m.inputs.guardian_diagnosis!.files ?? []) rmSync(join(w.root, f), { force: true });
    const t = await buildLiveTick({ ...h.io, nowMs: NOW, ps: () => '1 0 100.0 bun test\n', cwds: () => [] as string[], git: () => null, spawn: () => ({ status: 0, stdout: 'null', stderr: '' }) });
    const row = await runCeoTick({ root: w.root, nowMs: NOW, version: '0.4.25', door: t.door, detach: t.detach, ports: t.ports, mandate: t.mandate, noReader: t.noReader, decide: t.decide });
    expect(row.heal?.symptom).toBe('guardian-diagnosis-missing');
    expect(row.also?.find(x => x.symptom === 'hq-overload')?.orders?.length).toBeGreaterThan(0);
    expect(row.decide?.rows.length).toBeGreaterThan(0);
  } finally { w.close(); }
});

test('a figure that cannot be read answers with its last value and its age, to the millisecond of its limit; an answer that is null was read', () => {
  const dir = mkdtempSync(join(tmpdir(), 'op-reads-')), min = 60_000, argv = ['fed', 'kpi', '--json'], cut = 'fed kpi --json: rc 143 · 0 chars of broken JSON';
  const at = (nowMs: number, stdout: string) => tickCalls({ budgetMs: 1000, minCallMs: 1, clock: () => 0, call: () => ({ status: stdout ? 0 : 143, stdout, stderr: '' }), keep: { dir, nowMs, maxAgeMin: 45 } });
  const ask = (nowMs: number, stdout = '') => { const c = at(nowMs, stdout); return [c.kept(argv), c.unread]; };
  try {
    expect(ask(NOW)).toEqual([null, [cut]]); // never read before
    expect(ask(NOW, '{"lands":70}')).toEqual([{ lands: 70 }, []]);
    expect(ask(NOW + 45 * min)).toEqual([{ lands: 70 }, [`${cut} · used the answer of 45 min ago`]]);
    expect(ask(NOW + 45 * min + 1)).toEqual([null, [cut]]);
    const c = at(NOW, 'null');
    c.unread.push('another read failed');
    expect([c.kept(argv), c.unread]).toEqual([null, ['another read failed']]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the live tick steers by the last landing count for its limited time; the check against the CEO direction never uses an old answer', async () => {
  const w = world();
  const tick = async (afterMin: number, up: boolean) => {
    const h = hangingIo(w), lands: (number | null)[] = [], targets: (number | null)[] = [];
    const spawn = (argv: readonly string[]) => ({ status: up ? 0 : 143, stderr: '', stdout: !up ? '' : argv[0] === 'fed' ? '{"landedPerHour":70}' : argv[0] === 'phase' ? '{"active":{"by":"COS","why":"calibration","targets":{"landsPerHour":50}}}'
      : argv[1] === 'checklist' ? '{"items":[{"id":"A","status":"open"},{"id":"B","status":"green"}]}' : 'null' });
    const nowMs = NOW + afterMin * 60_000;
    const t = await buildLiveTick({ ...h.io, nowMs, spawn, ps: () => '', git: () => null, cwds: () => [] as string[] });
    const flow = { ...t.flow!, facts: (n: number | null) => { lands.push(n); const f = t.flow!.facts(n); targets.push(f.phaseLandTarget); return f; } };
    const row = await runCeoTick({ root: w.root, nowMs, version: '0.4.19', door: t.door, detach: t.detach, ports: t.ports, mandate: t.mandate, noReader: t.noReader, decide: t.decide, flow }) as { unread?: string[] };
    if (!t.ports.openCells) throw new Error('live tick must provide openCells');
    return { lands, targets, cells: t.ports.openCells(['A', 'B']), conflict: t.decide.crownConflict({ key: 'test', kind: 'test', subject: 'test', why: 'test', evidence: 'test', source: 'tick' }), kpi: row.unread?.find(u => u.startsWith('fed kpi')) };
  };
  try {
    expect(await tick(0, true)).toEqual({ lands: [70], targets: [50], cells: ['A'], conflict: false, kpi: undefined });
    expect(await tick(23, false)).toEqual({ lands: [70], targets: [50], cells: ['A'], conflict: null, kpi: 'fed kpi --json: rc 143 · 0 chars of broken JSON · used the answer of 23 min ago' });
    expect(await tick(46, false)).toEqual({ lands: [null], targets: [null], cells: [], conflict: null, kpi: 'fed kpi --json: rc 143 · 0 chars of broken JSON' });
  } finally { w.close(); }
});
