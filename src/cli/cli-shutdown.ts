import { spawn, type ChildProcess } from 'node:child_process';
import { constants } from 'node:os';
import { resolve } from 'node:path';
import { installTestParentWatch } from '../instance/test-parent-watch.js';

const GRACE_MS = 4_000; // not-policy: leaves 1000 ms for delivery and exit within the five-second SIGTERM contract.
const SIGTERM_EXIT = 143;
const GRACEFUL_COMMANDS = new Set([
  'acp-server', 'a2a serve', 'brain relay serve', 'work browser companion serve',
  'control serve', 'control member', 'hooks serve', 'land train serve',
  'mcp serve', 'msg serve', 'nexus', 'nexus run', 'nexus pwa dev',
  'nexus pwa start', 'nexus pwa test', 'relay serve', 'side', 'side side',
  'side serve', 'side mcp serve', 'side acp serve',
]);
const ROOT_VALUE_FLAGS = new Set([
  '--config-dir', '--test-state-dir', '--state-dir', '--remote', '--name', '--provider', '--model', '--tui',
]);

function cliCommandPath(args: readonly string[]): readonly string[] {
  let index = 0;
  while (args[index]?.startsWith('-')) {
    if (ROOT_VALUE_FLAGS.has(args[index]!)) index++;
    index++;
  }
  const end = args.findIndex((arg, at) => at >= index && arg.startsWith('-'));
  return args.slice(index, end < 0 ? undefined : end);
}

/** A batch of bodies stops each one, keeps its work and writes the result HQ reads: more than one command's five seconds (BATCH-STOP-SAYS-RESULT). */
function graceMs(command: string): number {
  if (command !== 'fleet batch') return GRACE_MS;
  const { terminateGraceMs } = require('../shell-primitive/terminate-tree.js') as typeof import('../shell-primitive/terminate-tree.js');
  return Math.max(GRACE_MS, terminateGraceMs('fleet-batch'));
}

export function installCliShutdown(args: readonly string[]): void {
  const command = cliCommandPath(args);
  const graceful = command.length === 0 || GRACEFUL_COMMANDS.has(command.join(' '));
  // Keep this listener installed throughout dispatch. Logging sinks inspect
  // listenerCount after flushing to decide whether to re-raise the signal.
  let stopping = false;
  process.on('SIGTERM', () => {
    if (stopping) return;
    stopping = true;
    if (!graceful) process.exitCode = SIGTERM_EXIT;
    // Existing signal listeners run their cleanup, and beforeExit can finish
    // a normal shutdown. A leaked handle cannot extend the grace period.
    setTimeout(() => {
      process.stderr.write('elanous: SIGTERM shutdown deadline exceeded\n');
      process.exit(SIGTERM_EXIT);
    }, graceMs(command.join(' '))).unref();
  });
}

const RESULT_SAID_MS = 180_000; // not-policy: a batch has nothing left to do after its result; HQ takes the result itself two minutes later.
/** A batch has written its result. Something that one of its bodies left open may not keep the program: it held its seat and its result for hours
 *  (1 January, three seats). In another program, as a scene that runs the command in its own process, nothing is ended. */
export function endAfterResult(args: readonly string[] = process.argv.slice(2), waitMs = RESULT_SAID_MS): void {
  if (cliCommandPath(args).join(' ') !== 'fleet batch') return;
  setTimeout(() => {
    process.stderr.write('elanous: the result is written and something is still open; the program ends here\n');
    process.exit();
  }, waitMs).unref();
}

const SUPERVISED = 'ELANOUS_CLI_SHUTDOWN_CHILD';

export function needsCliWatchdog(args: readonly string[]): boolean {
  if (process.env[SUPERVISED] === '1') {
    delete process.env[SUPERVISED];
    return false;
  }
  const [root, command, subcommand, action] = cliCommandPath(args);
  // These paths use synchronous Git and cannot dispatch signals while it runs.
  const managedTrain = !!process.send && process.env.ELANOUS_LAND_TRAIN_WORKER === '1';
  return root === 'land' && command === 'graph' && (subcommand === 'plan' || subcommand === 'tick')
    || root === 'land' && command === 'train' && subcommand === 'serve' && !managedTrain
    || root === 'loop' && command === 'guardian' && subcommand === 'pulse'
    || root === 'loop' && command === 'agent' && action === 'tick';
}

const isGuardianPulse = (args: readonly string[]): boolean => cliCommandPath(args).join(' ') === 'loop guardian pulse';
interface PulseGuard { root: string; capSec: number; startedAt: string; build: unknown }

function pulseGuardConfig(scene?: { root: string; capSec: number }): PulseGuard {
  const { extractConfigDirFlag } = require('./config-dir-flag.js') as typeof import('./config-dir-flag.js');
  const { extractTestStateDirFlag } = require('./test-state-dir-flag.js') as typeof import('./test-state-dir-flag.js');
  const { extractTestFlag, resolveTestRoot } = require('./test-flag.js') as typeof import('./test-flag.js');
  const { effectiveInstanceRoot } = require('../instance/resolve.js') as typeof import('../instance/resolve.js');
  const test = extractTestFlag(process.argv);
  const testRoot = test.globalFound ? resolveTestRoot(process.cwd(), test.globalExplicitDir) : undefined;
  if (test.globalFound && !testRoot) throw new Error('cannot resolve pulse test root');
  const root = resolve(scene?.root ?? extractConfigDirFlag(process.argv).dir ?? testRoot ?? extractTestStateDirFlag(process.argv).dir ?? effectiveInstanceRoot());
  const { pulseRunMaxSec } = require('../kit/guardian-pulse/pulse-turn.js') as typeof import('../kit/guardian-pulse/pulse-turn.js');
  const { cliBuildIdentity } = require('../version/build-stamp.js') as typeof import('../version/build-stamp.js');
  return { root, capSec: scene?.capSec ?? pulseRunMaxSec(root), startedAt: new Date().toISOString(), build: cliBuildIdentity() };
}

function relayParentIpc(child: ChildProcess): () => void {
  if (!process.send) return () => {};
  const fromParent = (message: Parameters<ChildProcess['send']>[0]) => {
    if (child.connected) child.send(message, () => {});
  };
  const fromChild = (message: Parameters<ChildProcess['send']>[0]) => {
    if (process.connected) process.send?.(message, () => {});
  };
  process.on('message', fromParent);
  child.on('message', fromChild);
  return () => {
    process.off('message', fromParent);
    child.off('message', fromChild);
    if (process.connected) process.disconnect?.();
  };
}

export async function runCliWatchdog({ relayIpc = false, pulseScene }: { relayIpc?: boolean; pulseScene?: { root: string; capSec: number } } = {}): Promise<void> {
  const ownGroup = process.platform !== 'win32';
  const relay = relayIpc && !!process.send;
  const cliArgs = process.argv.slice(1);
  const pulse = isGuardianPulse(cliArgs.slice(1));
  const pulseConfig = pulse ? pulseGuardConfig(pulseScene) : undefined;
  const child = spawn(process.execPath, ownGroup ? [import.meta.path, String(process.pid), relay ? 'ipc' : 'inherit', ...cliArgs] : cliArgs, {
    stdio: ownGroup || relay ? ['inherit', 'inherit', 'inherit', 'ipc'] : 'inherit',
    detached: ownGroup,
    env: { ...process.env, [SUPERVISED]: '1', ...(pulseConfig ? { ELANOUS_PULSE_GUARD: JSON.stringify(pulseConfig) } : {}) },
  });
  const closeRelay = relay ? relayParentIpc(child) : () => {};
  const signal = (sig: NodeJS.Signals) => {
    try {
      if (ownGroup && child.pid) process.kill(-child.pid, sig);
      else child.kill(sig);
    } catch { /* process group already exited */ }
  };

  let deadline: ReturnType<typeof setTimeout> | undefined;
  let pulseBackup: ReturnType<typeof setTimeout> | undefined;
  let pulseBackupKill: ReturnType<typeof setTimeout> | undefined;
  if (pulse) child.on('message', (message: unknown) => {
    if (!message || typeof message !== 'object') return;
    const m = message as { kind?: string; deadlineMs?: number };
    if (m.kind !== 'guardian-pulse-deadline' || typeof m.deadlineMs !== 'number' || pulseBackup) return;
    pulseBackup = setTimeout(() => {
      signal('SIGTERM');
      pulseBackupKill = setTimeout(() => signal('SIGKILL'), GRACE_MS);
    }, Math.max(0, m.deadlineMs + GRACE_MS - Date.now()));
  });
  const terminate = () => {
    if (deadline) return;
    deadline = setTimeout(() => {
      signal('SIGKILL');
      process.stderr.write('elanous: SIGTERM watchdog killed the command group\n');
      process.exit(SIGTERM_EXIT);
    }, GRACE_MS);
    // A synchronous Git child needs the same signal so it can return and
    // let the CLI dispatch its cleanup handlers.
    signal('SIGTERM');
  };
  const interrupt = () => signal('SIGINT');
  // Terminal hangup and quit enter the same graceful shutdown path as TERM.
  const shutdownSignals: NodeJS.Signals[] = ownGroup ? ['SIGTERM', 'SIGHUP', 'SIGQUIT'] : ['SIGTERM'];
  for (const sig of shutdownSignals) process.on(sig, terminate);
  process.on('SIGINT', interrupt);
  if (relay) process.once('disconnect', terminate);
  const parentWatch = installTestParentWatch({
    argv: process.argv,
    env: process.env,
    // A pulse outlives its starter on purpose: its own limit ends it.
    onParentExit: () => { if (!pulse) terminate(); },
  });
  try {
    process.exitCode = await new Promise<number>((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (code, sig) => {
        // The train supervisor can stop the scheduler directly to recover
        // its scan snapshot. Reap any Git process left in the worker group.
        if (deadline || relay || pulse) signal('SIGKILL');
        if (deadline) {
          resolve(SIGTERM_EXIT);
        } else resolve(exitStatus(code, sig));
      });
    });
  } finally {
    parentWatch.stop();
    if (deadline) clearTimeout(deadline);
    if (pulseBackup) clearTimeout(pulseBackup);
    if (pulseBackupKill) clearTimeout(pulseBackupKill);
    for (const sig of shutdownSignals) process.off(sig, terminate);
    process.off('SIGINT', interrupt);
    process.off('disconnect', terminate);
    closeRelay();
  }
}

function exitStatus(code: number | null, signal: NodeJS.Signals | null): number {
  return code ?? (signal ? 128 + constants.signals[signal] : 1); // 출처: shell convention for signal exits.
}

async function guardCliGroup(watchdogPid: number, relay: boolean, cliArgs: string[]): Promise<void> {
  // This process leads the detached group and can observe the watchdog even
  // while the actual CLI is blocked in synchronous Git.
  if (process.ppid !== watchdogPid) return;
  const keepGuarding = () => {};
  process.on('SIGTERM', keepGuarding);
  process.on('SIGINT', keepGuarding);
  const pulse = isGuardianPulse(cliArgs.slice(1));
  const config = pulse ? JSON.parse(process.env.ELANOUS_PULSE_GUARD ?? 'null') as PulseGuard | null : null;
  const cli = spawn(process.execPath, cliArgs, {
    stdio: relay || pulse ? ['inherit', 'inherit', 'inherit', 'ipc'] : 'inherit',
  });
  const closeRelay = relay ? relayParentIpc(cli) : () => {};

  const killGroup = () => process.kill(-process.pid, 'SIGKILL');
  let pulseDeadline: ReturnType<typeof setTimeout> | undefined;
  let pulseActive = false;
  let pulseRecorded = false;
  let pulseCutScheduled = false;
  let pulseNaturallyExited = false;
  cli.once('exit', (_code, signal) => { pulseNaturallyExited = signal === null; });
  const recordPulseCut = () => {
    if (!config || !pulseActive || pulseRecorded || pulseCutScheduled || cli.exitCode !== null || cli.signalCode !== null) return;
    pulseCutScheduled = true;
    setTimeout(() => {
      pulseCutScheduled = false;
      if (!config || !pulseActive || pulseRecorded || pulseNaturallyExited || cli.exitCode !== null || cli.signalCode !== null) return;
      pulseRecorded = true;
      const { root, startedAt, build } = config;
      try {
        const { fileAgentMemory } = require('../loop-agent/memory.js') as typeof import('../loop-agent/memory.js');
        const { readPulseStep } = require('../kit/guardian-pulse/pulse-turn.js') as typeof import('../kit/guardian-pulse/pulse-turn.js');
        const elapsedSec = (Date.now() - Date.parse(startedAt)) / 1000;
        const step = readPulseStep(root, cli.pid);
        fileAgentMemory(root, 'guardian', 'OP').appendCase({ at: new Date().toISOString(), kind: 'probe', subject: 'pulse-timeout', why: `step ${step} · ran ${elapsedSec}s`, decidedBy: 'GUARDIAN', supervisedBy: 'OP', extra: { step, elapsedSec, build, startedAt } });
      } catch (error) {
        process.stderr.write(`guardian pulse timeout ledger: ${String(error)}\n`);
      }
    }, 50);
  };
  if (pulse && config) {
    const { startedAt, capSec } = config;
    // An outer supervisor may cut the group before the pulse deadline.
    process.on('SIGTERM', recordPulseCut);
    pulseDeadline = setTimeout(() => {
      recordPulseCut();
      process.kill(-process.pid, 'SIGTERM');
      setTimeout(killGroup, GRACE_MS);
    }, Math.max(0, Date.parse(startedAt) + capSec * 1000 - Date.now()));
    if (process.connected) process.send?.({ kind: 'guardian-pulse-deadline', deadlineMs: Date.parse(startedAt) + capSec * 1000 });
  }
  if (pulse) cli.on('message', (message: unknown) => {
    if (!message || typeof message !== 'object') return;
    const m = message as { kind?: string; root?: string };
    if (typeof m.root !== 'string' || !config || resolve(m.root) !== config.root) return;
    if (m.kind === 'guardian-pulse-finished') {
      pulseActive = false;
      if (pulseDeadline) clearTimeout(pulseDeadline);
      return;
    }
    if (m.kind === 'guardian-pulse' && cli.connected) {
      pulseActive = true;
      cli.send({ kind: 'guardian-pulse-armed' }, () => {});
    }
  });
  let orphanDeadline: ReturnType<typeof setTimeout> | undefined;
  const parentDisconnected = () => {
    recordPulseCut();
    orphanDeadline = setTimeout(() => {
      process.stderr.write('elanous: watchdog exited, killing the command group\n');
      killGroup();
    }, GRACE_MS);
    process.kill(-process.pid, 'SIGTERM');
  };
  // Only the guard holds the watchdog's IPC endpoint. Git cannot inherit it.
  process.once('disconnect', parentDisconnected);

  try {
    process.exitCode = await new Promise<number>((resolve, reject) => {
      cli.once('error', reject);
      cli.once('exit', (code, signal) => resolve(exitStatus(code, signal)));
    });
  } finally {
    process.off('disconnect', parentDisconnected);
    if (pulseDeadline) clearTimeout(pulseDeadline);
    if (orphanDeadline) clearTimeout(orphanDeadline);
    if (process.ppid !== watchdogPid) killGroup();
    process.off('SIGTERM', keepGuarding);
    process.off('SIGINT', keepGuarding);
    closeRelay();
  }
}

if (import.meta.main) {
  const [watchdogPid, transport, ...cliArgs] = process.argv.slice(2);
  await guardCliGroup(Number(watchdogPid), transport === 'ipc', cliArgs);
}
