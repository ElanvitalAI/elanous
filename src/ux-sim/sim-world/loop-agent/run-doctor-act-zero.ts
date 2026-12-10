// RUN-DOCTOR-ACT-ZERO-1 — the landed tick door against synthetic overlapping ticks.
// run() drives the real entry point from src/loop-agent/cli.ts against devices in ctx.universeRoot
// and asserts fixed literals for skipped overlapping ticks, state.json continuity, the hand lease,
// and the existing hung-PID kill ladder (SIGTERM → grace → SIGKILL).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { terminateMissionProcessTree } from '../../../agent-mission/driver.js';
import { runLockedTick } from '../../../kit/tick-lock/locked-tick.js';
import { terminateGraceMs } from '../../../shell-primitive/terminate-tree.js';
import { registerAgentCommands } from '../../../loop-agent/cli.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const AGENT = 'run-doctor';
const SKIPPED = 'tick-running';
const LEASE = 'HAND-T8 lease is held';
const STATE_BEFORE = '{"ticks":1,"lastKpi":"held","marker":"before-overlap"}';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

/** The real CLI entry (src/loop-agent/cli.ts registerAgentCommands), pointed at the synthetic universe. */
async function driveRealTick(universeRoot: string): Promise<{ code: number; out: string; err: string }> {
  const previous = {
    state: process.env.ELANOUS_STATE_DIR,
    config: process.env.ELANOUS_CONFIG_DIR,
    home: process.env.HOME,
    exit: process.exitCode,
  };
  const lines: string[] = [];
  const errors: string[] = [];
  const log = console.log;
  const error = console.error;
  process.env.ELANOUS_STATE_DIR = universeRoot;
  process.env.ELANOUS_CONFIG_DIR = universeRoot;
  process.env.HOME = universeRoot;
  process.exitCode = 0;
  console.log = (...args: unknown[]) => { lines.push(args.map(String).join(' ')); };
  console.error = (...args: unknown[]) => { errors.push(args.map(String).join(' ')); };
  try {
    const { Command } = await import('commander');
    const program = new Command();
    const loop = program.command('loop');
    registerAgentCommands(loop);
    await program.parseAsync(['node', 'elanous', 'loop', 'agent', AGENT, 'tick', '--json']);
  } catch (cause) {
    errors.push(cause instanceof Error ? cause.message : String(cause));
  } finally {
    console.log = log;
    console.error = error;
    if (previous.state === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previous.state;
    if (previous.config === undefined) delete process.env.ELANOUS_CONFIG_DIR; else process.env.ELANOUS_CONFIG_DIR = previous.config;
    if (previous.home === undefined) delete process.env.HOME; else process.env.HOME = previous.home;
    process.exitCode = previous.exit;
  }
  return { code: errors.length ? 1 : 0, out: lines.join('\n'), err: errors.join('\n') };
}

async function runScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = ctx.universeRoot;
  const home = agentHome(root, AGENT);
  mkdirSync(home, { recursive: true });
  const statePath = join(home, 'state.json');
  writeFileSync(statePath, STATE_BEFORE);
  writeFileSync(join(home, 'leases.json'), JSON.stringify({ 'HAND-T8': LEASE }));

  const lastTickPath = join(home, 'last-tick.json');
  const lastTickBefore = existsSync(lastTickPath) ? readFileSync(lastTickPath, 'utf8') : null;
  const held = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const holder = runLockedTick(home, async () => {
    started.resolve();
    await held.promise;
    return { at: 'holder-still-running' };
  });
  await started.promise;
  let skipped: { code: number; out: string; err: string };
  try {
    skipped = await driveRealTick(root);
  } finally {
    // Read before releasing the holder: releasing lets the holder write last-tick.json.
  }
  const lastTickDuringSkip = existsSync(lastTickPath) ? readFileSync(lastTickPath, 'utf8') : null;
  held.resolve();
  await holder;

  const printed = `${skipped.out}\n${skipped.err}`;
  if (!printed.includes(`"skipped":"${SKIPPED}"`) && !printed.includes(SKIPPED)) {
    return fail('overlapping-tick-not-skipped', { printed, code: skipped.code });
  }
  if (readFileSync(statePath, 'utf8') !== STATE_BEFORE) {
    return fail('state.json-continuity-broken', readFileSync(statePath, 'utf8'));
  }
  // The holder writes last-tick.json when it finishes. The skipped tick must not write it while the lock is held.
  if (lastTickDuringSkip !== lastTickBefore) {
    return fail('skipped-tick-wrote-last-tick', lastTickDuringSkip);
  }
  const lease = readFileSync(join(home, 'leases.json'), 'utf8');
  if (!lease.includes(LEASE)) return fail('hand-lease-not-held', lease);

  const memory = fileAgentMemory(root, AGENT, 'OP');
  const cursor = memory.readState() as { ticks?: number; marker?: string };
  if (cursor.ticks !== 1 || cursor.marker !== 'before-overlap') {
    return fail('state-cursor-changed', cursor);
  }

  const sent: Array<[number, string | number]> = [];
  const alive = new Set([10, 11, 12]);
  let waited = 0;
  let clock = 0;
  const pids = await terminateMissionProcessTree(10, {
    processTable: () => '10 1\n11 10\n12 11\n',
    signal: (pid, signal) => {
      sent.push([pid, signal]);
      if (signal === 0) {
        if (!alive.has(pid)) throw Object.assign(new Error('gone'), { code: 'ESRCH' });
        return;
      }
      if (signal === 'SIGKILL' || (signal === 'SIGTERM' && pid !== 12)) alive.delete(pid);
    },
    now: () => clock,
    wait: async (ms) => { waited += ms; clock += ms; },
  });
  if (JSON.stringify(pids) !== JSON.stringify([12, 11, 10])) return fail('hung-pid-order', pids);
  if (JSON.stringify(sent.filter(([, s]) => s === 'SIGTERM').map(([pid]) => pid)) !== JSON.stringify([12, 11, 10])) {
    return fail('hung-pid-sigterm', sent);
  }
  if (JSON.stringify(sent.filter(([, s]) => s === 'SIGKILL').map(([pid]) => pid)) !== JSON.stringify([12])) {
    return fail('hung-pid-sigkill', sent);
  }
  if (waited !== terminateGraceMs('agent-mission')) return fail('hung-pid-grace', { waited });

  ctx.recorder.event('run-doctor-act-zero', {
    skipped: SKIPPED,
    state: 'continuous',
    lease: LEASE,
    kill: 'SIGTERM-grace-SIGKILL',
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RUN-DOCTOR-ACT-ZERO',
  title: 'Overlapping run-doctor ticks skip, keep state and the hand lease, then the hung PID dies on the existing ladder',
  run: runScene,
}];
