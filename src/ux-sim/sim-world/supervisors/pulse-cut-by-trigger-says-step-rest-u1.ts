// The shipped guardian trigger recipe and the graph runner's real command timeout.
import '../../../kit/resource-facts/get.js';
import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runGraph, realRunBash } from '../../../graph-runner/runner.js';
import { spawnElanous } from '../../../instance/spawn-elanous.js';
import { psProcessStartMs, START_TOLERANCE_MS } from '../../../harness/harness-stop.js';
import { launchAlive, listLaunches } from '../../../loops/trigger-launch.js';
import { liveLauncher } from '../../../loops/trigger-cli.js';
import { listFires, openTriggerRegistry, registerTrigger, tickTriggers, type TriggerLauncher, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import { readHeldTick } from '../../../kit/tick-lock/locked-tick.js';
import { readPulseStep } from '../../../kit/guardian-pulse/pulse-turn.js';
import type { SimWorldScenario } from '../types.js';
import { waitWithScene } from '../wait-with-scene.js';

export async function triggerPulse(root: string) {
  const graphId = 'sim-pulse';
  const state = join(root, 'state'), install = join(root, 'install'), dir = join(install, 'graphs', 'triggers');
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(root, 'devices'), { recursive: true });
  writeFileSync(join(root, 'devices', 'ssh'), `#!/bin/sh\ntouch "$HOME/device-started"\n${waitWithScene('"$HOME/device-release"')}\ntouch "$HOME/device-finished"\n`, { mode: 0o755 });
  const bin = resolve('bin/elanous.mjs');
  writeFileSync(join(dir, 'guardian.yaml'), `graph_id: sim-pulse\nversion: 1\nentry_node: tick\nterminal_nodes: [done, failed]\nnodes:\n  - { node_id: tick, kind: agent, recipe: 'cmd:pulse', max_visits: 1 }\n  - { node_id: done, kind: gate, max_visits: 1 }\n  - { node_id: failed, kind: gate, max_visits: 1 }\nedges:\n  - { from: tick, on: outcome, map: { ok: done, fail: failed, error: failed } }\n`);
  writeFileSync(join(dir, 'recipes.yaml'), `pulse:\n  command: '${process.execPath} ${bin} loop guardian pulse --json'\n  timeout_ms: 120000\n`);
  const db = openTriggerRegistry(state);
  const original = liveLauncher(install, state);
  let child: ChildProcess | undefined;
  let holderPid = 0;
  let clock = Date.parse('2026-11-30T12:00:00Z');
  const launcher: TriggerLauncher = {
    ...original, root: install,
    timeouts: { defaultSec: 300, perGraph: {}, lagWarnSec: 120, deferSec: 30, hqMax: 12 },
    start: async row => {
      const log = openSync(join(root, 'runner.log'), 'a');
      child = spawnElanous(['loop', 'trigger', 'run-launch', row.runId, '--state-root', state], {
        bin, stateDir: state, detached: true, stdio: ['ignore', log, log], env: { ...process.env, ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'test', ELANOUS_CAPSULE_PROD_DISPATCH: '0', HOME: root, HERDR_ENV: '', PATH: `${join(root, 'devices')}:${process.env.PATH}` },
      });
      closeSync(log);
      const pid = child.pid!;
      let start: number | null = null;
      for (let i = 0; i < 100 && start === null; i++) { start = psProcessStartMs(pid); if (start === null) await Bun.sleep(20); }
      assert.notEqual(start, null, 'runner identity available');
      return { pid, pidStartedAt: new Date(start!).toISOString() };
    },
  };
  const cards: string[] = [];
  const deps: TriggerTickDeps = { now: () => new Date(clock), vars: { seatState: join(root, 'seat'), stateRoot: state }, launcher,
    runGraph: async () => { throw new Error('unexpected in-process graph'); }, postCard: async (_owner, body) => { cards.push(body); return 'card'; }, scheduleAction: async () => {} };
  try {
    registerTrigger(db, { graphId, file: 'graphs/triggers/guardian.yaml', owner: 'SIM-OWNER', cron: '*/2 * * * *', timeZone: 'UTC', goal: { kind: 'file-mtime', path: '{stateRoot}/goals/guardian.json' }, goalDeadlineMin: 5, maxAttempts: 2, backoffSec: [30], cutoverAfter: 0, staleAfterMin: 30 }, { now: new Date(clock - 60000) });
    assert.deepEqual((await tickTriggers(db, deps)).map(e => e.event), ['launched']);
    const until = async (f: () => boolean, ms: number) => { const end = Date.now() + ms; while (Date.now() < end) { if (f()) return true; await Bun.sleep(25); } return f(); };
    const home = join(state, 'loop-agents', 'guardian');
    const started = await until(() => { const h = readHeldTick(home, Date.now()); if (h && readPulseStep(state, h.pid) === 'census' && existsSync(join(root, 'device-started'))) { holderPid = h.pid; return true; } return false; }, 30000);
    assert.equal(started, true, `real pulse is blocked inside census: ${JSON.stringify({ launches: listLaunches(db), runner: readFileSync(join(root, 'runner.log'), 'utf8') })}`);
    const launch = listLaunches(db)[0]!;
    assert.equal(launchAlive(launch.pid, launch.pidStartedAt, psProcessStartMs, START_TOLERANCE_MS), true);
    clock += 4000;
    await tickTriggers(db, deps);
    assert.equal(listLaunches(db).length, 1, 'the active pulse is not launched twice');
    assert.equal(readHeldTick(home, Date.now())?.pid, holderPid, 'pulse remains active before trigger expiry');
    assert.equal(launch.timeoutSec, 300, 'trigger enforces its minimum run limit');
    clock += 297000; // 301 seconds after launch, one second past the trigger limit
    const events = await tickTriggers(db, deps);
    assert.equal(events.some(e => e.event === 'run-timeout'), true, `trigger records timeout: ${JSON.stringify({ events, launches: listLaunches(db), fires: listFires(db, graphId) })}`);
    const ended = await until(() => !readHeldTick(home, Date.now()), 12000);
    assert.equal(ended, true, 'trigger timeout ends the synchronous pulse');
    assert.equal(existsSync(join(root, 'device-finished')), false, 'the synchronous work has not finished');
    assert.equal(listLaunches(db)[0]!.status, 'killed', 'timeout is not success');
    assert.equal(listFires(db, graphId)[0]!.status, 'exception', 'timeout raises an exception');
    assert.equal(cards.length, 1, 'one timeout report');
    const cases = readFileSync(join(home, 'cases.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(row => row.subject === 'pulse-timeout');
    assert.equal(cases.length, 1, 'the existing timeout report is written once');
    assert.equal(cases[0].extra.step, 'census', 'the existing timeout report retains the active step');
    return { started, ended, step: 'census', timeout: true };
  } finally {
    writeFileSync(join(root, 'device-release'), '');
    if (child?.pid && launchAlive(child.pid, listLaunches(db)[0]?.pidStartedAt ?? null, psProcessStartMs, START_TOLERANCE_MS)) try { process.kill(-child.pid, 'SIGTERM'); } catch {}
    if (holderPid && readHeldTick(join(state, 'loop-agents', 'guardian'), Date.now())?.pid === holderPid) try { process.kill(holderPid, 'SIGKILL'); } catch {}
    db.close();
  }
}

const quote = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;

const prScenario: SimWorldScenario = {
  id: 'PULSE-CUT-BY-TRIGGER-SAYS-STEP-REST-U1-PR-58707',
  title: 'Trigger deadline ends a synchronously blocked pulse',
  async run(ctx) {
    const root = ctx.universeRoot;
    const home = join(root, 'loop-agents', 'guardian');
    mkdirSync(home, { recursive: true });
    const entry = resolve(import.meta.dir, 'GUARDIAN-PULSE-ONE-AT-A-TIME.ts');
    const graph = join(root, 'trigger.yaml');
    writeFileSync(graph, `graph_id: pulse-trigger-sim\nversion: 1\nentry_node: tick\nterminal_nodes: [done, failed]\nnodes:\n  - { node_id: tick, kind: gate, recipe: 'cmd:pulse', max_visits: 1 }\n  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\n  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }\nedges:\n  - { from: tick, on: outcome, map: { ok: done, fail: failed, error: failed } }\n`);
    const command = `PULSE_SCENE_ROOT=${quote(root)} PULSE_SCENE_HOLD=1 ${quote(process.execPath)} ${quote(entry)} loop guardian pulse`;
    writeFileSync(join(root, 'recipes.yaml'), Bun.YAML.stringify({ pulse: { command, timeout_ms: 12000 } }));
    try {
      const state = await runGraph(graph, { deps: { root }, quiet: true });
      const casesPath = join(home, 'cases.jsonl');
      const until = Date.now() + 10000;
      while (Date.now() < until && (!existsSync(casesPath) || readHeldTick(home, Date.now()))) await Bun.sleep(50);
      const rows = readFileSync(casesPath, 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(row => row.subject === 'pulse-timeout');
      const runs = readFileSync(join(root, 'runs'), 'utf8').trim().split('\n');
      assert.equal(state.path.at(-1), 'failed', 'trigger must report timeout as failure');
      assert.equal(readHeldTick(home, Date.now()), undefined, 'trigger must end the blocked pulse');
      assert.equal(rows.length, 1, 'trigger stop must write one timeout record');
      assert.equal(rows[0].extra.step, 'synchronous-loop', 'timeout must report the blocked step');
      assert.equal(runs.length, 1, 'trigger must start one pulse');
      assert.ok(rows[0].extra.elapsedSec < 45, 'trigger must stop before the pulse own cap');
      ctx.recorder.event('trigger-pulse-cut', { outcome: 'failed', step: rows[0].extra.step, records: rows.length, runs: runs.length });
      return { ok: true };
    } catch (error) { return { ok: false, diff: String(error) }; }
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'PULSE-CUT-BY-TRIGGER-SAYS-STEP-REST-U1', title: 'Trigger time limit ends a pulse blocked in synchronous work', async run(ctx) {
  try { const result = await triggerPulse(ctx.universeRoot); ctx.recorder.event('trigger-pulse-timeout', result); return { ok: true }; }
  catch (error) { return { ok: false, diff: String(error) }; }
} }, {
  id: 'PULSE-CUT-BY-TRIGGER-SAYS-STEP-REST-U1-COMMAND-TIMEOUT',
  title: 'The trigger command timeout cuts a stalled pulse',
  async run(ctx) {
    const root = ctx.universeRoot;
    const devices = join(root, 'devices');
    mkdirSync(devices, { recursive: true });
    writeFileSync(join(devices, 'ssh'), '#!/bin/sh\ntouch "$HOME/device-started"\ntrap "" TERM\nsleep 60\ntouch "$HOME/device-finished"\n', { mode: 0o755 });
    const recipes = Bun.YAML.parse(readFileSync(resolve('graphs/triggers/recipes.yaml'), 'utf8')) as Record<string, { command: string; timeout_ms: number }>;
    const recipe = recipes['guardian-pulse']!;
    assert.equal(recipe.timeout_ms, 600000);
    const started = Date.now();
    let failure: unknown;
    // Bound a broken timeout too: abort is cleanup, not evidence of the trigger deadline.
    const cleanup = new AbortController();
    const cleanupTimer = setTimeout(() => cleanup.abort(), 25000);
    try {
      await realRunBash(() => true)(recipe.command, {
        timeoutMs: 15000,
        signal: cleanup.signal,
        env: { ...process.env, HOME: root, PATH: `${devices}:${process.env.PATH}`, HERDR_ENV: '', ELANOUS_GRAPH_DIR: resolve('graphs/triggers'), ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'test' },
      });
    } catch (error) { failure = error; }
    finally { clearTimeout(cleanupTimer); }
    assert.ok(existsSync(join(root, 'device-started')), 'pulse never reached synchronous device');
    assert.ok(failure instanceof Error && failure.message.includes('timed out after 15000 ms'), 'timeout must be reported as failure');
    assert.equal(existsSync(join(root, 'device-finished')), false);
    const casesPath = join(root, 'loop-agents', 'guardian', 'cases.jsonl');
    assert.ok(existsSync(casesPath), 'trigger stop did not record the pulse step');
    const rows = readFileSync(casesPath, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const timeouts = rows.filter(row => row.subject === 'pulse-timeout');
    assert.equal(timeouts.length, 1);
    assert.equal(timeouts[0].extra.step, 'census');
    assert.ok(Date.now() - started < 30000, 'pulse waited for synchronous work');
    ctx.recorder.event('trigger-pulse-timeout', { timeout: true, deviceFinished: false });
    return { ok: true };
  },
}, prScenario];
