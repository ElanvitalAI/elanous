import { spawnSync } from 'node:child_process';
import { runGitCommand } from '../../src/git-fs/runner.js';

export interface RailVerificationPlan {
  readonly scenarios: readonly string[];
  readonly focusedTest: readonly string[];
  readonly simKit: readonly string[];
}

export interface RawResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly error?: string;
}

export interface RailVerificationRecord {
  readonly head: string;
  readonly scenarios: readonly string[];
  readonly focusedTest: RawResult & { readonly argv: readonly string[] };
  readonly simKit: RawResult & { readonly argv: readonly string[] };
}

export function recordRailVerification(
  plan: RailVerificationPlan,
  run: (argv: readonly string[]) => RawResult,
): RailVerificationRecord {
  function cleanHead(): string {
    const head = run(['git', 'rev-parse', '--verify', 'HEAD']);
    const status = run(['git', 'status', '--porcelain=v1', '--untracked-files=all']);
    if (head.status !== 0 || !/^[a-f0-9]{40}$/.test(head.stdout.trim())) {
      throw new Error('Cannot resolve the tested implementation HEAD');
    }
    if (status.status !== 0 || status.stdout !== '') {
      throw new Error('Verification requires a clean implementation checkout');
    }
    return head.stdout.trim();
  }

  const head = cleanHead();
  const focusedTest = { argv: plan.focusedTest, ...run(plan.focusedTest) };
  const simKit = { argv: plan.simKit, ...run(plan.simKit) };
  if (cleanHead() !== head) throw new Error('Implementation HEAD changed during verification');
  return { head, scenarios: plan.scenarios, focusedTest, simKit };
}

export function runRailVerificationCommand(cwd: string, argv: readonly string[]): RawResult {
  const [command, ...args] = argv;
  if (command === 'git') return runGitCommand(cwd, args, { timeout: 30_000 });
  if (!command) throw new Error('Verification command is empty');
  const result = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    // A stalled command remains visible in the record and cannot stall the cell indefinitely.
    timeout: 120_000,
    killSignal: 'SIGKILL',
  });
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    ...(result.error || result.signal ? { error: result.error?.message ?? result.signal! } : {}),
  };
}
