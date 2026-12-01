// EVIDENCE-RUN-INSTALLED-COMMIT-MISSING — synthetic test-universe proof:
//   1) Installed package tree (no .git; install.json commit = SHA present in HQ bare repo) with poisoned GIT_DIR env
//      -> evidenceHeadSha reads install.json SHA, dispatchChecklistEvidenceRemote pushes from HQ bare repo (no GIT_DIR
//      workaround), dispatches rc 0, records 1 E4 line, commit-missing 0.
//   2) Installed package tree whose commit SHA is absent from HQ bare repo
//      -> refused with 1 line containing "commit-missing" and the HQ repo path, 0 pushes, 0 remote runs, 0 E4 lines.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'bun:test';
import {
  checklistSeatHost,
  dispatchChecklistEvidenceRemote,
  evidenceHeadSha,
  runChecklistEvidence,
  type ChecklistEvidenceRunDeps,
} from '../cli/release-checklist-read-cli.js';
import {
  dispatchEvidenceRun,
  EVIDENCE_RECEIPT_MARKER,
  type EvidenceRunReceipt,
  type EvidenceRunRequest,
} from './checklist-evidence-run.js';
import {
  realGateRemoteRunner,
  resolveGateRemoteSettings,
  withoutGitRepositoryOverrides,
  type GateRemoteRunner,
} from '../self-implement/gate-remote.js';

const tempRoots: string[] = [];
const makeRoot = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'evidence-installed-commit-'));
  tempRoots.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of tempRoots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function git(cwd: string, args: string[], env: NodeJS.ProcessEnv = process.env): string {
  const run = spawnSync('git', args, { cwd, encoding: 'utf8', env: withoutGitRepositoryOverrides(env) });
  if (run.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${run.stderr}`);
  return run.stdout.trim();
}

function makeHqBareRepoWithCommit(root: string): { hqRepo: string; commit: string } {
  const src = join(root, 'src-repo');
  const hqRepo = join(root, 'hq-bare.git');
  mkdirSync(src, { recursive: true });
  git(src, ['init', '-b', 'main']);
  git(src, ['config', 'user.email', 'sim@example.test']);
  git(src, ['config', 'user.name', 'Sim Author']);
  writeFileSync(join(src, 'README.md'), 'installed evidence commit fixture\n');
  git(src, ['add', 'README.md']);
  git(src, ['commit', '-m', 'seed commit']);
  const commit = git(src, ['rev-parse', 'HEAD']);
  git(root, ['clone', '--bare', src, hqRepo]);
  git(hqRepo, ['update-ref', 'refs/remotes/origin/main', commit]);
  return { hqRepo, commit };
}

function makeInstalledTree(root: string, commit: string): string {
  const versionDir = join(root, 'installed', 'versions', '0.4.2-dev.0-sim');
  const codeRoot = join(versionDir, 'node_modules', 'elanous');
  mkdirSync(codeRoot, { recursive: true });
  writeFileSync(join(versionDir, 'install.json'), JSON.stringify({ version: '0.4.2-dev.0', commit }, null, 2));
  expect(existsSync(join(codeRoot, '.git'))).toBe(false);
  return codeRoot;
}

test('installed package tree (no .git): HQ repo commit dispatches rc 0 + 1 E4 line without GIT_DIR; missing commit refuses with commit-missing + repo path', () => {
  const root = makeRoot();
  const { hqRepo, commit } = makeHqBareRepoWithCommit(root);
  const installedRoot = makeInstalledTree(root, commit);
  const missingSha = 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef';
  const prevGitDir = process.env.GIT_DIR;

  try {
    // Poison GIT_DIR with a nonexistent path to prove GIT_DIR workaround is never used.
    process.env.GIT_DIR = join(root, 'poisoned-git-dir');
    expect(evidenceHeadSha(installedRoot)).toBe(commit);

    const settings = resolveGateRemoteSettings({ mirror: join(root, 'remote-mirror.git') });
    let pushCount = 0;
    let sshCalls = 0;
    let lastRequest: EvidenceRunRequest | null = null;

    const fakeRunner: GateRemoteRunner = {
      local(cmd, args, cwd, options) {
        if (cmd === 'git' && args[0] === 'push') {
          pushCount++;
          return { rc: 0, stdout: 'pushed\n', stderr: '' };
        }
        return realGateRemoteRunner.local(cmd, args, cwd, options);
      },
      ssh(host, _script, _timeoutMs) {
        sshCalls++;
        const receipt: EvidenceRunReceipt = {
          runId: lastRequest!.runId,
          cellId: lastRequest!.cellId,
          version: lastRequest!.version,
          host,
          selfReportedHost: host,
          ledgerHost: lastRequest!.ledgerHost,
          commit: lastRequest!.commit,
          command: lastRequest!.argv.join(' '),
          rc: 0,
          durationMs: 42,
          at: '2026-12-01T00:00:00.000Z',
        };
        return { rc: 0, stdout: `${EVIDENCE_RECEIPT_MARKER}${JSON.stringify(receipt)}\n`, stderr: '1 pass\n__GATE_REMOTE_RC=0\n' };
      },
    };

    const dispatchWithFake = (req: EvidenceRunRequest) => {
      lastRequest = req;
      return dispatchChecklistEvidenceRemote(
        req,
        installedRoot,
        settings,
        (r, repo, opts) => dispatchEvidenceRun(r, repo, { ...opts, runner: fakeRunner }),
        hqRepo,
      );
    };

    const evidenceLines: string[] = [];
    const dispatchEvents: Array<Record<string, unknown>> = [];
    const cell = {
      id: 'EVIDENCE-RUN-INSTALLED-COMMIT-MISSING',
      title: '설치본 evidence run — 완료 경계 증거 명령: bun test src/release-loop/evidence-installed-commit.test.ts',
      status: 'yellow' as const,
      updatedAt: '2026-12-01T00:00:00.000Z',
      updatedBy: 'sim',
    };

    const deps: ChecklistEvidenceRunDeps = {
      hqWriteAllowed: () => true,
      readItem: () => cell,
      localHost: () => checklistSeatHost(),
      execute: () => { throw new Error('HQ host must dispatch remotely, never run locally'); },
      log: () => {},
      appendEvidence: (_version, _item, line) => { evidenceLines.push(line); },
      now: () => new Date('2026-12-01T00:00:00.000Z'),
      runId: () => 'run-installed-sim-1',
      cwd: installedRoot,
      registryHosts: () => [{ key: 'sim-host-a', host: 'sim-host-a' }],
      headSha: () => evidenceHeadSha(installedRoot),
      dispatch: dispatchWithFake,
      logDispatch: (data) => { dispatchEvents.push(data); },
      remoteEventObserved: () => true,
    };

    // 1) Existing commit in HQ bare repo -> push + dispatch rc 0, 1 E4 line, commit-missing 0
    const okResult = runChecklistEvidence('0.4.2', cell.id, deps);
    expect(okResult.rc).toBe(0);
    expect(okResult.dispatch?.executedOn).toBe('sim-host-a');
    expect(okResult.dispatch?.commit).toBe(commit);
    expect(okResult.dispatch?.eventObserved).toBe(true);
    expect(okResult.dispatch?.skipped).toEqual([]);
    expect(evidenceLines).toHaveLength(1);
    expect(evidenceLines[0]).toContain('E4 test 층');
    expect(evidenceLines[0]).toContain('rc 0');
    expect(okResult.evidenceLine).toBe(evidenceLines[0]);
    expect(dispatchEvents).toHaveLength(1);
    expect(pushCount).toBe(1);
    expect(sshCalls).toBe(1);

    // 2) Missing commit absent from HQ bare repo -> single refusal containing commit-missing + repo path
    const missingOutcome = dispatchWithFake({ ...lastRequest!, commit: missingSha });
    expect(missingOutcome.kind).toBe('unreachable');
    if (missingOutcome.kind === 'unreachable') {
      expect(missingOutcome.reason).toContain('commit-missing');
      expect(missingOutcome.reason).toContain(hqRepo);
    }
    expect(pushCount).toBe(1);
    expect(sshCalls).toBe(1);
    expect(evidenceLines).toHaveLength(1);
  } finally {
    if (prevGitDir === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = prevGitDir;
  }
});
