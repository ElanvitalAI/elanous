import { spawn } from 'node:child_process';
import { constants } from 'node:os';

const GRACE_MS = 4_500; // not-policy: leaves 500 ms for delivery and exit within the five-second SIGTERM contract.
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
    }, GRACE_MS).unref();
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
  return root === 'land' && command === 'graph' && (subcommand === 'plan' || subcommand === 'tick')
    || root === 'loop' && command === 'agent' && action === 'tick';
}

export async function runCliWatchdog(): Promise<void> {
  const ownGroup = process.platform !== 'win32';
  const cliArgs = process.argv.slice(1);
  const child = spawn(process.execPath, ownGroup ? [import.meta.path, String(process.pid), ...cliArgs] : cliArgs, {
    stdio: ownGroup ? ['inherit', 'inherit', 'inherit', 'ipc'] : 'inherit',
    detached: ownGroup,
    env: { ...process.env, [SUPERVISED]: '1' },
  });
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
  try {
    process.exitCode = await new Promise<number>((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (code, sig) => {
        if (deadline) {
          signal('SIGKILL');
          resolve(SIGTERM_EXIT);
        } else resolve(exitStatus(code, sig));
      });
    });
  } finally {
    if (deadline) clearTimeout(deadline);
    for (const sig of shutdownSignals) process.off(sig, terminate);
    process.off('SIGINT', interrupt);
  }
}

function exitStatus(code: number | null, signal: NodeJS.Signals | null): number {
  return code ?? (signal ? 128 + constants.signals[signal] : 1); // 출처: shell convention for signal exits.
}

async function guardCliGroup(watchdogPid: number, cliArgs: string[]): Promise<void> {
  // This process leads the detached group and can observe the watchdog even
  // while the actual CLI is blocked in synchronous Git.
  if (process.ppid !== watchdogPid) return;
  const keepGuarding = () => {};
  process.on('SIGTERM', keepGuarding);
  process.on('SIGINT', keepGuarding);
  const cli = spawn(process.execPath, cliArgs, { stdio: 'inherit' });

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
  }
}

if (import.meta.main) {
  const [watchdogPid, ...cliArgs] = process.argv.slice(2);
  await guardCliGroup(Number(watchdogPid), cliArgs);
}
