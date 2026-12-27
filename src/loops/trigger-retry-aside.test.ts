// RAIL-OLD-RETRY-STEPS-ASIDE: on 12-23 at 09:45 a retry of «HQ only» from 08:37 ran before the new request «HQ and 13 servers».
// The scenes run the shipped rail declaration through the real tick, event ledger and CLI. Only the graph run is played.
import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Command } from 'commander';
import { registerTriggerCommands } from './trigger-cli.js';
import { defaultConditionProbes } from './trigger-conditions.js';
import { appendTriggerEvent, triggerEventLedgerPath } from './trigger-events.js';
import { runGitCommand } from '../git-fs/runner.js';
import { spawnElanousSync } from '../instance/spawn-elanous.js';
import { observeCoordinatorOrgan } from '../kit/elan-organ/coordinator-observe.js';
import { loadIncidentPolicy } from '../kit/incident/index.js';
import { runFlowAudit } from '../kit/op-mandate/flow-audit-live.js';
import { buildLiveTick } from '../kit/op-mandate/live.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, setTriggerStage, tickTriggers } from './trigger-registry.js';

const REPO = resolve(import.meta.dir, '../..');
const T0 = Date.parse('2026-12-23T00:00:00Z');
const at = (min: number) => new Date(T0 + min * 60_000);
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function world() {
  const dir = mkdtempSync(join(tmpdir(), 'retry-aside-')); dirs.push(dir);
  const db = openTriggerRegistry(dir, REPO);
  registerTrigger(db, readTriggerDecl('graphs/ops/rail.yaml', REPO), { now: at(-1), packageRoot: REPO });
  setTriggerStage(db, 'rail', 'live', at(-1));
  const runs: string[] = [];
  const outcome = { fail: true, error: 'install: no GREEN main check' };
  const rows = () => db.query("SELECT window, status, attempt, error, event_input FROM graph_trigger_fires WHERE graph_id = 'rail' ORDER BY window")
    .all() as { window: string; status: string; attempt: number; error: string | null; event_input: string }[];
  const row = (min: number) => rows().find(r => r.window === at(min).toISOString())!;
  const tick = (min: number) => tickTriggers(db, {
    now: () => at(min), vars: { stateRoot: dir, seatState: join(dir, 'seat') }, probes: { ...defaultConditionProbes(), now: () => at(min) },
    runLiveness: async () => ({ alive: true, startedAt: at(min).toISOString(), why: 'the scene says so' }),
    runGraph: async (_decl, input, runId) => {
      runs.push(String((JSON.parse(rows().find(r => r.window === input.window)!.event_input) as { why: string }).why));
      return outcome.fail ? { status: 'failed', runId, error: outcome.error } : { status: 'done', runId };
    },
    postCard: async () => 'card', scheduleAction: async () => {},
  }, { only: 'rail' });
  return { dir, db, runs, outcome, rows, row, tick,
    ask: (min: number, why: string, fields: Record<string, string> = {}) => appendTriggerEvent(triggerEventLedgerPath(dir), 'rail.now', { why, actor: 'OP', ...fields }, at(min)),
    /** Another rail run holds the graph from `min` until `end()`. */
    busy: (min: number) => {
      db.run(`INSERT INTO graph_trigger_fires (graph_id, window, stage, status, attempt, run_id, updated_at) VALUES ('rail', ?, 'live', 'running', 1, 'busy', ?)`, [at(min).toISOString(), at(min).toISOString()]);
      return { end: () => db.run("UPDATE graph_trigger_fires SET status = 'done' WHERE run_id = 'busy'") };
    },
    cli: async (...args: string[]) => {
      const program = new Command().exitOverride();
      registerTriggerCommands(program.command('loop'), { root: REPO, stateRoot: dir, now: () => at(30) });
      try { await program.parseAsync(['loop', 'trigger', 'drop-retry', 'rail', ...args, '--json'], { from: 'user' }); return Number(process.exitCode ?? 0); }
      finally { process.exitCode = 0; }
    } };
}

// RAIL-NAMED-REQUEST-FIRST: on 12-23 at 10:38:47 an automatic request came 11 s after an approved one, and the newest won.
test('an automatic request never overtakes an approved one, and does not install a second time after it', async () => {
  const w = world(); w.outcome.fail = false;
  try {
    const run = w.busy(0);
    w.ask(1, 'approved', { hosts: 'mshq aws8', expected_sha: 'a'.repeat(40) });
    w.ask(2, 'automatic'); w.ask(3, 'automatic, one commit', { expected_sha: 'b'.repeat(40) });
    await w.tick(4); expect(w.runs).toEqual([]);
    run.end();
    for (const m of [5, 6, 20, 40]) await w.tick(m);
    expect(w.runs).toEqual(['approved']);
    w.ask(41, 'automatic, later'); await w.tick(42);
    expect(w.runs).toEqual(['approved', 'automatic, later']);
  } finally { w.db.close(); }
});

// RAIL-REFUSED-NOT-RETRIED: 12-23 14:35 refused, 14:52 tried again by itself, and a small build nobody had asked for went out before the vote.
test('a request refused for a missing decision is not tried again: the decision sends the next one', async () => {
  const w = world(); w.outcome.error = 'graph run failed: install: rail run: LandingDecisionRefusal: missing landing decision for a..b. Check rail-on-condition and rail-on-landing.jsonl.';
  try {
    w.ask(0, 'automatic'); await w.tick(1);
    expect(w.rows()).toMatchObject([{ status: 'stale-skipped', attempt: 1, error: expect.stringContaining('refused, not tried again') }]);
    w.outcome.fail = false;
    for (const m of [17, 40, 90]) await w.tick(m);
    expect(w.runs).toEqual(['automatic']);
    w.ask(91, 'the card was answered'); await w.tick(92);
    expect(w.runs).toEqual(['automatic', 'the card was answered']);
  } finally { w.db.close(); }
});

test('a run that failed for another reason is still tried again', async () => {
  const w = world();
  try {
    w.ask(0, 'automatic'); await w.tick(1);
    expect(w.rows()).toMatchObject([{ status: 'retry-wait', attempt: 1 }]);
    w.outcome.fail = false; await w.tick(17);
    expect(w.runs).toEqual(['automatic', 'automatic']);
  } finally { w.db.close(); }
});

test('an approved request that cannot start for an hour gives way, and the run says why', async () => {
  const w = world(); w.outcome.fail = false;
  try {
    const run = w.busy(0);
    w.ask(1, 'approved', { hosts: 'mshq aws8', expected_sha: 'a'.repeat(40) }); w.ask(2, 'automatic', { actor: 'graph:rail-on-landing/GUARDIAN' });
    await w.tick(59); run.end();
    await w.tick(62);
    expect(w.runs).toEqual(['automatic']);
    const { reason } = w.db.query("SELECT reason FROM graph_trigger_fires WHERE graph_id = 'rail' AND event_input IS NOT NULL").get() as { reason: string };
    expect(reason).toContain('could not start for 60 min and gave way');
  } finally { w.db.close(); }
});

test('the newest of two approved requests wins, and an old one alone still runs', async () => {
  const w = world(); w.outcome.fail = false;
  try {
    const run = w.busy(0);
    w.ask(1, 'approved', { hosts: 'mshq', expected_sha: 'a'.repeat(40) }); w.ask(2, 'approved again', { hosts: 'mshq', expected_sha: 'b'.repeat(40) });
    run.end(); await w.tick(3);
    const again = w.busy(4); w.ask(5, 'alone', { hosts: 'mshq', expected_sha: 'c'.repeat(40) });
    again.end(); await w.tick(90);
    expect(w.runs).toEqual(['approved again', 'alone']);
  } finally { w.db.close(); }
});

test('an approved and an automatic request of the very moment the run starts: one install, also after the hour', async () => {
  const w = world(); w.outcome.fail = false;
  try {
    w.ask(1, 'automatic'); w.ask(1, 'approved', { hosts: 'mshq', expected_sha: 'a'.repeat(40) }); w.ask(1, 'automatic, last');
    await w.tick(1);
    // The run leaves its proof, or its own goal check would try it again after an hour.
    const checked = join(w.dir, 'ops-graphs/rail.checked');
    mkdirSync(join(w.dir, 'ops-graphs'), { recursive: true }); writeFileSync(checked, ''); utimesSync(checked, at(2), at(2));
    for (const m of [2, 30, 62, 80]) await w.tick(m);
    expect(w.runs).toEqual(['approved']);
  } finally { w.db.close(); }
});

test('a newer request that names every host of an old retry runs first, and the old one never runs', async () => {
  const w = world();
  try {
    w.ask(0, 'hq only', { hosts: 'mshq' });
    await w.tick(0);
    expect(w.row(0)).toMatchObject({ status: 'retry-wait', attempt: 1 });
    const run = w.busy(1);
    w.ask(5, 'hq and servers', { hosts: 'aws8 mshq aws9' });
    await w.tick(20); // the retry is due, a run is on
    expect(w.row(0)).toMatchObject({ status: 'stale-skipped', attempt: 1 });
    expect(w.row(0).error).toContain('names every host of this one');
    run.end(); w.outcome.fail = false;
    await w.tick(21); await w.tick(22);
    expect(w.runs).toEqual(['hq only', 'hq and servers']);
  } finally { w.db.close(); }
});

test('a narrower or a pinned request never displaces a wider one', async () => {
  const w = world();
  try {
    w.ask(0, 'every host');
    await w.tick(0);
    const run = w.busy(1);
    w.ask(5, 'hq only', { hosts: 'mshq' });
    await w.tick(20);
    expect(w.row(0).status).toBe('retry-wait');
    w.ask(21, 'every host, one commit', { expected_sha: 'a'.repeat(40) });
    await w.tick(22);
    expect(w.row(0).status).toBe('retry-wait');
    run.end(); w.outcome.fail = false;
    await w.tick(23);
    expect(w.runs.slice(0, 2)).toEqual(['every host', 'every host']);
  } finally { w.db.close(); }
});

test('of two retries the one a later request covered steps aside, the wider one stays', async () => {
  const w = world();
  try {
    w.ask(0, 'hq only', { hosts: 'mshq' }); await w.tick(0);
    w.ask(1, 'hq and aws8', { hosts: 'mshq aws8' }); await w.tick(2);
    expect(w.runs).toEqual(['hq only', 'hq and aws8']);
    expect(w.row(0).status).toBe('stale-skipped');
    expect(w.row(2).status).toBe('retry-wait');
  } finally { w.db.close(); }
});

test('drop-retry takes back one waiting retry with who and why, and refuses anything else', async () => {
  const w = world();
  try {
    w.ask(0, 'hq only', { hosts: 'mshq' }); await w.tick(0);
    const window = at(0).toISOString(), why = 'the card is older than the installed build';
    expect(await w.cli('--window', window, '--by', 'OP', '--why', why)).toBe(0);
    expect(w.row(0).status).toBe('retry-wait'); // without --yes it only shows
    expect(await w.cli('--window', at(9).toISOString(), '--by', 'OP', '--why', why, '--yes')).not.toBe(0);
    const run = w.busy(1);
    expect(await w.cli('--window', at(1).toISOString(), '--by', 'OP', '--why', why, '--yes')).not.toBe(0);
    expect(w.row(1).status).toBe('running');
    run.end();
    expect(await w.cli('--window', window, '--by', 'OP', '--why', why, '--yes')).toBe(0);
    expect(w.row(0)).toMatchObject({ status: 'stale-skipped', error: `dropped by OP: ${why}` });
    expect(w.db.query("SELECT field, value, actor, why FROM trigger_changes WHERE graph_id = 'rail'").all()).toEqual([{ field: 'retry-dropped', value: window, actor: 'OP', why }]);
    expect(await w.cli('--window', window, '--by', 'OP', '--why', why, '--yes')).not.toBe(0);
    await w.tick(40);
    expect(w.runs).toEqual(['hq only']);
  } finally { w.db.close(); }
});

test('with no run on, the due retry still waits behind a newer request that covers it', async () => {
  const w = world();
  try {
    w.ask(0, 'hq only', { hosts: 'mshq' }); await w.tick(0);
    w.ask(19, 'hq and servers', { hosts: 'aws8 mshq aws9' });
    w.outcome.fail = false;
    await w.tick(20); // the retry has been due since minute 15
    expect(w.runs).toEqual(['hq only', 'hq and servers']);
    expect(w.row(0).status).toBe('stale-skipped');
  } finally { w.db.close(); }
});

test('two retries wait together: both step aside for a request that covers both, and one deferred by the run cap keeps its wider request', async () => {
  const w = world();
  try {
    w.ask(0, 'hq only', { hosts: 'mshq' }); await w.tick(0);
    w.ask(1, 'aws8 only', { hosts: 'aws8' }); await w.tick(2);
    expect(w.rows().map(r => r.status)).toEqual(['retry-wait', 'retry-wait']);
    const run = w.busy(3);
    w.ask(5, 'every server', { hosts: 'mshq aws8 aws9' }); await w.tick(6);
    expect([w.row(0).status, w.row(2).status]).toEqual(['stale-skipped', 'stale-skipped']);
    run.end(); await w.tick(7); // the wide one runs and fails
    w.db.run("UPDATE graph_trigger_fires SET error = 'deferred: run_concurrency 4/4' WHERE window = ?", [at(7).toISOString()]);
    w.ask(8, 'hq only again', { hosts: 'mshq' }); await w.tick(9);
    expect(w.row(7).status).toBe('retry-wait');
  } finally { w.db.close(); }
});

test('of two waiting retries a newer request covers only one: that one steps aside, the other still runs', async () => {
  const w = world();
  try {
    w.ask(0, 'servers', { hosts: 'aws8 aws9' }); await w.tick(0);
    w.ask(1, 'hq only', { hosts: 'mshq' }); await w.tick(1);
    expect([w.row(0).status, w.row(1).status]).toEqual(['retry-wait', 'retry-wait']);
    w.outcome.fail = false;
    w.ask(2, 'hq and msb1', { hosts: 'mshq msb1' });
    for (const m of [2, 20, 21, 22, 40]) await w.tick(m);
    expect(w.row(1).status).toBe('stale-skipped');
    expect(w.row(0).status).not.toBe('stale-skipped');
    expect(w.runs.slice(2).sort()).toEqual(['hq and msb1', 'servers']);
  } finally { w.db.close(); }
});

test('the same request sent again is folded into the waiting retry, which keeps its attempt and its time', async () => {
  const w = world();
  try {
    w.ask(0, 'hq only', { hosts: 'mshq' }); await w.tick(0);
    w.ask(2, 'hq only', { hosts: 'mshq' }); await w.tick(2);
    expect(w.runs).toEqual(['hq only']);
    expect(w.rows()).toMatchObject([{ status: 'retry-wait', attempt: 1 }]);
  } finally { w.db.close(); }
});

// Someone who writes a new reason after a repair asks for a run now, not at the old retry's time. The old one goes away, so there is one run.
test('the same hosts with a new reason is a new request: it runs at once, and the old retry never runs', async () => {
  const w = world();
  try {
    w.ask(0, 'hq only', { hosts: 'mshq' }); await w.tick(0);
    w.outcome.fail = false;
    w.ask(2, 'hq again, the cause is repaired', { hosts: 'mshq' });
    for (const m of [2, 20, 40]) await w.tick(m);
    expect(w.runs).toEqual(['hq only', 'hq again, the cause is repaired']);
    expect(w.row(0).status).toBe('stale-skipped');
  } finally { w.db.close(); }
});

// Two organs ask for the install by themselves. Their reason carried the minutes and a count, so every ask was a «new» request that began
// again at try 1. Both go through their shipped measure, act door and `loop trigger emit`. Played: the clock, the facts and the install.
function askers(w: ReturnType<typeof world>) {
  const own = mkdtempSync(join(tmpdir(), 'rail-asker-')); dirs.push(own); // no trigger is registered here: the emit only writes its event
  const file = triggerEventLedgerPath(own);
  const read = () => existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map(l => JSON.parse(l) as Record<string, string>) : [];
  let seen = 0;
  /** the event as the door wrote it, at the scene's minute */
  const hand = (min: number) => { for (const { id: _id, at: _at, topic, ...fields } of read().slice(seen)) { seen++; appendTriggerEvent(triggerEventLedgerPath(w.dir), topic!, fields, at(min)); } };
  const repo = join(own, 'repo');
  mkdirSync(repo); mkdirSync(join(own, 'loop-logs'), { mode: 0o700 });
  const git = (min: number, ...args: string[]) => {
    const r = runGitCommand(repo, ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args],
      { env: { ...process.env, GIT_COMMITTER_DATE: at(min).toISOString(), GIT_AUTHOR_DATE: at(min).toISOString() } });
    if (r.status) throw new Error(r.stderr);
    return r.stdout.trim();
  };
  git(-90, 'init', '-qb', 'main'); git(-90, 'commit', '-q', '--allow-empty', '-m', 'installed');
  const installed = git(-90, 'rev-parse', 'HEAD');
  git(-30, 'commit', '-q', '--allow-empty', '-m', 'landed'); git(-30, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  return { asked: read,
    TC: async (min: number) => {
      const row = await observeCoordinatorOrgan({ stateRoot: own, agentId: 'tc-super-agent', now: at(min),
        railProbe: { repo, installed, limit: 10, io: { stateRoot: own, policy: loadIncidentPolicy().policy! } } });
      expect(row.breaches).toContain(`ops_install_lag_min ${min + 30} > 10`);
      hand(min);
    },
    OP: async (min: number, count: number) => {
      const live = await buildLiveTick({ root: own, hqRoot: own, nowMs: +at(min), clock: () => 0, ps: () => null, git: () => null, cwds: () => [],
        start: () => { throw new Error('nothing is revived here'); },
        spawn: argv => {
          if (argv[2] !== 'emit') return { status: 0, stdout: 'null', stderr: '' };
          const r = spawnElanousSync([...argv, '--state-root', own], { stateDir: own, encoding: 'utf8', timeout: 60_000 });
          if (r.status !== 0) throw new Error(String(r.stderr));
          return { status: null, stdout: '', stderr: '' }; // written, then cut at the tick's deadline: the next audit asks again
        } });
      runFlowAudit({ root: own, nowMs: +at(min), version: '0.4.25', door: () => ({ rc: 0, out: '#1' }), ports: live.flow.ports,
        facts: { landsPerHour: 3, phaseLandTarget: 50, refusalTop: [], idleSeats: [], claims: [],
          uninstalled: Array.from({ length: count }, (_, n) => ({ sha: String(n + 1).repeat(40), atMs: T0 - (31 + n) * 60_000, subject: 'rail', paths: ['src/cli/rail-run.ts'] })) } });
      hand(min);
    } };
}

test('TC asks again with another lag: three tries, then it stops', async () => {
  const w = world();
  try {
    const { TC, asked } = askers(w);
    await TC(0); await w.tick(50); // its door asks once an hour, and the first try comes late
    await TC(61);
    for (const m of [61, 66, 97, 98, 105]) await w.tick(m);
    expect(asked()).toHaveLength(2);
    expect(w.runs).toHaveLength(3);
    expect(w.rows().map(r => [r.status, r.attempt])).toEqual([['exception', 3]]); // out of tries, with a card
  } finally { w.db.close(); }
}, 120_000);

test('the OP audit asks again with other minutes and another count: three tries, then it stops', async () => {
  const w = world();
  try {
    const { OP, asked } = askers(w);
    await OP(0, 1); await w.tick(0);
    for (const [m, count] of [[16, 0], [20, 3], [47, 0], [48, 0], [70, 0]] as const) { if (count) await OP(m, count); await w.tick(m); }
    expect(asked()).toHaveLength(2); // two asks an hour is its limit
    expect(w.runs).toHaveLength(3);
    expect(w.rows().map(r => [r.status, r.attempt])).toEqual([['exception', 3]]);
  } finally { w.db.close(); }
}, 120_000);
