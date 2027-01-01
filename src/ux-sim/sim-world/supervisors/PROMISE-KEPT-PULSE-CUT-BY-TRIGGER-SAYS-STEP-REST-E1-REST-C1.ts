import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installCliShutdown, needsCliWatchdog, runCliWatchdog } from '../../../cli/cli-shutdown.js';
import { psProcessStartMs } from '../../../harness/harness-stop.js';
import { liveLauncher } from '../../../loops/trigger-cli.js';
import { openTriggerRegistry, registerTrigger, tickTriggers, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import { runGuardianPulseTurn } from '../../../kit/guardian-pulse/pulse-turn.js';
import type { SimWorldScenario } from '../types.js';

const entry = fileURLToPath(import.meta.url);

async function child() {
  const root = process.env.PROMISE_PULSE_SCENE_ROOT!;
  const args = process.argv.slice(2);
  if (needsCliWatchdog(args)) return runCliWatchdog({ pulseScene: { root, capSec: 30 } });
  installCliShutdown(args);
  await runGuardianPulseTurn(root, async step => {
    step('synthetic-step');
    if (process.env.PROMISE_PULSE_HOLD === '1') for (;;) { /* a blocked real child requires the watchdog */ }
    await Bun.sleep(1200);
    return { at: new Date().toISOString() };
  });
  if (process.env.PROMISE_PULSE_HOLD !== '1') {
    writeFileSync(join(root, 'pulse-finished'), 'finished');
    await Bun.sleep(5000);
  }
}

async function naturalChild() {
  const root = process.env.PROMISE_NATURAL_ROOT!;
  const args = process.argv.slice(2);
  if (needsCliWatchdog(args)) return runCliWatchdog({ pulseScene: { root, capSec: 60 } });
  installCliShutdown(args);
  await runGuardianPulseTurn(root, async step => {
    step('scene-work');
    writeFileSync(join(root, 'ready'), JSON.stringify({ pid: process.pid, guard: process.ppid }));
    while (!existsSync(join(root, 'finish'))) await Bun.sleep(10);
    writeFileSync(join(root, 'natural-exit'), 'natural');
    process.exit(0);
  });
}

export async function exercisePinned(root: string, hold: boolean) {
  mkdirSync(join(root, 'loop-agents', 'guardian'), { recursive: true });
  const child = Bun.spawn([process.execPath, entry, 'loop', 'guardian', 'pulse'], {
    env: { ...process.env, PROMISE_PULSE_SCENE_ROOT: root, PROMISE_PULSE_HOLD: hold ? '1' : '0' }, stdout: 'pipe', stderr: 'pipe', detached: true,
  });
  const started = psProcessStartMs(child.pid);
  if (started === null) throw new Error('could not read pulse watchdog start time');
  const db = openTriggerRegistry(join(root, 'trigger-state'));
  const graph = 'sim-pulse';
  const graphDir = join(root, 'graphs', 'triggers');
  mkdirSync(graphDir, { recursive: true });
  writeFileSync(join(graphDir, `${graph}.yaml`), 'graph_id: sim-pulse\n');
  let clock = Date.parse('2026-11-30T12:00:00Z');
  const launcher = liveLauncher(root, root);
  const deps: TriggerTickDeps = {
    now: () => new Date(clock), vars: { stateRoot: root, seatState: root },
    runGraph: async () => { throw new Error('unexpected in-process graph'); },
    postCard: async () => 'synthetic-card', scheduleAction: async () => {},
    launcher: { ...launcher, root, timeouts: { ...launcher.timeouts, defaultSec: 1 },
      start: async () => ({ pid: child.pid, pidStartedAt: new Date(started).toISOString() }) },
  };
  let stop: string | null = null;
  try {
    registerTrigger(db, { graphId: graph, file: `graphs/triggers/${graph}.yaml`, owner: 'SIM', cron: '* * * * *', timeZone: 'UTC',
      goal: { kind: 'file-mtime', path: '{stateRoot}/missing-goal' }, goalDeadlineMin: 5, maxAttempts: 2, backoffSec: [30], cutoverAfter: 0, staleAfterMin: 30 }, { now: new Date(clock - 60_000) });
    const first = await tickTriggers(db, deps);
    if (!first.some(event => event.event === 'launched')) throw new Error(`trigger failed to launch: ${JSON.stringify(first)}`);
    const marker = join(root, hold ? 'loop-agents/guardian/pulse-step.json' : 'pulse-finished');
    const limit = Date.now() + 15000;
    while (!existsSync(marker) && Date.now() < limit) await Bun.sleep(5);
    if (!existsSync(marker)) throw new Error('pulse did not reach cut boundary');
    if (!hold) await Bun.sleep(100);
    clock += 301_000;
    const events = await tickTriggers(db, deps);
    stop = events.find(event => event.event === 'run-timeout')?.detail ?? `missing timeout: ${JSON.stringify(events)}`;
  } finally { db.close(); if (!stop) child.kill('SIGKILL'); }
  const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  if (!hold) await Bun.sleep(3500);
  let text = '';
  try { text = readFileSync(join(root, 'loop-agents', 'guardian', 'cases.jsonl'), 'utf8'); }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
  const rows = text.trim() ? text.trim().split('\n').map(line => JSON.parse(line)) : [];
  return { code, stderr, stop, rows: rows.filter(row => row.subject === 'pulse-timeout') };
}

async function until(f: () => boolean) {
  const end = Date.now() + 15000;
  while (Date.now() < end) { if (f()) return; await Bun.sleep(10); }
  throw new Error('scene timed out waiting for process state');
}

function cases(root: string) {
  const path = join(root, 'loop-agents/guardian/cases.jsonl');
  return existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
}

async function naturalExitBeforeCut(root: string) {
  mkdirSync(join(root, 'loop-agents/guardian'), { recursive: true });
  const proc = Bun.spawn([process.execPath, entry, 'loop', 'guardian', 'pulse'], {
    env: { ...process.env, PROMISE_NATURAL_ROOT: root, PROMISE_NATURAL_CHILD: '1' }, stdout: 'ignore', stderr: 'pipe',
  });
  let guard = 0;
  try {
    await until(() => existsSync(join(root, 'ready')));
    guard = (JSON.parse(readFileSync(join(root, 'ready'), 'utf8')) as { guard: number }).guard;
    process.kill(guard, 'SIGSTOP');
    writeFileSync(join(root, 'finish'), 'finish');
    await until(() => existsSync(join(root, 'natural-exit')));
    await Bun.sleep(50);
    process.kill(guard, 'SIGTERM');
    process.kill(guard, 'SIGCONT');
    const code = await proc.exited;
    const stderr = await new Response(proc.stderr).text();
    return { code, stderr, rows: cases(root) };
  } finally {
    if (guard) { try { process.kill(guard, 'SIGCONT'); } catch {} }
    try { proc.kill('SIGKILL'); } catch {}
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-PULSE-CUT-BY-TRIGGER-SAYS-STEP-REST-E1-REST-C1',
  title: 'A pulse that exits naturally before the cut leaves no timeout row',
  async run(ctx) {
    const ended = await exercisePinned(join(ctx.universeRoot, 'ended'), false);
    const cut = await exercisePinned(join(ctx.universeRoot, 'cut'), true);
    const natural = await naturalExitBeforeCut(join(ctx.universeRoot, 'natural-before-cut'));
    ctx.recorder.event('pulse-cut', { ended, cut, natural });
    if (ended.rows.length !== 0 || !ended.stop?.includes('SIGTERM')) return { ok: false, diff: `natural exit: ${JSON.stringify(ended)}` };
    if (cut.rows.length !== 1 || cut.rows[0].extra?.step !== 'synthetic-step' || !cut.stop?.includes('SIGTERM')) return { ok: false, diff: `cut: ${JSON.stringify(cut)}` };
    if (natural.rows.length !== 0) return { ok: false, diff: `natural exit before cut expected no pulse-timeout row, observed: ${JSON.stringify(natural)}` };
    return { ok: true };
  },
}];

if (import.meta.main) {
  if (process.env.PROMISE_NATURAL_CHILD === '1') await naturalChild();
  else await child();
}
