// The real watchdog and pulse lock, with only the pulse body replaced by a synthetic device.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installCliShutdown, needsCliWatchdog, runCliWatchdog } from '../../../cli/cli-shutdown.js';
import { readPulseStep, runGuardianPulseTurn } from '../../../kit/guardian-pulse/pulse-turn.js';
import { liveLauncher } from '../../../loops/trigger-cli.js';
import { openTriggerRegistry, registerTrigger, tickTriggers, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import { psProcessStartMs } from '../../../harness/harness-stop.js';
import type { SimWorldScenario } from '../types.js';

const entry = fileURLToPath(import.meta.url);
async function child() {
  const root = process.env.PULSE_TEST_ROOT!;
  // The trigger's cut must come first in both cases.
  // With a cap near the pulse's own length a busy server lets the watchdog cut the pulse before it ends.
  if (needsCliWatchdog(process.argv.slice(2))) return runCliWatchdog({ pulseScene: { root, capSec: 60 } });
  installCliShutdown(process.argv.slice(2));
  await runGuardianPulseTurn(root, async step => {
    step('synthetic-step');
    if (process.env.PULSE_TEST_HOLD === '1') for (;;) { /* a blocked real child requires the watchdog */ }
    await Bun.sleep(1200);
    return { at: new Date().toISOString() };
  });
  if (process.env.PULSE_TEST_HOLD !== '1') {
    writeFileSync(join(root, 'pulse-finished'), 'finished');
    // Model CLI cleanup after the pulse lock has already been released: still at it when the trigger cuts.
    await Bun.sleep(30_000);
  }
}

/** The pulse stands where the trigger may cut it: its step is written (a file that exists can still be half written), or the pulse is over. */
export function cutBoundaryReady(root: string, hold: boolean): boolean {
  return hold ? readPulseStep(root) === 'synthetic-step' : existsSync(join(root, 'pulse-finished'));
}
export async function exercise(root: string, hold: boolean) {
  mkdirSync(join(root, 'loop-agents', 'guardian'), { recursive: true });
  const child = Bun.spawn([process.execPath, entry, 'loop', 'guardian', 'pulse'], {
    env: { ...process.env, PULSE_TEST_ROOT: root, PULSE_TEST_HOLD: hold ? '1' : '0' }, stdout: 'pipe', stderr: 'pipe', detached: true,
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
    const limit = Date.now() + 45000;
    const ready = () => cutBoundaryReady(root, hold);
    while (!ready() && Date.now() < limit) await Bun.sleep(5);
    if (!ready()) throw new Error('pulse did not reach cut boundary');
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

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PULSE-CUT-BY-TRIGGER-SAYS-STEP-REST-E1',
  title: 'A pulse that ended before the cut leaves no timeout row',
  async run(ctx) {
    const ended = await exercise(join(ctx.universeRoot, 'ended'), false);
    const cut = await exercise(join(ctx.universeRoot, 'cut'), true);
    ctx.recorder.event('pulse-cut', { ended, cut });
    if (ended.rows.length !== 0 || !ended.stop?.includes('SIGTERM')) return { ok: false, diff: `natural exit: ${JSON.stringify(ended)}` };
    if (cut.rows.length !== 1 || cut.rows[0].extra?.step !== 'synthetic-step' || !cut.stop?.includes('SIGTERM')) return { ok: false, diff: `cut: ${JSON.stringify(cut)}` };
    return { ok: true };
  },
}];

if (import.meta.main) await child();
