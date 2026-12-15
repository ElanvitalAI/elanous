// LAND-TICK-FAIL-REASON-VISIBLE (0.4.16 P1) — a failed land tick says why, and the repeated-failure card carries it.
//
// S: 12-07 20:15~21:4x the land tick failed 17+ times in a row; the run and trigger ledgers said only «node tick routed to failed
//    (outcome fail) without a reason» and the outcome alarm said «same failure across N launches · fingerprint X».
// Scene (test universe · no shadow): a package root whose graphs/triggers/recipes.yaml is the SHIPPED file (the real wrapper
//   line) and whose CLI entry is a synthetic land tick that exits non-zero with stderr. The real trigger registry fires a cron
//   trigger three times; each launch runs the real detached-runner body (runLaunchChild → graph runner → recipe → wrapper →
//   child) — the process spawn of the launcher is the only boundary taken in-process. Observed: the tick result line carries
//   rc ⊕ why · the run reason and the launch error are that why (never NO_REASON) · exactly one alarm card with `· why:` ·
//   a silent failure (empty stderr) still says `exit N` · a secret in stderr is masked everywhere.
// REPEATED-FAILURE-VARYING-PID (review core#10.0): the same failure whose stderr names a new pid, duration and lease id every
//   time still keeps one same-failure streak → exactly one alarm card (the card carries the last raw why).
// TICK-OUTPUT-BOUNDED (review core#7.1): a child that writes megabytes to stdout and stderr → the wrapper holds at most two tails
//   (failure_why.tail_bytes each) and the why is still the last stderr line.
import { copyFileSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { loadWhyPolicy, runCmdOutcome } from '../../../../scripts/graph-cmd-outcome.js';
import { readGraphRun } from '../../../graph-runner/runner.js';
import { listLaunches, loadRunTimeoutPolicy, runLaunchChild } from '../../../loops/trigger-launch.js';
import { listFires, openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers, type TriggerDecl, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

const id = 'TICK-FAIL-REASON-VISIBLE';
const REPO = resolve(import.meta.dir, '../../../..');
const pack = new URL(`../../worlds/packs/land/${id}.yaml`, import.meta.url);
/** The synthetic trigger carries the SHIPPED land-graph trigger's owner (graphs/triggers/land-graph.yaml loop.owner) — the card
 *  recipient the scene checks is the real one (OP 12-15 05:1x: A = TRAIN-MANAGER). */
const OWNER = readTriggerDecl('graphs/triggers/land-graph.yaml', REPO).owner;
const LOUD = 'sim-land-tick';
const SILENT = 'sim-land-tick-silent';
/** The one node of the synthetic tick graph (the land-graph trigger shape). */
const TICK_NODE = 'tick';
/** A credential-shaped string the synthetic tick prints — it must never reach a ledger or a card unmasked. */
const TOKEN = 'ghp_' + 'SimTickToken0123456789abcdefXYZ';

export interface TickFailReasons {
  readonly cards: ReadonlyArray<{ readonly to: string; readonly body: string }>;
  readonly launches: ReadonlyArray<{ readonly graphId: string; readonly status: string; readonly error: string | null; readonly reason: string; readonly line: string }>;
  readonly fireErrors: readonly string[];
  readonly token: string;
}

type TickMode = 'loud' | 'silent' | 'varying';

/** The package the trigger registry pins: the shipped recipes, the wrapper and its policy, and a synthetic CLI entry. */
function buildPackage(pkg: string, mode: TickMode): void {
  mkdirSync(join(pkg, 'graphs', 'triggers'), { recursive: true });
  mkdirSync(join(pkg, 'bin'), { recursive: true });
  copyFileSync(join(REPO, 'graphs', 'triggers', 'recipes.yaml'), join(pkg, 'graphs', 'triggers', 'recipes.yaml'));
  for (const part of ['scripts', 'src', 'node_modules']) symlinkSync(join(REPO, part), join(pkg, part), 'dir');
  symlinkSync(join(REPO, 'graphs', 'policies'), join(pkg, 'graphs', 'policies'), 'dir');
  // the land-graph trigger's shape: one tick node on a shipped tick recipe → done | failed
  const graph = (graphId: string, recipe: string): string => [
    `graph_id: ${graphId}`, 'version: 1', `entry_node: ${TICK_NODE}`, 'terminal_nodes: [done, failed]', 'nodes:',
    `  - { node_id: ${TICK_NODE}, kind: agent, recipe: 'cmd:${recipe}', max_visits: 1 }`,
    '  - { node_id: done, kind: gate, max_visits: 1 }', '  - { node_id: failed, kind: gate, max_visits: 1 }',
    'edges:', `  - { from: ${TICK_NODE}, on: outcome, map: { ok: done, fail: failed, error: failed } }`, ''].join('\n');
  writeFileSync(join(pkg, 'graphs', 'triggers', `${LOUD}.yaml`), graph(LOUD, 'land-steward-tick'));
  writeFileSync(join(pkg, 'graphs', 'triggers', `${SILENT}.yaml`), graph(SILENT, 'land-graph-tick'));
  // synthetic land tick: `land steward tick --json` fails loud (stdout summary · two stderr lines · rc 3) ·
  // `land graph tick --json` fails silent (rc 4) · anything else is a wiring error (rc 9). `varying`: the loud line names this
  // process's real pid, a duration and a fresh lease id — different on every run, the same failure.
  const loudLine = mode === 'varying'
    ? "'land graph: ledger locked by pid ' + process.pid + ' after ' + (Date.now() % 100000) + ' ms (lease ' + crypto.randomUUID() + ')'"
    : JSON.stringify(`land graph: ledger locked by pid 4242 · credential ${TOKEN}`);
  writeFileSync(join(pkg, 'bin', ['elanous', 'mjs'].join('.')), [
    "const argv = process.argv.slice(2).join(' ');",
    "if (argv === 'land steward tick --json') {",
    "  console.log('{\"phase\":\"decide\",\"lands\":0}');",
    "  console.error('land steward: decide pass');",
    `  console.error(${loudLine});`,
    '  process.exitCode = 3;',
    "} else if (argv === 'land graph tick --json') process.exitCode = 4;",
    "else { console.error('unexpected argv: ' + argv); process.exitCode = 9; }",
    ''].join('\n'));
}

/** Fire one synthetic tick trigger (`loud` = stderr ⊕ rc 3 · `silent` = rc 4, no output · `varying` = loud with a new pid each
 *  run) `windows` times through the real registry. */
export async function exerciseTickFailReasons(root: string, o: { readonly tick: TickMode; readonly windows: number }): Promise<TickFailReasons> {
  const pkg = join(root, 'pkg');
  const stateRoot = join(root, 'state');
  buildPackage(pkg, o.tick);
  const graphId = o.tick === 'silent' ? SILENT : LOUD;
  const db = openTriggerRegistry(stateRoot, pkg);
  const cards: Array<{ to: string; body: string }> = [];
  const start = Date.parse('2026-12-07T20:15:00Z');
  let clock = start;
  const now = (): Date => new Date(clock);
  const deps: TriggerTickDeps = {
    now, vars: { stateRoot, seatState: join(root, 'seat') },
    runGraph: async () => { throw new Error('expected the detached launch path'); },
    postCard: async (to, body) => { cards.push({ to, body }); return `sim-card-${cards.length}`; },
    scheduleAction: async () => {},
    launcher: {
      root: pkg, timeouts: loadRunTimeoutPolicy(),
      // the launcher's process spawn is the boundary: the same runner body runs in-process (graph runner → recipe → wrapper → child)
      start: async launch => { await runLaunchChild(db, launch.runId, stateRoot, undefined, now); return { pid: process.pid, pidStartedAt: now().toISOString() }; },
      alive: () => false,
      stop: () => 'runner already exited',
    },
  };
  // cron every 15 min (one window per loop turn) · one attempt per window: each failure is collected once, then the next window
  const decl: TriggerDecl = { graphId, file: `graphs/triggers/${graphId}.yaml`, owner: OWNER, cron: '*/15 * * * *', timeZone: 'UTC',
    goal: { kind: 'file-mtime', path: `{stateRoot}/${graphId}/last-tick.json` }, goalDeadlineMin: 5, maxAttempts: 1, backoffSec: [], cutoverAfter: 0, staleAfterMin: 10 };
  const windowMs = 15 * 60_000;
  try {
    registerTrigger(db, decl, { now: new Date(start - 60_000), packageRoot: pkg });
    for (let w = 0; w < o.windows; w++) {
      clock = start + w * windowMs;
      await tickTriggers(db, deps); // fire → launch → the runner body runs the tick and records the launch
      clock += 1000;
      await tickTriggers(db, deps); // collect → outcome alarm (memo k) → exception ladder
    }
    const launches = listLaunches(db, { graphId }).map(l => {
      const run = readGraphRun(l.graphId, l.runId, stateRoot);
      const tick = run.nodes.find(n => n.nodeId === TICK_NODE);
      return { graphId: l.graphId, status: l.status, error: l.error, reason: run.reason ?? '',
        line: typeof tick?.output === 'string' ? tick.output.trim() : JSON.stringify(tick?.output ?? null) };
    });
    return { cards, launches, fireErrors: listFires(db, graphId).map(f => f.error ?? ''), token: TOKEN };
  } finally { db.close(); }
}

const LOUD_WHY = 'exit 3: land graph: ledger locked by pid 4242 · credential ghp_***';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'A failed land tick records exit code and stderr tail through run → launch → alarm card (silent failure still says exit N)',
  async run(ctx) {
    const loudRun = await exerciseTickFailReasons(join(ctx.universeRoot, 'loud'), { tick: 'loud', windows: 3 });
    const silentRun = await exerciseTickFailReasons(join(ctx.universeRoot, 'silent'), { tick: 'silent', windows: 1 });
    const loud = loudRun.launches;
    const silent = silentRun.launches;
    const alarms = loudRun.cards.filter(c => c.body.startsWith('[graph-outcome alarm]'));
    const checks = {
      loudLaunches: loud.length === 3,
      loudLine: loud.every(l => l.line === `{"outcome":"fail","rc":3,"why":"${LOUD_WHY}"}`),
      loudReason: loud.every(l => l.status === 'failed' && l.reason === `tick: ${LOUD_WHY}` && l.error === `tick: ${LOUD_WHY}`),
      oneAlarm: alarms.length === 1,
      alarmTo: alarms[0]?.to === 'TRAIN-MANAGER',
      alarmWhy: !!alarms[0]?.body.startsWith(`[graph-outcome alarm] ${LOUD}: same failure across 2 launches · fingerprint `)
        && alarms[0].body.endsWith(` · why: tick: ${LOUD_WHY}`),
      silentExit: silent.length === 1 && silent[0]?.line === '{"outcome":"fail","rc":4,"why":"exit 4"}' && silent[0].error === 'tick: exit 4',
      fireErrors: loudRun.fireErrors.filter(e => e === `graph run failed: tick: ${LOUD_WHY}`).length === 3
        && silentRun.fireErrors.join('|') === 'graph run failed: tick: exit 4',
      noReasonGone: ![...loud, ...silent].some(l => (l.error ?? '').includes('no-reason')),
      secretMasked: ![loudRun, silentRun].some(run => JSON.stringify({ cards: run.cards, launches: run.launches, fireErrors: run.fireErrors }).includes(run.token)),
    };
    const seen = [...loud, ...silent].map(l => ({ graphId: l.graphId, error: l.error }));
    ctx.recorder.event('land.tick-fail-reason', { checks, launches: seen, cards: [...loudRun.cards, ...silentRun.cards].map(c => c.to) });
    const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([k]) => k);
    return failed.length === 0 ? { ok: true }
      : { ok: false, reason: `tick failure reason not visible: ${failed.join(', ')}`, diff: JSON.stringify({ failed, loud, silent, cards: [...loudRun.cards, ...silentRun.cards], fireErrors: [...loudRun.fireErrors, ...silentRun.fireErrors] }) };
  },
}, {
  id: 'REPEATED-FAILURE-VARYING-PID',
  title: 'The same land tick failure with a new pid, duration and lease id each run keeps one streak → one alarm card with the raw why',
  async run(ctx) {
    const r = await exerciseTickFailReasons(join(ctx.universeRoot, 'varying'), { tick: 'varying', windows: 3 });
    const alarms = r.cards.filter(c => c.body.startsWith('[graph-outcome alarm]'));
    const errors = r.launches.map(l => l.error ?? '');
    const rawWhy = /· why: tick: exit 3: land graph: ledger locked by pid \d+ after \d+ ms \(lease [0-9a-f-]{36}\)$/u;
    const checks = {
      threeFailures: r.launches.length === 3 && r.launches.every(l => l.status === 'failed'),
      whysDiffer: new Set(errors).size === 3,
      oneAlarm: alarms.length === 1,
      alarmTo: alarms[0]?.to === 'TRAIN-MANAGER',
      rawWhyOnCard: !!alarms[0] && alarms[0].body.startsWith(`[graph-outcome alarm] ${LOUD}: same failure across 2 launches · fingerprint `) && rawWhy.test(alarms[0].body),
    };
    ctx.recorder.event('land.repeated-failure-varying-pid', { checks, errors, cards: r.cards.map(c => c.to) });
    const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([k]) => k);
    return failed.length === 0 ? { ok: true }
      : { ok: false, reason: `varying-pid failures did not keep one streak: ${failed.join(', ')}`, diff: JSON.stringify({ failed, errors, cards: r.cards }) };
  },
}, {
  id: 'TICK-OUTPUT-BOUNDED',
  title: 'A tick child writing megabytes to stdout and stderr → the wrapper holds at most two failure_why.tail_bytes tails · why = last stderr line',
  async run(ctx) {
    const { fixture } = parse(readFileSync(pack, 'utf8')) as { fixture: { loudLines: number; lineBytes: number } };
    const policy = loadWhyPolicy();
    const final = 'final: disk full';
    // one line = lineBytes bytes with its newline; the final stderr line goes through the same stream queue (order kept)
    const code = [
      `const line = 'x'.repeat(${fixture.lineBytes - 1}) + '\\n';`,
      `for (let i = 0; i < ${fixture.loudLines}; i++) { process.stdout.write(line); process.stderr.write(line); }`,
      `process.stderr.write(${JSON.stringify(`${final}\n`)});`,
      'process.exitCode = 2;'].join('\n');
    let maxHeld = 0; let seen = 0;
    const r = await runCmdOutcome([process.execPath, '-e', code], { ...policy, observe: o => { maxHeld = Math.max(maxHeld, o.held); seen = o.seen; } });
    const wrote = 2 * fixture.loudLines * fixture.lineBytes + final.length + 1;
    const checks = {
      why: r.outcome === 'fail' && r.rc === 2 && r.why === `exit 2: ${final}`,
      allSeen: seen === wrote,
      outputExceedsTails: wrote > 2 * policy.tailBytes,
      bounded: maxHeld > 0 && maxHeld <= 2 * policy.tailBytes,
    };
    ctx.recorder.event('land.tick-output-bounded', { checks, maxHeld, seen, wrote, tailBytes: policy.tailBytes, why: r.why ?? null });
    const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([k]) => k);
    return failed.length === 0 ? { ok: true }
      : { ok: false, reason: `wrapper output not bounded: ${failed.join(', ')}`, diff: JSON.stringify({ failed, maxHeld, seen, wrote, tailBytes: policy.tailBytes, r }) };
  },
}];
