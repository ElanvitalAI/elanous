import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { DecisionLedger, type DecisionEntry, type RaiseInput } from '../../../decisions/decision-ledger.js';

export interface IsolatedDecisionUniverse {
  readonly root: string;
  readonly stateDir: string;
  readonly releaseRoot: string;
  readonly repoRootA: string;
  readonly repoRootB: string;
  readonly binDir: string;
  readonly cleanup: () => void;
}

export interface DecisionGitReadProbeResult {
  readonly ok: boolean;
  readonly elapsedMs: number;
  readonly entry?: DecisionEntry;
  readonly ledgerLineCount: number;
  readonly errorMessage?: string;
}

export interface SyntheticDecisionRaiseEvent {
  readonly type: 'decision.raise';
  readonly outcome: 'raised' | 'error';
  readonly delaySeconds: number;
  readonly decisionId?: string;
  readonly errorMessage?: string;
}

const SAMPLE_RAISE_INPUT: RaiseInput = {
  title: 'Ship decision git tolerance reproducer?',
  category: 'publish',
  scqa: {
    s: 'Decision ledger inspects origin/main metadata when raising a card.',
    c: 'A loaded host slows git beyond 1 second and breaks raising.',
  },
  options: [
    { key: 'a', label: 'Measure', consequence: 'Captures baseline behavior' },
    { key: 'b', label: 'Skip', consequence: 'No measurement recorded' },
  ],
  recommendation: { option: 'a', why: 'Verify real entrypoint under git latency' },
  raisedBy: { agent: 'codex', track: 'S' },
};

function initRepoWithOriginMain(root: string, name: string, version: string, gitBin: string): string {
  const remoteDir = join(root, `${name}-remote.git`);
  const repoDir = join(root, name);
  execFileSync(gitBin, ['init', '--bare', remoteDir], { stdio: 'ignore' });
  execFileSync(gitBin, ['init', repoDir], { stdio: 'ignore' });
  execFileSync(gitBin, ['-C', repoDir, 'config', 'user.email', 'test@example.com'], { stdio: 'ignore' });
  execFileSync(gitBin, ['-C', repoDir, 'config', 'user.name', 'Test'], { stdio: 'ignore' });
  writeFileSync(join(repoDir, 'package.json'), `${JSON.stringify({ name, version })}\n`);
  execFileSync(gitBin, ['-C', repoDir, 'add', 'package.json'], { stdio: 'ignore' });
  execFileSync(gitBin, ['-C', repoDir, 'commit', '-m', 'init'], { stdio: 'ignore' });
  execFileSync(gitBin, ['-C', repoDir, 'branch', '-M', 'main'], { stdio: 'ignore' });
  execFileSync(gitBin, ['-C', repoDir, 'remote', 'add', 'origin', remoteDir], { stdio: 'ignore' });
  execFileSync(gitBin, ['-C', repoDir, 'push', 'origin', 'main'], { stdio: 'ignore' });
  execFileSync(gitBin, ['-C', repoDir, 'fetch', 'origin', 'main'], { stdio: 'ignore' });
  return repoDir;
}

/**
 * Create an isolated filesystem universe with two separate git repositories (`repoRootA`, `repoRootB`)
 * and a shim `git` wrapper that delays `for-each-ref` while leaving other git commands live.
 */
export function createIsolatedDecisionGitUniverse(): IsolatedDecisionUniverse {
  const root = mkdtempSync(join(tmpdir(), 'decisions-git-load-'));
  const realGitRes = spawnSync('which', ['git'], { encoding: 'utf8' });
  const realGit = realGitRes.status === 0 ? realGitRes.stdout.trim() : 'git';

  const stateDir = join(root, 'state');
  const releaseRoot = join(stateDir, 'release');
  mkdirSync(releaseRoot, { recursive: true });

  const repoRootA = initRepoWithOriginMain(root, 'repo-a', '0.4.9', realGit);
  const repoRootB = initRepoWithOriginMain(root, 'repo-b', '0.4.10', realGit);

  const binDir = join(root, 'bin');
  mkdirSync(binDir, { recursive: true });
  const delayFile = join(binDir, 'delay-sec');
  writeFileSync(delayFile, '0');
  const shimPath = join(binDir, 'git');
  writeFileSync(
    shimPath,
    `#!/bin/sh
DELAY="$(cat ${JSON.stringify(delayFile)} 2>/dev/null || echo 0)"
if [ "$1" = "for-each-ref" ] && [ -n "$DELAY" ] && [ "$DELAY" != "0" ]; then
  sleep "$DELAY"
fi
exec ${JSON.stringify(realGit)} "$@"
`,
  );
  chmodSync(shimPath, 0o755);

  return {
    root,
    stateDir,
    releaseRoot,
    repoRootA,
    repoRootB,
    binDir,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

/**
 * Execute `DecisionLedger.raise` through the real exported entrypoint under controlled git latency.
 */
export function runDecisionRaiseWithGitDelay(
  universe: Pick<IsolatedDecisionUniverse, 'stateDir' | 'releaseRoot' | 'binDir'>,
  repoRoot: string,
  delaySeconds: number,
  options: { now?: () => Date; ledger?: DecisionLedger; refs?: string[] } = {},
): { result: DecisionGitReadProbeResult; ledger: DecisionLedger; event: SyntheticDecisionRaiseEvent } {
  const prevPath = process.env.PATH ?? '';
  const delayFile = join(universe.binDir, 'delay-sec');
  process.env.PATH = `${universe.binDir}${delimiter}${prevPath}`;
  writeFileSync(delayFile, String(delaySeconds));

  const ledger =
    options.ledger ??
    new DecisionLedger({
      stateDir: universe.stateDir,
      releaseRoot: universe.releaseRoot,
      repoRoot,
      codenames: {},
      now: options.now ?? (() => new Date(Date.now() + 60_000)),
    });

  const startedAt = Date.now();
  try {
    const entry = ledger.raise({
      ...SAMPLE_RAISE_INPUT,
      ...(options.refs ? { refs: options.refs } : {}),
    });
    const elapsedMs = Date.now() - startedAt;
    const ledgerLineCount = readLedgerCount(ledger.path);
    return {
      ledger,
      result: { ok: true, elapsedMs, entry, ledgerLineCount },
      event: { type: 'decision.raise', outcome: 'raised', delaySeconds, decisionId: entry.id },
    };
  } catch (error) {
    const elapsedMs = Date.now() - startedAt;
    const errorMessage = error instanceof Error ? error.message : String(error);
    const ledgerLineCount = readLedgerCount(ledger.path);
    return {
      ledger,
      result: { ok: false, elapsedMs, ledgerLineCount, errorMessage },
      event: { type: 'decision.raise', outcome: 'error', delaySeconds, errorMessage },
    };
  } finally {
    process.env.PATH = prevPath;
    writeFileSync(delayFile, '0');
  }
}

function readLedgerCount(path: string): number {
  try {
    return readFileSync(path, 'utf8')
      .split('\n')
      .filter((line) => line.trim().length > 0).length;
  } catch {
    return 0;
  }
}
