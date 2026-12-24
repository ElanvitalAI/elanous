import { spawn, type ChildProcess } from 'node:child_process';
import { constants } from 'node:os';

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
    || root === 'loop' && command === 'agent' && action === 'tick';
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

export async function runCliWatchdog({ relayIpc = false } = {}): Promise<void> {
  const ownGroup = process.platform !== 'win32';
  const relay = relayIpc && !!process.send;
  const cliArgs = process.argv.slice(1);
  const child = spawn(process.execPath, ownGroup ? [import.meta.path, String(process.pid), relay ? 'ipc' : 'inherit', ...cliArgs] : cliArgs, {
    stdio: ownGroup || relay ? ['inherit', 'inherit', 'inherit', 'ipc'] : 'inherit',
    detached: ownGroup,
    env: { ...process.env, [SUPERVISED]: '1' },
  });
  const closeRelay = relay ? relayParentIpc(child) : () => {};
  const signal = (sig: NodeJS.Signals) => {
    try {
      if (ownGroup && child.pid) process.kill(-child.pid, sig);
      else child.kill(sig);
    } catch { /* process group already exited */ }
  };

  let deadline: ReturnType<typeof setTimeout> | undefined;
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
  try {
    process.exitCode = await new Promise<number>((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (code, sig) => {
        // The train supervisor can stop the scheduler directly to recover
        // its scan snapshot. Reap any Git process left in the worker group.
        if (deadline || relay) signal('SIGKILL');
        if (deadline) {
          resolve(SIGTERM_EXIT);
        } else resolve(exitStatus(code, sig));
      });
    });
  } finally {
    if (deadline) clearTimeout(deadline);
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
  const cli = spawn(process.execPath, cliArgs, {
    stdio: relay ? ['inherit', 'inherit', 'inherit', 'ipc'] : 'inherit',
  });
  const closeRelay = relay ? relayParentIpc(cli) : () => {};

  const killGroup = () => process.kill(-process.pid, 'SIGKILL');
  let orphanDeadline: ReturnType<typeof setTimeout> | undefined;
  const parentDisconnected = () => {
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
