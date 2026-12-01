import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { computeFedKpi, parseGitLandLog } from '../../fed-state/kpi.js';
import { readFacts, recordFact, type Fact } from '../../fed-state/ledger.js';
import { setCliStderrSink } from '../../git-fs/cli-stderr.js';
import { runGhCliWithResult } from '../../git-fs/gh-cli.js';
import { runGitCli } from '../../git-fs/git-cli.js';
import {
  aggregateLandAttribution,
  buildAttributedLandFact,
  classifyAuthorBucket,
  evaluatePushAttribution,
  formatPrAuthorLine,
  injectCommitTrailersIntoArgs,
  injectPrCreateAttribution,
  parseAttributionSignals,
  resolveAuthorFingerprint,
} from './index.js';

const dirs: string[] = [];
function scratch(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function runRawGit(cwd: string, args: readonly string[]): string {
  const res = spawnSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'sim-author',
      GIT_AUTHOR_EMAIL: 'sim@example.test',
      GIT_COMMITTER_NAME: 'sim-author',
      GIT_COMMITTER_EMAIL: 'sim@example.test',
    },
  });
  expect(res.status, res.stderr).toBe(0);
  return res.stdout;
}

function invokeGitDoor(args: string[], envPatch: Record<string, string | undefined>, cwd?: string): { exitCode: number; stderr: string } {
  const savedEnv: Record<string, string | undefined> = {};
  const keys = new Set([
    ...Object.keys(envPatch),
    'ELANOUS_TRACK', 'ELANOUS_SEAT', 'ELANOUS_ELS_PANE', 'ELANOUS_ELS_PARENT_PANE', 'ELANOUS_NEST_DEPTH', 'COORD_ID',
    'ELANOUS_AUTHOR_RUNTIME', 'ELANOUS_RUNTIME', 'ELANOUS_AUTHOR_MODEL', 'ELANOUS_MODEL', 'ELANOUS_AUTHOR_PROVIDER', 'ELANOUS_PROVIDER',
    'ELANOUS_TA_RUN_ID', 'ELANOUS_HARNESS_RUN_ID', 'ELANOUS_GRAPH_RUN_ID', 'ELANOUS_RUN_ID', 'ELANOUS_HOST',
    'ELANOUS_SESSION_ID', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ID', 'CODEX_THREAD_ID', 'CODEX_CI', 'CODEX_SANDBOX',
    'ANTHROPIC_MODEL', 'OPENAI_MODEL', 'CODEX_MODEL',
  ]);
  for (const k of keys) {
    savedEnv[k] = process.env[k];
    if (k in envPatch && envPatch[k] !== undefined) process.env[k] = envPatch[k];
    else delete process.env[k];
  }
  const prevCwd = process.cwd();
  const prevExitCode = process.exitCode;
  const stderrParts: string[] = [];
  setCliStderrSink((entry) => { stderrParts.push(entry.raw.toString('utf8')); });
  try {
    if (cwd) process.chdir(cwd);
    process.exitCode = 0;
    runGitCli(args);
    return { exitCode: Number(process.exitCode ?? 0), stderr: stderrParts.join('') };
  } finally {
    setCliStderrSink(null);
    process.exitCode = prevExitCode ?? 0;
    if (cwd) process.chdir(prevCwd);
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

describe('LAND-AUTHOR-ATTRIBUTION — E4 synthetic universe (Hand · Harness TA · Claude OP + legacy/failure paths)', () => {
  test('E4: 3 synthetic authors flow through git commit door -> gh pr create door -> land ledger with exact 1/1/1 bucket attribution', () => {
    const root = scratch('land-attr-e4-');
    const repo = join(root, 'repo');
    const bare = join(root, 'origin.git');
    const seatHandDir = join(root, 'seats', 'HAND-09');
    const neutralDir = join(root, 'neutral');
    const factsPath = join(root, 'fed-state', 'facts.jsonl');
    mkdirSync(repo, { recursive: true });
    mkdirSync(bare, { recursive: true });
    mkdirSync(seatHandDir, { recursive: true });
    mkdirSync(neutralDir, { recursive: true });

    // Initialize isolated bare origin + working repo on main.
    runRawGit(bare, ['init', '--bare', '-q', '-b', 'main']);
    runRawGit(repo, ['init', '-q', '-b', 'main']);
    runRawGit(repo, ['config', 'user.name', 'sim-author']);
    runRawGit(repo, ['config', 'user.email', 'sim@example.test']);
    runRawGit(repo, ['remote', 'add', 'origin', bare]);
    writeFileSync(join(repo, 'README.md'), 'init\n');
    runRawGit(repo, ['add', 'README.md']);
    runRawGit(repo, ['commit', '-q', '-m', 'chore: initial commit']);
    runRawGit(repo, ['push', '-q', '-u', 'origin', 'main']);

    // Fake gh executable capturing the exact PR body text passed to `gh pr create --body-file <file>`.
    const fakeGh = join(root, 'fake-gh');
    const capturedBodiesDir = join(root, 'captured-bodies');
    mkdirSync(capturedBodiesDir, { recursive: true });
    writeFileSync(fakeGh, `#!/bin/sh
OUT_FILE="$CAPTURED_PR_BODY_OUT"
while [ "$#" -gt 0 ]; do
  case "$1" in
    --body-file|-F)
      cp "$2" "$OUT_FILE"
      shift 2
      ;;
    --body-file=*)
      cp "\${1#--body-file=}" "$OUT_FILE"
      shift
      ;;
    --body|-b)
      printf '%s' "$2" > "$OUT_FILE"
      shift 2
      ;;
    *)
      shift
      ;;
  esac
done
printf 'https://github.example.test/org/repo/pull/999\n'
exit 0
`);
    chmodSync(fakeGh, 0o755);

    const authors = [
      {
        label: 'hand',
        pr: 50001,
        cell: 'CELL-HAND-1',
        file: 'hand.txt',
        subject: 'feat(sim): hand implementation (#50001)',
        cwd: seatHandDir,
        env: {
          ELANOUS_RUNTIME: 'eln',
          ELANOUS_PROVIDER: 'provider-x',
          ELANOUS_MODEL: 'model-a',
          ELANOUS_HOST: 'sim-host-a',
        },
        expectSeat: 'HAND-09',
        expectRuntime: 'eln',
        expectModel: 'provider-x/model-a',
        expectRun: null,
        expectHost: 'sim-host-a',
      },
      {
        label: 'harness-ta',
        pr: 50002,
        cell: 'CELL-TA-1',
        file: 'ta.txt',
        subject: 'feat(sim): ta harness implementation (#50002)',
        cwd: neutralDir,
        env: {
          ELANOUS_TRACK: 'HAND-14',
          ELANOUS_TA_RUN_ID: 'ta-run-42',
          ELANOUS_MODEL: 'provider-y/model-b',
          ELANOUS_HOST: 'sim-host-b',
        },
        expectSeat: 'HAND-14',
        expectRuntime: 'harness',
        expectModel: 'provider-y/model-b',
        expectRun: 'ta-run-42',
        expectHost: 'sim-host-b',
      },
      {
        label: 'claude-op',
        pr: 50003,
        cell: 'CELL-OP-1',
        file: 'claude-op.txt',
        subject: 'feat(sim): claude op subagent implementation (#50003)',
        cwd: neutralDir,
        env: {
          CLAUDECODE: '1',
          ELANOUS_MODEL: 'provider-z/model-c',
          ELANOUS_HOST: 'sim-host-c',
        },
        expectSeat: null,
        expectRuntime: 'claude-code',
        expectModel: 'provider-z/model-c',
        expectRun: null,
        expectHost: 'sim-host-c',
      },
    ] as const;

    const baseTime = Date.parse('2026-12-01T02:00:00.000Z');
    const capturedPrBodies: Record<number, string> = {};

    for (let i = 0; i < authors.length; i++) {
      const a = authors[i]!;
      writeFileSync(join(repo, a.file), `${a.label}\n`);
      runRawGit(repo, ['add', a.file]);

      // 1. State-changing git commit door automatically stamps trailers.
      const commitRes = invokeGitDoor(['-C', repo, 'commit', '-q', '-m', a.subject], { ...a.env }, a.cwd);
      expect(commitRes.exitCode, commitRes.stderr).toBe(0);

      const commitBody = runRawGit(repo, ['log', '-1', '--format=%b']);
      if (a.expectSeat) expect(commitBody).toContain(`Seat: ${a.expectSeat}`);
      else expect(commitBody).not.toContain('Seat:');
      expect(commitBody).toContain(`Runtime: ${a.expectRuntime}`);
      expect(commitBody).toContain(`Model: ${a.expectModel}`);
      if (a.expectRun) expect(commitBody).toContain(`Run: ${a.expectRun}`);
      else expect(commitBody).not.toContain('Run:');
      expect(commitBody).toContain(`Host: ${a.expectHost}`);

      // 2. State-changing gh pr create door automatically appends `작성: …` without mutating caller's body file.
      const bodyFile = join(root, `pr-body-${a.pr}.md`);
      const originalBody = `칸: ${a.cell}\n\nSummary for ${a.label}.\n`;
      writeFileSync(bodyFile, originalBody);
      const capturedOut = join(capturedBodiesDir, `pr-${a.pr}.md`);
      const ghRes = runGhCliWithResult(
        ['pr', 'create', '--title', a.subject, '--body-file', bodyFile],
        {
          bin: fakeGh,
          cwd: a.cwd,
          env: {
            PATH: process.env.PATH,
            HOME: root,
            CAPTURED_PR_BODY_OUT: capturedOut,
            ...a.env,
          },
        },
      );
      expect(ghRes.ok, ghRes.stderr.toString('utf8')).toBe(true);
      expect(readFileSync(bodyFile, 'utf8')).toBe(originalBody);
      const captured = readFileSync(capturedOut, 'utf8');
      capturedPrBodies[a.pr] = captured;
      expect(captured).toContain(`작성: ${a.expectSeat ?? '미식별'}`);
      expect(captured).toContain(`runtime=${a.expectRuntime}`);
      expect(captured).toContain(`model=${a.expectModel}`);
      if (a.expectRun) expect(captured).toContain(`run=${a.expectRun}`);
      expect(captured).toContain(`host=${a.expectHost}`);

      // 3. Record landing in fed-state land ledger preserving the attribution fingerprint.
      const fact = buildAttributedLandFact({
        ts: new Date(baseTime + (i + 1) * 60_000).toISOString(),
        pr: a.pr,
        cell: a.cell,
        source: 'land-graph',
        subject: a.subject,
        commitBody,
        prBody: captured,
      });
      expect(recordFact(fact, factsPath)).toBe(true);
    }

    // Verify ledger preservation + per-author aggregation via computeFedKpi (1 hand · 1 harness-ta · 1 claude-op).
    const { facts } = readFacts({ path: factsPath });
    expect(facts).toHaveLength(3);
    const kpi = computeFedKpi(facts, new Date(baseTime), new Date(baseTime + 3_600_000));
    expect(kpi.landed).toBe(3);
    expect(kpi.landedByAuthor).toEqual({
      total: 3,
      attributed: 3,
      unidentified: 0,
      mixed: 0,
      byBucket: {
        hand: 1,
        tc: 0,
        'harness-ta': 1,
        'claude-op': 1,
        bot: 0,
        unidentified: 0,
      },
      warnings: [],
    });

    // Also verify git log -> parseGitLandLog reads the exact same 3 landed commits from git trailers.
    const rawGitLog = runRawGit(repo, ['log', '-n', '3', '--format=%x1e%cI%x1f%s%x1f%b']);
    const gitFacts = parseGitLandLog(rawGitLog, new Date(Date.now() - 3_600_000), new Date(Date.now() + 3_600_000));
    const gitSummary = aggregateLandAttribution(gitFacts);
    expect(gitSummary.byBucket).toEqual({
      hand: 1,
      tc: 0,
      'harness-ta': 1,
      'claude-op': 1,
      bot: 0,
      unidentified: 0,
    });
    expect(gitSummary.warnings).toEqual([]);
  });

  test('unidentified legacy landings warn without refusing before 2026-12-07, refuse on/after 2026-12-07, and never guess values', () => {
    const legacyBody = 'fix: legacy commit without any attribution trailers\n';
    const beforeEnforce = evaluatePushAttribution(legacyBody, Date.parse('2026-12-01T00:00:00.000Z'));
    expect(beforeEnforce.allowed).toBe(true);
    expect(beforeEnforce.warn).toBe(true);
    expect(beforeEnforce.code).toBe('missing-attribution');
    expect(beforeEnforce.parsed).toMatchObject({
      seat: null,
      runtime: null,
      model: null,
      run: null,
      host: null,
      bucket: 'unidentified',
      unidentified: true,
      mixed: false,
      warning: 'missing-attribution',
    });

    const atEnforce = evaluatePushAttribution(legacyBody, Date.parse('2026-12-07T00:00:00.000Z'));
    expect(atEnforce.allowed).toBe(false);
    expect(atEnforce.warn).toBe(true);
    expect(atEnforce.code).toBe('missing-attribution');

    // Empty env + neutral cwd resolves null for every unknown field (never guesses).
    const emptyFp = resolveAuthorFingerprint({ cwd: '/tmp/neutral-dir', env: {}, hostname: () => '' });
    expect(emptyFp).toEqual({ seat: null, runtime: null, model: null, run: null, host: null });
    expect(formatPrAuthorLine(emptyFp)).toBeNull();
    expect(injectCommitTrailersIntoArgs(['commit', '-m', 'plain'], emptyFp)).toEqual(['commit', '-m', 'plain']);

    // Worker child pane / nested child never inherits parent seat (reuses resolveSeatIdentity #40914).
    const nestedFp = resolveAuthorFingerprint({
      cwd: '/tmp/neutral-dir',
      env: { ELANOUS_TRACK: 'HAND-01', ELANOUS_NEST_DEPTH: '1' },
      hostname: () => 'sim-host',
    });
    expect(nestedFp.seat).toBeNull();
  });

  test('failure path: missing identifiers and mixed-author events are never misattributed to a single author', () => {
    const mixedSeats = parseAttributionSignals(
      'feat: squashed mixed authors (#50010)',
      'Seat: HAND-01\nRuntime: eln\n',
      '작성: HAND-02 (runtime=eln)\n',
    );
    expect(mixedSeats.mixed).toBe(true);
    expect(mixedSeats.bucket).toBe('unidentified');
    expect(mixedSeats.seat).toBeNull();
    expect(mixedSeats.conflictSeats).toEqual(['HAND-01', 'HAND-02']);
    expect(mixedSeats.warning).toContain('mixed-author-attribution');

    const mixedRuntimes = parseAttributionSignals(
      'feat: mixed runtime commit (#50011)',
      'Seat: HAND-05\nRuntime: eln\nRuntime: claude-code\n',
    );
    expect(mixedRuntimes.mixed).toBe(true);
    expect(mixedRuntimes.bucket).toBe('unidentified');
    expect(mixedRuntimes.runtime).toBeNull();
    expect(mixedRuntimes.conflictRuntimes).toEqual(['eln', 'claude-code']);

    const facts: Fact[] = [
      buildAttributedLandFact({
        ts: '2026-12-01T03:00:00.000Z',
        pr: 50010,
        source: 'land-graph',
        subject: 'feat: squashed mixed authors (#50010)',
        commitBody: 'Seat: HAND-01\nRuntime: eln\n',
        prBody: '작성: HAND-02 (runtime=eln)\n',
      }) as Fact,
      buildAttributedLandFact({
        ts: '2026-12-01T03:01:00.000Z',
        pr: 50012,
        source: 'land-graph',
        subject: 'chore: legacy unattributed (#50012)',
        commitBody: '',
      }) as Fact,
      buildAttributedLandFact({
        ts: '2026-12-01T03:02:00.000Z',
        pr: 50013,
        source: 'land-graph',
        subject: 'chore: tc coord (#50013)',
        commitBody: 'Seat: TC\nRuntime: eln\n',
      }) as Fact,
      buildAttributedLandFact({
        ts: '2026-12-01T03:03:00.000Z',
        pr: 50014,
        source: 'land-graph',
        subject: 'chore: bot land (#50014)',
        commitBody: 'Seat: TRAIN-MANAGER\nRuntime: bot\n',
      }) as Fact,
    ];

    const summary = aggregateLandAttribution(facts);
    expect(summary.total).toBe(4);
    expect(summary.attributed).toBe(2);
    expect(summary.unidentified).toBe(2);
    expect(summary.mixed).toBe(1);
    expect(summary.byBucket).toEqual({
      hand: 0,
      tc: 1,
      'harness-ta': 0,
      'claude-op': 0,
      bot: 1,
      unidentified: 2,
    });
    expect(summary.warnings).toHaveLength(2);
    expect(summary.warnings.find((w) => w.ref === '50010')?.warning).toContain('mixed-author-attribution');
    expect(summary.warnings.find((w) => w.ref === '50012')?.warning).toBe('missing-attribution');

    // Also verify push evaluation warns on mixed commit body and classifyAuthorBucket covers all buckets.
    expect(evaluatePushAttribution('Seat: HAND-01\nSeat: CLAUDE-OP\n').code).toBe('mixed-author-attribution');
    expect(classifyAuthorBucket({ seat: 'TC', runtime: 'eln', run: null })).toBe('tc');
    expect(classifyAuthorBucket({ seat: 'DEPENDABOT', runtime: null, run: null })).toBe('bot');

    // PR create attribution skips when caller already wrote both 작성: and Seat:/Runtime:.
    const already = injectPrCreateAttribution(
      ['pr', 'create', '--body', '작성: HAND-01\nSeat: HAND-01\nRuntime: eln\n'],
      { seat: 'HAND-01', runtime: 'eln', model: null, run: null, host: null },
    );
    expect(already.injected).toBe(false);
  });
});
