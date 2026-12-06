// RELEASE-ADOPT-CUT-REVERIFY — adopt-hand-cut revalidates release-cut package.json diff (zero dependency changes) or hard-stops cut with NO-GO and changed lines.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import type { ConditionProbes } from '../../../loops/trigger-conditions.js';
import {
  defaultHandCut,
  loadRun,
  readLedger,
  saveRun,
  stepsFor,
  tickRelease,
  type ExecDeps,
  type ReleaseClock,
  type RunState,
  type StepDef,
} from '../../../release-loop/release-graph-exec.js';

const GIT_ENV: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Sim Release',
  GIT_AUTHOR_EMAIL: 'sim-release@elanous.local',
  GIT_COMMITTER_NAME: 'Sim Release',
  GIT_COMMITTER_EMAIL: 'sim-release@elanous.local',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
};

const CLOCK: ReleaseClock = {
  rehearsalAt: '2026-12-06T00:00:00Z',
  cutAt: '2026-12-06T01:00:00Z',
  publishAt: '2026-12-06T05:00:00Z',
};

function runGit(cwd: string, args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: GIT_ENV }).trim();
}

function makeSyntheticRepo(root: string, beforePkg: Record<string, unknown>, afterPkg: Record<string, unknown>): string {
  const wt = join(root, 'repo');
  mkdirSync(wt, { recursive: true });
  runGit(wt, ['init', '-b', 'main']);
  writeFileSync(join(wt, 'package.json'), JSON.stringify(beforePkg, null, 2) + '\n');
  runGit(wt, ['add', 'package.json']);
  runGit(wt, ['commit', '-m', 'chore: pre-cut snapshot']);
  writeFileSync(join(wt, 'package.json'), JSON.stringify(afterPkg, null, 2) + '\n');
  runGit(wt, ['add', 'package.json']);
  runGit(wt, ['commit', '-m', 'chore(release): cut 0.4.6']);
  return wt;
}

function makeProbes(now: Date): ConditionProbes {
  return {
    now: () => now,
    watch: async () => null,
    mtimeMs: () => null,
    readJson: () => ({ ok: true }),
    readLines: () => [],
    cells: async () => [],
    idleSeats: async () => [],
    landedCount: async () => 0,
    handsUpCount: async () => 0,
    publishedVersions: async () => [],
    installedVersion: async () => null,
  };
}

function seedCutPendingRun(stateRoot: string, version: string, sha: string, now: Date): void {
  const state: RunState = {
    version,
    quick: true,
    clock: CLOCK,
    notesFile: join(stateRoot, `notes-${version}-final.md`),
    prepDir: join(stateRoot, 'critpath-prepared'),
    createdAt: now.toISOString(),
    lastProgressAt: now.toISOString(),
    hardStop: null,
    steps: {},
    profile: 'quick-surgery',
  };
  for (const s of stepsFor(state, { pregateHosts: ['sim-pregate-host'] })) {
    state.steps[s.id] = { status: 'pending' };
  }
  saveRun(stateRoot, state);
  writeFileSync(join(stateRoot, 'cut.sha'), `${sha}\n`);
}

function makeDeps(
  stateRoot: string,
  wt: string,
  now: Date,
  mail: Array<{ to: string; body: string }>,
  started: string[],
): ExecDeps {
  let pid = 100;
  return {
    stateRoot,
    mode: () => 'live',
    now: () => now,
    probes: makeProbes(now),
    detect: async () => null,
    alive: () => false,
    planOptions: {
      seatState: stateRoot,
      repo: wt,
      instanceRoot: stateRoot,
      cli: 'elanous',
      pregateHosts: ['sim-pregate-host'],
    },
    handCut: defaultHandCut({ worktree: () => wt }),
    start: (step: StepDef, _cmd: string, logPath: string, rcPath: string) => {
      started.push(step.id);
      writeFileSync(logPath, 'sim-step\n');
      writeFileSync(rcPath, '0\n');
      return ++pid;
    },
    post: (to: string, _kind: string, body: string) => {
      mail.push({ to, body });
      return `msg-${mail.length}`;
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'RELEASE-ADOPT-CUT-REVERIFY',
    title: 'adopt-hand-cut revalidates release-cut package.json diff (zero dependency changes) or hard-stops cut with NO-GO and changed lines',
    async run(ctx) {
      const now = new Date('2026-12-06T06:00:00Z');
      const rejectCaseDir = mkdtempSync(join(ctx.universeRoot, 'reject-dep-'));
      const wtReject = makeSyntheticRepo(
        rejectCaseDir,
        {
          name: 'elanous',
          version: '0.4.6-dev.1',
          dependencies: { zod: '^3.23.8' },
          devDependencies: { '@typescript/native-preview': '7.0.0-dev.20260707.2' },
        },
        {
          name: '@elanous/cli',
          version: '0.4.6',
          dependencies: { zod: '^3.23.8' },
          devDependencies: { '@typescript/native-preview': '0.4.5.2' },
        },
      );
      const rejectSha = runGit(wtReject, ['rev-parse', 'HEAD']);
      const rejectStateRoot = join(rejectCaseDir, 'state');
      seedCutPendingRun(rejectStateRoot, '0.4.6', rejectSha, now);

      const rejectMail: Array<{ to: string; body: string }> = [];
      const rejectStarted: string[] = [];
      const rejectRes = await tickRelease(
        '0.4.6',
        makeDeps(rejectStateRoot, wtReject, now, rejectMail, rejectStarted),
      );
      const cutExecuted = rejectStarted.includes('cut');

      const rejectLoaded = loadRun(rejectStateRoot, '0.4.6');
      const rejectLedger = readLedger(rejectStateRoot, '0.4.6');
      const hardStopEvents = rejectLedger.filter((e) => e.kind === 'hard-stop');
      ctx.recorder.event('reject-dep-change', {
        hardStop: rejectRes.hardStop !== null,
        cutExecuted,
        hardStopStep: rejectLoaded?.hardStop?.step ?? null,
        hardStopBy: rejectLoaded?.hardStop?.by ?? null,
        mailCount: rejectMail.length,
        ledgerHardStops: hardStopEvents.length,
      });

      if (!rejectRes.hardStop || cutExecuted) {
        return { ok: false, diff: `expected hardStop!=null cutExecuted=false, got hardStop=${JSON.stringify(rejectRes.hardStop)} cutExecuted=${cutExecuted}`, reason: 'dependency-changing cut commit was not hard-stopped' };
      }
      if (rejectLoaded?.hardStop?.step !== 'cut' || rejectLoaded.hardStop.by !== 'hand-cut') {
        return { ok: false, diff: `expected hardStop at step=cut by=hand-cut, got ${JSON.stringify(rejectLoaded?.hardStop)}`, reason: 'hardStop metadata mismatch' };
      }
      const stopReason = rejectLoaded.hardStop.reason;
      const expectedOldLine = '-    "@typescript/native-preview": "7.0.0-dev.20260707.2"';
      const expectedNewLine = '+    "@typescript/native-preview": "0.4.5.2"';
      if (!stopReason.includes('package.json devDependencies changed in release commit:') || !stopReason.includes(expectedOldLine) || !stopReason.includes(expectedNewLine)) {
        return { ok: false, diff: `hardStop reason missing changed diff lines: ${stopReason}`, reason: 'changed lines missing from hardStop reason' };
      }
      const nogoMail = rejectMail.find((m) => m.body.includes('[release graph NO-GO · 0.4.6] cut:'));
      if (!nogoMail || !nogoMail.body.includes(expectedOldLine) || !nogoMail.body.includes(expectedNewLine)) {
        return { ok: false, diff: `NO-GO mail missing expected stage or diff lines: ${JSON.stringify(rejectMail)}`, reason: 'NO-GO mail missing cut stage or diff lines' };
      }
      if (rejectLoaded.steps.cut?.status !== 'pending') {
        return { ok: false, diff: `expected cut step status=pending, got ${rejectLoaded.steps.cut?.status}`, reason: 'cut step status changed on rejection' };
      }

      // Control case: only package name and version change -> adopted cleanly.
      const acceptCaseDir = mkdtempSync(join(ctx.universeRoot, 'accept-name-version-'));
      const wtAccept = makeSyntheticRepo(
        acceptCaseDir,
        {
          name: 'elanous',
          version: '0.4.6-dev.1',
          dependencies: { zod: '^3.23.8' },
          devDependencies: { '@typescript/native-preview': '7.0.0-dev.20260707.2' },
        },
        {
          name: '@elanous/cli',
          version: '0.4.6',
          dependencies: { zod: '^3.23.8' },
          devDependencies: { '@typescript/native-preview': '7.0.0-dev.20260707.2' },
        },
      );
      const acceptSha = runGit(wtAccept, ['rev-parse', 'HEAD']);
      const acceptStateRoot = join(acceptCaseDir, 'state');
      seedCutPendingRun(acceptStateRoot, '0.4.6', acceptSha, now);

      const acceptMail: Array<{ to: string; body: string }> = [];
      const acceptStarted: string[] = [];
      const acceptRes = await tickRelease(
        '0.4.6',
        makeDeps(acceptStateRoot, wtAccept, now, acceptMail, acceptStarted),
      );

      const acceptLoaded = loadRun(acceptStateRoot, '0.4.6');
      ctx.recorder.event('accept-name-version-only', {
        hardStop: acceptRes.hardStop !== null,
        cutStatus: acceptLoaded?.steps.cut?.status ?? null,
        cutBy: acceptLoaded?.steps.cut?.by ?? null,
      });

      if (acceptRes.hardStop || acceptLoaded?.hardStop !== null) {
        return { ok: false, diff: `expected name/version-only cut to be adopted, got hardStop=${JSON.stringify(acceptLoaded?.hardStop)}`, reason: 'name/version-only cut falsely rejected' };
      }
      if (acceptLoaded.steps.cut?.status !== 'done' || acceptLoaded.steps.cut?.by !== 'release-graph(adopt-hand-cut)') {
        return { ok: false, diff: `expected cut done by release-graph(adopt-hand-cut), got ${JSON.stringify(acceptLoaded.steps.cut)}`, reason: 'name/version-only cut was not adopted' };
      }

      return { ok: true };
    },
  },
];
