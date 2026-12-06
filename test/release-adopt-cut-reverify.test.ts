import { afterEach, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConditionProbes } from '../src/loops/trigger-conditions.js';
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
} from '../src/release-loop/release-graph-exec.js';

const GIT_ENV: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test Release',
  GIT_AUTHOR_EMAIL: 'test-release@elanous.local',
  GIT_COMMITTER_NAME: 'Test Release',
  GIT_COMMITTER_EMAIL: 'test-release@elanous.local',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
};

const CLOCK: ReleaseClock = {
  rehearsalAt: '2026-12-06T00:00:00Z',
  cutAt: '2026-12-06T01:00:00Z',
  publishAt: '2026-12-06T05:00:00Z',
};

function git(cwd: string, args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: GIT_ENV }).trim();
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

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setupCutFixture(
  beforePkg: Record<string, unknown>,
  afterPkg: Record<string, unknown>,
  version = '0.4.6',
) {
  const root = mkdtempSync(join(tmpdir(), 'release-adopt-cut-reverify-'));
  dirs.push(root);
  const wt = join(root, 'repo');
  mkdirSync(wt, { recursive: true });
  git(wt, ['init', '-b', 'main']);
  writeFileSync(join(wt, 'package.json'), JSON.stringify(beforePkg, null, 2) + '\n');
  git(wt, ['add', 'package.json']);
  git(wt, ['commit', '-m', 'chore: before release cut']);
  writeFileSync(join(wt, 'package.json'), JSON.stringify(afterPkg, null, 2) + '\n');
  git(wt, ['add', 'package.json']);
  git(wt, ['commit', '-m', `chore(release): cut ${version}`]);
  const sha = git(wt, ['rev-parse', 'HEAD']);

  const stateRoot = join(root, 'state');
  const now = new Date('2026-12-06T06:00:00Z');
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

  return { root, wt, sha, stateRoot, now, version };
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
      writeFileSync(logPath, 'test-step\n');
      writeFileSync(rcPath, '0\n');
      return ++pid;
    },
    post: (to: string, _kind: string, body: string) => {
      mail.push({ to, body });
      return `msg-${mail.length}`;
    },
  };
}

describe('RELEASE-ADOPT-CUT-REVERIFY', () => {
  test('rejects synthetic release-cut commit with dependency version change, reports NO-GO at cut, and displays changed lines', async () => {
    const { wt, stateRoot, now, version } = setupCutFixture(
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

    const mail: Array<{ to: string; body: string }> = [];
    const started: string[] = [];
    const res = await tickRelease(version, makeDeps(stateRoot, wt, now, mail, started));

    const loaded = loadRun(stateRoot, version);
    const ledger = readLedger(stateRoot, version);

    expect(res.hardStop).not.toBeNull();
    expect(res.hardStop?.step).toBe('cut');
    expect(started.includes('cut')).toBe(false);
    expect(loaded?.hardStop?.step).toBe('cut');
    expect(loaded?.hardStop?.by).toBe('hand-cut');
    expect(loaded?.hardStop?.reason).toContain('package.json devDependencies changed in release commit:');
    expect(loaded?.hardStop?.reason).toContain('-    "@typescript/native-preview": "7.0.0-dev.20260707.2"');
    expect(loaded?.hardStop?.reason).toContain('+    "@typescript/native-preview": "0.4.5.2"');
    expect(loaded?.steps.cut?.status).toBe('pending');
    expect(mail.some((m) => (
      m.body.includes('[release graph NO-GO · 0.4.6] cut:')
      && m.body.includes('-    "@typescript/native-preview": "7.0.0-dev.20260707.2"')
      && m.body.includes('+    "@typescript/native-preview": "0.4.5.2"')
    ))).toBe(true);
    expect(ledger.some((e) => e.kind === 'hard-stop' && e.step === 'cut')).toBe(true);
  });

  test('adopts synthetic release-cut commit when only package name and version change', async () => {
    const { wt, stateRoot, now, version } = setupCutFixture(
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

    const mail: Array<{ to: string; body: string }> = [];
    const started: string[] = [];
    const res = await tickRelease(version, makeDeps(stateRoot, wt, now, mail, started));

    const loaded = loadRun(stateRoot, version);
    expect(res.hardStop).toBeNull();
    expect(loaded?.hardStop).toBeNull();
    expect(loaded?.steps.cut?.status).toBe('done');
    expect(loaded?.steps.cut?.by).toBe('release-graph(adopt-hand-cut)');
    expect(mail.some((m) => m.body.includes('NO-GO'))).toBe(false);
  });
});
