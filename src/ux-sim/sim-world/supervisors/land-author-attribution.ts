// SIM-WORLD supervisors · SUP-LAND-AUTHOR-ATTRIBUTION (0.4.2 P0 · LAND-AUTHOR-ATTRIBUTION):
// Proves end-to-end synthetic 3-author attribution (Hand · Harness TA · Claude OP) through:
//   1. State-changing git commit door (`runGitCli`) automatically stamping Seat/Runtime/Model/Run/Host trailers
//   2. State-changing gh pr create door (`runGhCliWithResult`) automatically appending `작성: …` without mutating caller body
//   3. Land ledger (`recordFact` + `computeFedKpi` + `parseGitLandLog`) preserving fingerprints with exact 1/1/1 breakdown
//   4. Legacy unattributed commits warning without refusing before 2026-12-07 and refusing on/after 2026-12-07 (never guessing)
//   5. Failure paths: missing identifiers and mixed-author events are never misattributed to a single author
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { computeFedKpi, parseGitLandLog } from '../../../fed-state/kpi.js';
import { readFacts, recordFact, type Fact } from '../../../fed-state/ledger.js';
import { setCliStderrSink } from '../../../git-fs/cli-stderr.js';
import { runGhCliWithResult } from '../../../git-fs/gh-cli.js';
import { runGitCli } from '../../../git-fs/git-cli.js';
import {
  aggregateLandAttribution,
  buildAttributedLandFact,
  evaluatePushAttribution,
  formatPrAuthorLine,
  injectCommitTrailersIntoArgs,
  parseAttributionSignals,
  resolveAuthorFingerprint,
} from '../../../kit/land-attribution/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

function runRawGit(cwd: string, args: readonly string[]): { ok: boolean; stdout: string; stderr: string } {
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
  return { ok: res.status === 0, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

function invokeGitDoor(args: string[], envPatch: Record<string, string | undefined>, cwd: string): { exitCode: number; stderr: string } {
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
    process.chdir(cwd);
    process.exitCode = 0;
    runGitCli(args);
    return { exitCode: Number(process.exitCode ?? 0), stderr: stderrParts.join('') };
  } finally {
    setCliStderrSink(null);
    process.exitCode = prevExitCode ?? 0;
    process.chdir(prevCwd);
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

async function runLandAuthorAttribution(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, `land-attr-${ctx.engine}-s${ctx.seed}`);
  const repo = join(root, 'repo');
  const bare = join(root, 'origin.git');
  const seatHandDir = join(root, 'seats', 'HAND-09');
  const neutralDir = join(root, 'neutral');
  const factsPath = join(root, 'fed-state', 'facts.jsonl');
  const capturedBodiesDir = join(root, 'captured-bodies');
  mkdirSync(repo, { recursive: true });
  mkdirSync(bare, { recursive: true });
  mkdirSync(seatHandDir, { recursive: true });
  mkdirSync(neutralDir, { recursive: true });
  mkdirSync(capturedBodiesDir, { recursive: true });

  for (const step of [
    runRawGit(bare, ['init', '--bare', '-q', '-b', 'main']),
    runRawGit(repo, ['init', '-q', '-b', 'main']),
    runRawGit(repo, ['config', 'user.name', 'sim-author']),
    runRawGit(repo, ['config', 'user.email', 'sim@example.test']),
    runRawGit(repo, ['remote', 'add', 'origin', bare]),
  ]) {
    if (!step.ok) return fail('git-init-failed', step.stderr);
  }
  writeFileSync(join(repo, 'README.md'), `seed ${ctx.seed} ${ctx.engine}\n`);
  for (const step of [
    runRawGit(repo, ['add', 'README.md']),
    runRawGit(repo, ['commit', '-q', '-m', 'chore: initial commit']),
    runRawGit(repo, ['push', '-q', '-u', 'origin', 'main']),
  ]) {
    if (!step.ok) return fail('git-seed-failed', step.stderr);
  }

  const fakeGh = join(root, 'fake-gh');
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
printf 'https://github.example.test/org/repo/pull/999\\n'
exit 0
`);
  chmodSync(fakeGh, 0o755);

  const prBase = 51_000 + ctx.seed * 10;
  const authors: Array<{
    label: string;
    pr: number;
    cell: string;
    file: string;
    subject: string;
    cwd: string;
    env: Record<string, string>;
    expectSeat: string | null;
    expectRuntime: string;
    expectModel: string;
    expectRun: string | null;
    expectHost: string;
  }> = [
    {
      label: 'hand',
      pr: prBase + 1,
      cell: `CELL-HAND-S${ctx.seed}`,
      file: 'hand.txt',
      subject: `feat(sim): hand s${ctx.seed} (#${prBase + 1})`,
      cwd: seatHandDir,
      env: { ELANOUS_RUNTIME: 'eln', ELANOUS_PROVIDER: 'provider-x', ELANOUS_MODEL: 'model-a', ELANOUS_HOST: 'sim-host-a' },
      expectSeat: 'HAND-09' as string | null,
      expectRuntime: 'eln',
      expectModel: 'provider-x/model-a',
      expectRun: null as string | null,
      expectHost: 'sim-host-a',
    },
    {
      label: 'harness-ta',
      pr: prBase + 2,
      cell: `CELL-TA-S${ctx.seed}`,
      file: 'ta.txt',
      subject: `feat(sim): ta s${ctx.seed} (#${prBase + 2})`,
      cwd: neutralDir,
      env: { ELANOUS_TRACK: 'HAND-14', ELANOUS_TA_RUN_ID: `ta-run-${ctx.seed}`, ELANOUS_MODEL: 'provider-y/model-b', ELANOUS_HOST: 'sim-host-b' },
      expectSeat: 'HAND-14' as string | null,
      expectRuntime: 'harness',
      expectModel: 'provider-y/model-b',
      expectRun: `ta-run-${ctx.seed}` as string | null,
      expectHost: 'sim-host-b',
    },
    {
      label: 'claude-op',
      pr: prBase + 3,
      cell: `CELL-OP-S${ctx.seed}`,
      file: 'claude-op.txt',
      subject: `feat(sim): claude-op s${ctx.seed} (#${prBase + 3})`,
      cwd: neutralDir,
      env: { CLAUDECODE: '1', ELANOUS_MODEL: 'provider-z/model-c', ELANOUS_HOST: 'sim-host-c' },
      expectSeat: null as string | null,
      expectRuntime: 'claude-code',
      expectModel: 'provider-z/model-c',
      expectRun: null as string | null,
      expectHost: 'sim-host-c',
    },
  ];

  const baseTime = Date.parse('2026-12-01T02:00:00.000Z');
  for (let i = 0; i < authors.length; i++) {
    const a = authors[i]!;
    writeFileSync(join(repo, a.file), `${a.label}-s${ctx.seed}\n`);
    const added = runRawGit(repo, ['add', a.file]);
    if (!added.ok) return fail('git-add-failed', added.stderr);

    const commitRes = invokeGitDoor(['-C', repo, 'commit', '-q', '-m', a.subject], { ...a.env }, a.cwd);
    if (commitRes.exitCode !== 0) return fail('git-commit-door-failed', { label: a.label, commitRes });

    const bodyRes = runRawGit(repo, ['log', '-1', '--format=%b']);
    if (!bodyRes.ok) return fail('git-log-failed', bodyRes.stderr);
    const commitBody = bodyRes.stdout;
    const seatOk = a.expectSeat ? commitBody.includes(`Seat: ${a.expectSeat}`) : !commitBody.includes('Seat:');
    const runOk = a.expectRun ? commitBody.includes(`Run: ${a.expectRun}`) : !commitBody.includes('Run:');
    if (!seatOk || !runOk || !commitBody.includes(`Runtime: ${a.expectRuntime}`) || !commitBody.includes(`Model: ${a.expectModel}`) || !commitBody.includes(`Host: ${a.expectHost}`)) {
      return fail('commit-trailers-mismatch', { label: a.label, commitBody });
    }

    const bodyFile = join(root, `pr-body-${a.pr}.md`);
    const originalBody = `칸: ${a.cell}\n\nSummary for ${a.label}.\n`;
    writeFileSync(bodyFile, originalBody);
    const capturedOut = join(capturedBodiesDir, `pr-${a.pr}.md`);
    const ghEnv: NodeJS.ProcessEnv = {
      NODE_ENV: process.env.NODE_ENV ?? 'test',
      HOME: root,
      CAPTURED_PR_BODY_OUT: capturedOut,
      ...a.env,
      ...(process.env.PATH !== undefined ? { PATH: process.env.PATH } : {}),
    };
    const ghRes = runGhCliWithResult(['pr', 'create', '--title', a.subject, '--body-file', bodyFile], {
      bin: fakeGh,
      cwd: a.cwd,
      env: ghEnv,
    });
    if (!ghRes.ok) return fail('gh-pr-create-failed', { label: a.label, stderr: ghRes.stderr.toString('utf8') });
    if (readFileSync(bodyFile, 'utf8') !== originalBody) return fail('caller-body-mutated', { label: a.label });
    const captured = readFileSync(capturedOut, 'utf8');
    if (
      !captured.includes(`작성: ${a.expectSeat ?? '미식별'}`)
      || !captured.includes(`runtime=${a.expectRuntime}`)
      || !captured.includes(`model=${a.expectModel}`)
      || !captured.includes(`host=${a.expectHost}`)
      || (a.expectRun !== null && !captured.includes(`run=${a.expectRun}`))
    ) {
      return fail('pr-body-author-line-mismatch', { label: a.label, captured });
    }

    const fact = buildAttributedLandFact({
      ts: new Date(baseTime + (i + 1) * 60_000).toISOString(),
      pr: a.pr,
      cell: a.cell,
      source: 'land-graph',
      subject: a.subject,
      commitBody,
      prBody: captured,
    });
    if (!recordFact(fact, factsPath)) return fail('record-fact-failed', { label: a.label });
  }

  // Verify 1/1/1 breakdown in fed-state KPI and git log parser.
  const { facts } = readFacts({ path: factsPath });
  const kpi = computeFedKpi(facts, new Date(baseTime), new Date(baseTime + 3_600_000));
  const wantBuckets = { hand: 1, tc: 0, 'harness-ta': 1, 'claude-op': 1, bot: 0, unidentified: 0 };
  if (
    facts.length !== 3
    || kpi.landed !== 3
    || JSON.stringify(kpi.landedByAuthor?.byBucket) !== JSON.stringify(wantBuckets)
    || kpi.landedByAuthor?.warnings.length !== 0
  ) {
    return fail('kpi-breakdown-mismatch', { count: facts.length, kpi });
  }

  const rawGitLog = runRawGit(repo, ['log', '-n', '3', '--format=%x1e%cI%x1f%s%x1f%b']);
  if (!rawGitLog.ok) return fail('git-log-3-failed', rawGitLog.stderr);
  const gitFacts = parseGitLandLog(rawGitLog.stdout, new Date(Date.now() - 3_600_000), new Date(Date.now() + 3_600_000));
  const gitSummary = aggregateLandAttribution(gitFacts);
  if (JSON.stringify(gitSummary.byBucket) !== JSON.stringify(wantBuckets) || gitSummary.warnings.length !== 0) {
    return fail('git-log-attribution-mismatch', gitSummary);
  }

  // Legacy unattributed push: warn without refusing before 2026-12-07, refuse on/after 2026-12-07, never guess.
  const legacyBody = 'fix: legacy commit without trailers\n';
  const beforeCut = evaluatePushAttribution(legacyBody, Date.parse('2026-12-01T00:00:00.000Z'));
  const atCut = evaluatePushAttribution(legacyBody, Date.parse('2026-12-07T00:00:00.000Z'));
  const emptyFp = resolveAuthorFingerprint({ cwd: neutralDir, env: {}, hostname: () => '' });
  const nestedFp = resolveAuthorFingerprint({ cwd: neutralDir, env: { ELANOUS_TRACK: 'HAND-01', ELANOUS_NEST_DEPTH: '1' }, hostname: () => 'sim-host-a' });
  if (
    !beforeCut.allowed || !beforeCut.warn || beforeCut.code !== 'missing-attribution'
    || atCut.allowed || !atCut.warn || atCut.code !== 'missing-attribution'
    || emptyFp.seat !== null || emptyFp.runtime !== null || emptyFp.model !== null || emptyFp.run !== null || emptyFp.host !== null
    || formatPrAuthorLine(emptyFp) !== null
    || JSON.stringify(injectCommitTrailersIntoArgs(['commit', '-m', 'plain'], emptyFp)) !== JSON.stringify(['commit', '-m', 'plain'])
    || nestedFp.seat !== null
  ) {
    return fail('legacy-and-no-guess-failed', { beforeCut, atCut, emptyFp, nestedFp });
  }

  // Failure paths: missing identifier + mixed-author never misattributed to a single author.
  const mixedSeats = parseAttributionSignals(`feat: mixed (#${prBase + 4})`, 'Seat: HAND-01\nRuntime: eln\n', '작성: HAND-02 (runtime=eln)\n');
  const failureFacts: Fact[] = [
    buildAttributedLandFact({
      ts: '2026-12-01T03:00:00.000Z',
      pr: prBase + 4,
      source: 'land-graph',
      subject: `feat: mixed (#${prBase + 4})`,
      commitBody: 'Seat: HAND-01\nRuntime: eln\n',
      prBody: '작성: HAND-02 (runtime=eln)\n',
    }) as Fact,
    buildAttributedLandFact({
      ts: '2026-12-01T03:01:00.000Z',
      pr: prBase + 5,
      source: 'land-graph',
      subject: `chore: legacy (#${prBase + 5})`,
      commitBody: '',
    }) as Fact,
  ];
  const failureSummary = aggregateLandAttribution(failureFacts);
  if (
    !mixedSeats.mixed
    || mixedSeats.bucket !== 'unidentified'
    || mixedSeats.seat !== null
    || failureSummary.total !== 2
    || failureSummary.attributed !== 0
    || failureSummary.unidentified !== 2
    || failureSummary.mixed !== 1
    || failureSummary.byBucket.hand !== 0
    || failureSummary.warnings.length !== 2
  ) {
    return fail('failure-path-misattributed', { mixedSeats, failureSummary });
  }

  ctx.recorder.event('sup-land-author-attribution', {
    seed: ctx.seed,
    engine: ctx.engine,
    buckets: kpi.landedByAuthor?.byBucket,
    failureUnidentified: failureSummary.unidentified,
    failureMixed: failureSummary.mixed,
  });
  return { ok: true };
}

const supLandAuthorAttribution: SimWorldScenario = {
  id: 'SUP-LAND-AUTHOR-ATTRIBUTION',
  title: '3 synthetic authors (Hand · Harness TA · Claude OP) flow through git/gh doors into land ledger 1/1/1 breakdown + legacy warn + mixed/missing failure paths',
  run: runLandAuthorAttribution,
};

export const simWorldScenarios: readonly SimWorldScenario[] = [supLandAuthorAttribution];
