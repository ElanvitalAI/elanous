// SIM-WORLD supervisors · HQ-MOVE-TRIGGERS (대표 12-01 13:4x «시뮬 우주 점검 · 이사»).
// The HQ move path as it stands after #41238 · #41258 · #41192 · #41262, in one isolated test universe per seed × engine:
//   T1 MIGRATE   — anonymised 12-01 HQ crontab → `schedule migrate --to-triggers --apply` (temp ops folder) → 68 triggers registered
//                  on both hosts → moved lines commented → crontab = the safety-net tick line → transfer ③ verdict on that crontab.
//   T2 PLANNED   — home holds the lease: the registry tick (hqGate = the real cron fence) runs the hq share on home only, host share
//                  on both → planned partial promote (production transferHq/promoteHq) → next tick hq share on the standby only →
//                  writes on the standby · 0 double writes · handback (tier-1 return) → hq share home again · 0 lost writes.
//   T3 EMERGENCY — home vanishes: the standby's heartbeat records «holder unreachable», the arbiter's dual detection moves the
//                  lease, the standby's next heartbeat runs the partial promotion on itself → next tick hq share on the standby only;
//                  the old home, back, stays fenced (0 hq runs).
// The engine (legacy · graph) changes nothing on this path: the tick, the fence and the transfer are the same code for both.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { hqArbiterCheck, hqFenceDecision, hqHeartbeat, hqLease } from '../../../hq/hq.js';
import { cronFenceVerdict } from '../../../hq/fence-audit.js';
import { fileLeaseStore, parseLease } from '../../../hq/lease.js';
import { tickGateFrom } from '../../../hq/tick-gate.js';
import { migrateCrontabToTriggers } from '../../../loops/host-schedule-migrate.js';
import { appendTriggerEvent } from '../../../loops/trigger-events.js';
import { parsePredicate, type ConditionProbes } from '../../../loops/trigger-conditions.js';
import { listTriggers, openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers, triggerScope, triggersForEvent,
  type HqTickGate, type TriggerDecl } from '../../../loops/trigger-registry.js';
import { runHqPartialPromoteSimulation, type HqHost } from '../../hq-partial-promote-sim.js';
import type { SimWorldEngine, SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const FIXTURE = join(REPO, 'src', 'loops', '__fixtures__', 'crontab-hq-1201.txt');

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });

interface Migrated { decls: TriggerDecl[]; crontabAfter: string; liveAfter: string[]; summary: Record<string, number> }

/** T1 body: apply the anonymised crontab into a temp ops folder, comment out what moved, keep the tick line. */
function migrate(root: string): Migrated {
  const crontab = readFileSync(FIXTURE, 'utf8');
  const ops = join(root, 'ops-triggers');
  const report = migrateCrontabToTriggers({ crontab, dirs: { repo: ops, ops }, home: '/home/op' });
  const moved = new Set(report.rows.filter(r => r.graphId || r.bucket === 'retire').map(r => r.line));
  const lines = crontab.split('\n');
  const crontabAfter = lines.map((line, i) => moved.has(i + 1) && line.trim() && !line.trimStart().startsWith('#') ? `# moved-to-trigger ${line}` : line).join('\n');
  // Runbook step 1 (HOST-SCHEDULE-INTERNAL §5): the tick line loses its hq-fence wrapper and gains --if-stale 100.
  const tickLine = '*/2 * * * * cd {runtimeRoot} && bun bin/elanous.mjs loop trigger tick --state-root {home}/.elanous --if-stale 100 --json >/dev/null 2>&1 # elanous-loop=graph-trigger-tick';
  const rewritten = crontabAfter.split('\n').map(l => !l.trimStart().startsWith('#') && /\bloop trigger tick\b/.test(l) ? tickLine : l).join('\n');
  const isEnv = (l: string) => /^[A-Z_][A-Z0-9_]*=/.test(l.trim());
  const liveAfter = rewritten.split('\n').filter(l => l.trim() && !l.trimStart().startsWith('#') && !isEnv(l));
  return { decls: report.written.map(file => readTriggerDecl(file, REPO)), crontabAfter: rewritten, liveAfter, summary: report.summary as unknown as Record<string, number> };
}
interface TickCount { hq: number; host: number; fenced: boolean }

/** One registry tick on one host with the given gate (what liveHqTickGate returns there). Counts fires by scope. */
async function tickOnce(dbDir: string, decls: readonly TriggerDecl[], at: Date, gate: HqTickGate, stateRoot: string): Promise<TickCount> {
  const db = openTriggerRegistry(dbDir);
  try {
    for (const d of decls) registerTrigger(db, d, { now: new Date(at.getTime() - 60_000), update: true });
    const out: TickCount = { hq: 0, host: 0, fenced: false };
    const events = await tickTriggers(db, {
      now: () => at, vars: { seatState: join(stateRoot, 'seat'), stateRoot },
      runGraph: async (row, _input, runId) => { out[triggerScope(row)] += 1; return { status: 'done', runId }; },
      postCard: async () => 'card', scheduleAction: async () => {},
      hqGate: () => tickGateFrom({ arbiter: 'local', hostName: 'sim' }, () => gate),
    });
    out.fenced = events.some(e => e.event === 'hq-fenced');
    return out;
  } finally { db.close(); }
}

/** Every trigger due at the same minute, so each tick looks at the whole hq ⊕ host share (cron text is not under test here). */
const everyMinute = (decls: readonly TriggerDecl[]): TriggerDecl[] => decls.map(d => ({ ...d, cron: '* * * * *' }));

async function runMigrate(ctx: SimWorldScenarioContext, seed: number, engine: SimWorldEngine): Promise<SimWorldScenarioOutcome | null> {
  const t0 = performance.now();
  const root = join(ctx.universeRoot, `t1-${engine}-s${seed}`);
  mkdirSync(root, { recursive: true });
  const m = migrate(root);
  const scopes = { hq: m.decls.filter(d => triggerScope(d) === 'hq').length, host: m.decls.filter(d => triggerScope(d) === 'host').length };
  if (m.decls.length !== 68 || scopes.hq !== 63 || scopes.host !== 5) return fail('migrate-counts', { seed, engine, n: m.decls.length, scopes, summary: m.summary });
  if (m.liveAfter.length !== 1 || !/\bloop trigger tick\b/.test(m.liveAfter[0]!)) return fail('crontab-not-one-tick-line', { seed, engine, live: m.liveAfter });
  // Register on both hosts' registries (the standby gets the same ops folder through the seat-state mirror).
  for (const host of ['home', 'standby']) {
    const db = openTriggerRegistry(join(root, `reg-${host}`));
    try { for (const d of m.decls) registerTrigger(db, d); } finally { db.close(); }
  }
  const verdict = cronFenceVerdict(m.crontabAfter, []);
  ctx.recorder.event('hq-move-triggers:migrate', { seed, engine, triggers: m.decls.length, ...scopes, live: m.liveAfter.length,
    transfer3: verdict.measurement, ms: Math.round(performance.now() - t0) });
  // transfer ③ on the migrated crontab: the heartbeat moved to a host trigger, so the crontab has no `hq heartbeat` line.
  if (!verdict.ok) return fail('transfer3-needs-heartbeat-line', verdict.measurement);
  return null;
}

async function runPlanned(ctx: SimWorldScenarioContext, seed: number, engine: SimWorldEngine): Promise<SimWorldScenarioOutcome | null> {
  const root = join(ctx.universeRoot, `t2-${engine}-s${seed}`);
  mkdirSync(root, { recursive: true });
  const m = migrate(root);
  const decls = everyMinute(m.decls);
  // Transfer ③ is fed the crontab the runbook keeps (tick ⊕ heartbeat — see T1 for the tick-only verdict).
  const keep = `${m.liveAfter.join('\n')}\n*/10 * * * * elanous hq heartbeat\n`;
  const gates: Array<{ phase: string; home: HqTickGate; standby: HqTickGate }> = [];
  const t0 = performance.now();
  // The return-sync source path accepts [A-Za-z0-9./:_-] only; the kernel's scenario dir carries `@engine`, so the world sits in tmp.
  const world = mkdtempSync(join(tmpdir(), `hq-move-trig-${engine}-s${seed}-`));
  const sim = runHqPartialPromoteSimulation(join(world, 'w'), seed, {
    crontab: keep,
    onPhase: (phase, fence) => gates.push({ phase, home: fence('hq-home'), standby: fence('hq-standby') }),
  });
  const ms = Math.round(performance.now() - t0);
  rmSync(world, { recursive: true, force: true });
  const ticks: Record<string, { home: TickCount; standby: TickCount }> = {};
  let minute = Date.parse('2026-12-07T00:00:10Z');
  for (const g of gates) {
    minute += 60_000;
    const at = new Date(minute);
    ticks[g.phase] = {
      home: await tickOnce(join(root, 'reg-home'), decls, at, g.home, join(root, 'state-home')),
      standby: await tickOnce(join(root, 'reg-standby'), decls, at, g.standby, join(root, 'state-standby')),
    };
  }
  ctx.recorder.event('hq-move-triggers:planned', { seed, engine, written: sim.written, lost: sim.lost.length, doubleWrites: sim.doubleWrites,
    standbyAfterRelease: sim.standbyWritesAfterRelease, phasesMs: Object.fromEntries(Object.entries(sim.phases).map(([k, v]) => [k, Math.round(v)])), ms, ticks });
  if (!sim.pass) return fail('planned-move', { seed, engine, failures: sim.failures, lost: sim.lost, doubleWrites: sim.doubleWrites, steps: sim.steps });
  const want: Record<string, [number, number]> = { before: [63, 0], promoted: [0, 63], standby: [0, 63], handback: [63, 0], after: [63, 0] };
  for (const [phase, [homeHq, standbyHq]] of Object.entries(want)) {
    const t = ticks[phase];
    if (!t || t.home.hq !== homeHq || t.standby.hq !== standbyHq || t.home.host !== 5 || t.standby.host !== 5)
      return fail('hq-share-not-with-lease', { seed, engine, phase, tick: t });
  }
  // No baton left: after handback the standby is fenced and the lease carries no emergency marker.
  const last = gates.find(g => g.phase === 'after');
  if (!last || last.standby.run || !last.home.run) return fail('baton-left', { seed, engine, last });
  return null;
}

async function runEmergency(ctx: SimWorldScenarioContext, seed: number, engine: SimWorldEngine): Promise<SimWorldScenarioOutcome | null> {
  const root = mkdtempSync(join(ctx.universeRoot, `t3-${engine}-s${seed}-`));
  const m = migrate(root);
  const decls = everyMinute(m.decls);
  let now = 1_800_000_000 + seed * 1000;
  const store = fileLeaseStore(join(root, 'arbiter', 'lease.json'), () => now);
  let homeUp = true;
  const probe = { ping: (h: string) => h !== 'hq-home' || homeUp, health: (h: string) => h !== 'hq-home' || homeUp };
  const promoted: string[] = [];
  const config = { arbiter: 'hq-arbiter', standby: 'hq-standby', ttlSeconds: 300, autoPromote: { enabled: true, streak: 3 } };
  const deps = (me: HqHost | 'hq-arbiter') => {
    writeFileSync(join(root, `${me}.host`), `${me}\n`);
    return { config: { ...config, hostName: me }, store, probe, hostPath: join(root, `${me}.host`), localPath: join(root, `${me}.local.json`),
      seenPath: join(root, `${me}.seen`), now: () => now, log: () => {}, promotionMarkerDir: join(root, `${me}.markers`),
      ssh: () => ({ status: 255, stdout: '', stderr: 'sim: no ssh' }),
      promote: (host: string) => { promoted.push(host); return { ok: true, apply: true, host, lines: [{ step: '③ copy to promotion universe', status: 'done' as const, measurement: 'sim', command: 'sim' }] }; } };
  };
  const gate = (h: HqHost): HqTickGate => { const d = hqFenceDecision('cron', deps(h)); return { run: d.run, reason: d.reason, ...(d.holder ? { holder: d.holder } : {}), ...(d.generation !== undefined ? { generation: d.generation } : {}) }; };
  if (!hqLease('acquire', deps('hq-home'), { host: 'hq-home' }).ok) return fail('seed-lease', { seed, engine });
  hqHeartbeat(deps('hq-standby'));
  let minute = Date.parse('2026-12-07T01:00:10Z');
  const tick = async (label: string) => {
    minute += 60_000;
    return { label, home: await tickOnce(join(root, 'reg-home'), decls, new Date(minute), homeUp ? gate('hq-home') : { run: false, reason: 'host-down' }, join(root, 's-home')),
      standby: await tickOnce(join(root, 'reg-standby'), decls, new Date(minute), gate('hq-standby'), join(root, 's-standby')) };
  };
  const t0 = performance.now();
  const before = await tick('before');
  homeUp = false; // home vanishes
  let checks = 0;
  for (; checks < 10; checks++) {
    now += 600;
    hqHeartbeat(deps('hq-standby')); // standby view: holder unreachable
    const a = hqArbiterCheck(deps('hq-arbiter'));
    if (a.promoted) break;
  }
  now += 60;
  const hb = hqHeartbeat(deps('hq-standby')) as { outcome: string; partialPromotion?: { ok: boolean } };
  const after = await tick('after-promote');
  homeUp = true; // the old home comes back: it must stay fenced
  const back = await tick('home-back');
  const lease = parseLease(store.read().raw);
  const ms = Math.round(performance.now() - t0);
  ctx.recorder.event('hq-move-triggers:emergency', { seed, engine, checks: checks + 1, lease: `${lease?.holder}@${lease?.generation}`, partial: hb.partialPromotion?.ok ?? null, promoted, ms,
    ticks: { before, after, back } });
  if (before.home.hq !== 63 || before.standby.hq !== 0) return fail('emergency-before', { seed, engine, before });
  if (lease?.holder !== 'hq-standby' || lease.generation !== 2) return fail('emergency-lease-not-moved', { seed, engine, lease, checks });
  if (hb.partialPromotion?.ok !== true || promoted.join() !== 'hq-standby') return fail('emergency-partial-not-run', { seed, engine, hb, promoted });
  if (after.standby.hq !== 63 || after.home.hq !== 0 || after.standby.host !== 5) return fail('emergency-hq-share', { seed, engine, after });
  if (back.home.hq !== 0 || back.standby.hq !== 63 || back.home.host !== 5) return fail('emergency-old-home-not-fenced', { seed, engine, back });
  rmSync(root, { recursive: true, force: true });
  return null;
}


// ── T4 EVENT — «mshq unhealthy» synthetic event through the one event door → the system moves itself (대표 12-01 14:3x) ──────────
// Door = the production event ledger (`eln loop trigger emit hq.unhealthy --data host=… reason=…` → appendTriggerEvent ⊕
// triggersForEvent ⊕ tick --only). The waiting trigger is a sim declaration (scope host — the standby must act while the home is
// the sick one); production has no such trigger yet. Its graph decides: reason=maint-drill → planned partial promote (A0–A3) ·
// otherwise → only the arbiter's dual detection may move the lease (an event alone never promotes) — a short delay or a
// reachable home = no move (false-alarm guard).

const EVENT_TRIGGER = 'hq-unhealthy-self-move';

interface EmergencyRun { checks: number; promoted: boolean; holder: string; generation: number; partial: boolean | null; ms: number;
  hqAfter: { home: number; standby: number } }

/** Arbiter ⊕ heartbeats for `downChecks` rounds of 10 min with the home unreachable (0 = reachable), then one standby heartbeat. */
async function emergencyRun(root: string, seed: number, downChecks: number, decls: readonly TriggerDecl[]): Promise<EmergencyRun> {
  mkdirSync(root, { recursive: true });
  const t0 = performance.now();
  let now = 1_800_000_000 + seed * 1000;
  const store = fileLeaseStore(join(root, 'arbiter', 'lease.json'), () => now);
  let homeUp = true;
  const probe = { ping: (h: string) => h !== 'hq-home' || homeUp, health: (h: string) => h !== 'hq-home' || homeUp };
  const promotedOn: string[] = [];
  const config = { arbiter: 'hq-arbiter', standby: 'hq-standby', ttlSeconds: 300, autoPromote: { enabled: true, streak: 3 } };
  const deps = (me: HqHost | 'hq-arbiter') => {
    writeFileSync(join(root, `${me}.host`), `${me}\n`);
    return { config: { ...config, hostName: me }, store, probe, hostPath: join(root, `${me}.host`), localPath: join(root, `${me}.local.json`),
      seenPath: join(root, `${me}.seen`), now: () => now, log: () => {}, promotionMarkerDir: join(root, `${me}.markers`),
      ssh: () => ({ status: 255, stdout: '', stderr: 'sim: no ssh' }),
      promote: (host: string) => { promotedOn.push(host); return { ok: true, apply: true, host, lines: [{ step: '③ copy to promotion universe', status: 'done' as const, measurement: 'sim', command: 'sim' }] }; } };
  };
  hqLease('acquire', deps('hq-home'), { host: 'hq-home' });
  hqHeartbeat(deps('hq-standby'));
  let checks = 0; let promoted = false;
  homeUp = downChecks === 0;
  for (let i = 0; i < Math.max(downChecks, 3); i++) {
    if (i >= downChecks) homeUp = true; // a short delay ends: the home answers again
    now += 600; checks++;
    if (homeUp) hqHeartbeat(deps('hq-home'));
    hqHeartbeat(deps('hq-standby'));
    if (hqArbiterCheck(deps('hq-arbiter')).promoted) { promoted = true; break; }
  }
  now += 60;
  const hb = hqHeartbeat(deps('hq-standby')) as { partialPromotion?: { ok: boolean } };
  const gate = (h: HqHost): HqTickGate => { const d = hqFenceDecision('cron', deps(h)); return { run: d.run, reason: d.reason }; };
  const at = new Date(Date.parse('2026-12-07T02:00:10Z') + seed * 60_000);
  const home = await tickOnce(join(root, 'reg-home'), decls, at, homeUp ? gate('hq-home') : { run: false, reason: 'host-down' }, join(root, 's-home'));
  const standby = await tickOnce(join(root, 'reg-standby'), decls, at, gate('hq-standby'), join(root, 's-standby'));
  const lease = parseLease(store.read().raw);
  return { checks, promoted, holder: lease?.holder ?? 'none', generation: lease?.generation ?? 0, partial: hb.partialPromotion?.ok ?? null,
    ms: Math.round(performance.now() - t0), hqAfter: { home: home.hq, standby: standby.hq } };
}

interface EventCase { reason: string; drill: boolean; downChecks: number }

async function runEventCase(root: string, seed: number, engine: SimWorldEngine, c: EventCase, decls: readonly TriggerDecl[]) {
  const stateRoot = join(root, 'standby-state');
  mkdirSync(stateRoot, { recursive: true });
  const ledger = join(stateRoot, 'loops', 'trigger-events.jsonl');
  const db = openTriggerRegistry(stateRoot);
  const humanCommands: string[] = [];
  const marks: Record<string, number> = {};
  const t0 = performance.now();
  const mark = (k: string) => { marks[k] = Math.round(performance.now() - t0); };
  let outcome: { path: 'planned' | 'emergency' | 'none'; planned?: ReturnType<typeof runHqPartialPromoteSimulation>; plannedTicks?: Record<string, { home: TickCount; standby: TickCount }>;
    emergency?: EmergencyRun } = { path: 'none' };
  try {
    registerTrigger(db, { graphId: EVENT_TRIGGER, file: `graphs/triggers/${EVENT_TRIGGER}.yaml`, owner: 'OP', supervisor: 'guardian', scope: 'host',
      condition: { predicate: parsePredicate({ kind: 'event', ledger: '{stateRoot}/loops/trigger-events.jsonl', match: { topic: 'hq.unhealthy' } }), cooldownMin: 0, onMaxWait: 'fire' },
      goal: { kind: 'file-mtime', path: `{stateRoot}/${EVENT_TRIGGER}.stamp` }, goalDeadlineMin: 30, maxAttempts: 1, backoffSec: [60], cutoverAfter: 0, staleAfterMin: 30 });
    // inject: what `eln loop trigger emit hq.unhealthy --data host=hq-home reason=<r>` writes and ticks
    const at = new Date(Date.parse('2026-12-07T03:00:00Z') + seed * 60_000);
    const row = appendTriggerEvent(ledger, 'hq.unhealthy', { host: 'hq-home', reason: c.reason }, at);
    mark('inject');
    const expand = (t: string) => t.replaceAll('{stateRoot}', stateRoot);
    const ids = triggersForEvent(listTriggers(db), ledger, row, expand);
    mark('detect');
    await tickTriggers(db, {
      now: () => new Date(at.getTime() + 5_000), vars: { seatState: join(root, 'seat'), stateRoot },
      probes: { now: () => new Date(at.getTime() + 5_000), readLines: (f: string) => { try { return readFileSync(f, 'utf8').trim().split('\n').filter(Boolean); } catch { return []; } },
        watch: async () => null, mtimeMs: () => null, readJson: () => null, cells: async () => [], idleSeats: async () => [],
        landedCount: async () => 0, handsUpCount: async () => 0 } as unknown as ConditionProbes,
      postCard: async () => { humanCommands.push('card'); return 'card'; }, scheduleAction: async () => {},
      hqGate: () => ({ run: false, reason: 'not-holder', holder: 'hq-home' }), // the standby is not the holder: the host-scoped trigger runs anyway
      runGraph: async (_row, _input, runId) => {
        mark('decide');
        if (c.drill && row.reason === 'maint-drill') {
          const world = mkdtempSync(join(tmpdir(), `hq-move-ev-${engine}-s${seed}-`));
          const gates: Array<{ phase: string; home: HqTickGate; standby: HqTickGate }> = [];
          const keep = '*/2 * * * * bun bin/elanous.mjs loop trigger tick --if-stale 100 --json # elanous-loop=graph-trigger-tick\n*/10 * * * * elanous hq heartbeat\n';
          const planned = runHqPartialPromoteSimulation(join(world, 'w'), seed, { crontab: keep, onPhase: (phase, fence) => {
            gates.push({ phase, home: fence('hq-home'), standby: fence('hq-standby') }); if (phase === 'promoted') mark('promoted'); } });
          rmSync(world, { recursive: true, force: true });
          const plannedTicks: Record<string, { home: TickCount; standby: TickCount }> = {};
          let minute = at.getTime() + 60_000;
          for (const g of gates) {
            minute += 60_000;
            plannedTicks[g.phase] = { home: await tickOnce(join(root, 'p-home'), decls, new Date(minute), g.home, join(root, 'ps-home')),
              standby: await tickOnce(join(root, 'p-standby'), decls, new Date(minute), g.standby, join(root, 'ps-standby')) };
          }
          outcome = { path: 'planned', planned, plannedTicks };
        } else {
          const emergency = await emergencyRun(join(root, 'emergency'), seed, c.downChecks, decls);
          if (emergency.promoted) mark('promoted');
          outcome = { path: emergency.promoted ? 'emergency' : 'none', emergency };
        }
        writeFileSync(join(stateRoot, `${EVENT_TRIGGER}.stamp`), runId);
        return { status: 'done', runId };
      },
    }, { only: EVENT_TRIGGER });
    mark('end');
    return { ids, marks, humanCommands, outcome };
  } finally { db.close(); }
}

async function runEvent(ctx: SimWorldScenarioContext, seed: number, engine: SimWorldEngine): Promise<SimWorldScenarioOutcome | null> {
  const root = mkdtempSync(join(tmpdir(), `hq-move-event-${engine}-s${seed}-`));
  try {
    const m = migrate(root);
    const decls = everyMinute(m.decls);
    const drill = await runEventCase(join(root, 'drill'), seed, engine, { reason: 'maint-drill', drill: true, downChecks: 0 }, decls);
    const outage = await runEventCase(join(root, 'outage'), seed, engine, { reason: 'outage', drill: false, downChecks: 3 }, decls);
    const noMark = await runEventCase(join(root, 'nomark'), seed, engine, { reason: 'slow', drill: false, downChecks: 0 }, decls);
    const short = await runEventCase(join(root, 'short'), seed, engine, { reason: 'slow', drill: false, downChecks: 2 }, decls);
    const p = drill.outcome.planned;
    ctx.recorder.event('hq-move-triggers:event', { seed, engine,
      drill: { ids: drill.ids, marks: drill.marks, human: drill.humanCommands.length, path: drill.outcome.path, written: p?.written, lost: p?.lost.length, doubleWrites: p?.doubleWrites,
        phasesMs: p ? Object.fromEntries(Object.entries(p.phases).map(([k, v]) => [k, Math.round(v)])) : null,
        ticks: drill.outcome.plannedTicks && Object.fromEntries(Object.entries(drill.outcome.plannedTicks).map(([k, v]) => [k, `${v.home.hq}/${v.standby.hq}`])) },
      outage: { marks: outage.marks, human: outage.humanCommands.length, path: outage.outcome.path, e: outage.outcome.emergency },
      noMark: { path: noMark.outcome.path, e: noMark.outcome.emergency }, short: { path: short.outcome.path, e: short.outcome.emergency } });
    if (drill.ids.join() !== EVENT_TRIGGER) return fail('event-not-detected', { seed, engine, ids: drill.ids });
    if (drill.outcome.path !== 'planned' || !p?.pass) return fail('drill-not-planned', { seed, engine, path: drill.outcome.path, failures: p?.failures, lost: p?.lost });
    const t = drill.outcome.plannedTicks!;
    if (t.promoted?.standby.hq !== 63 || t.promoted.home.hq !== 0 || t.after?.home.hq !== 63 || t.after.standby.hq !== 0)
      return fail('drill-hq-share', { seed, engine, ticks: t });
    const e = outage.outcome.emergency;
    if (outage.outcome.path !== 'emergency' || !e || e.holder !== 'hq-standby' || e.partial !== true || e.hqAfter.standby !== 63 || e.hqAfter.home !== 0)
      return fail('outage-not-emergency', { seed, engine, outage: outage.outcome });
    for (const [name, c] of [['no-mark', noMark], ['short-delay', short]] as const) {
      const x = c.outcome.emergency;
      if (c.outcome.path !== 'none' || !x || x.holder !== 'hq-home' || x.generation !== 1 || x.hqAfter.home !== 63 || x.hqAfter.standby !== 0)
        return fail('false-alarm-promoted', { seed, engine, case: name, outcome: c.outcome });
    }
    if (drill.humanCommands.length + outage.humanCommands.length !== 0) return fail('human-command', { seed, engine, drill: drill.humanCommands, outage: outage.humanCommands });
    return null;
  } finally { rmSync(root, { recursive: true, force: true }); }
}

const scene = (id: string, title: string, body: typeof runMigrate): SimWorldScenario => ({
  id, title,
  async run(ctx) {
    const out = await body(ctx, ctx.seed, ctx.engine);
    if (out) return out;
    ctx.recorder.event('hq-move-triggers:done', { scenario: ctx.scenarioId, seed: ctx.seed, engine: ctx.engine });
    return { ok: true };
  },
});

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scene('HQ-MOVE-TRIGGERS-MIGRATE', 'anonymised 12-01 HQ crontab → migrate --to-triggers --apply (temp ops) → 68 triggers on both hosts · crontab = tick line · transfer ③ verdict', runMigrate),
  scene('HQ-MOVE-TRIGGERS-PLANNED', 'planned partial promote ⊕ handback with the registry tick: hq share follows the lease in one tick · host share everywhere · 0 double writes · 0 lost', runPlanned),
  scene('HQ-MOVE-EVENT-SELF-MOVE', '«home unhealthy» synthetic event through the event door → maint-drill = planned promote ⊕ handback · outage = dual detection emergency promote · no mark / short delay = no move · 0 human commands', runEvent),
  scene('HQ-MOVE-TRIGGERS-EMERGENCY', 'home vanishes → dual detection moves the lease → standby heartbeat partial promotion → hq share on the standby · old home fenced on return', runEmergency),
];
