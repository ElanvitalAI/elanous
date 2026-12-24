import { execFileSync } from 'node:child_process';
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readGitLandFacts } from '../../fed-state/kpi.js';
import { replayLandingAttribution } from '../../ux-sim/sim-world/supervisors/LAND-ATTRIBUTION-TRAILER.js';
import { parseAttributionSignals, withLandingTrailers } from './index.js';

test('fed KPI attributes landed PRs by hand kind, landing route, and age', () => {
  const root = mkdtempSync(join(tmpdir(), 'land-attribution-trailer-'));
  try {
    const { commands, summary, table, emptyTable, unavailableTable } = replayLandingAttribution(root, 1);
    expect(commands.map(args => args[args.indexOf('--body') + 1])).toEqual([
      'Summary\n\nSeat: HAND-1\nRuntime: eln\nModel: fixture-1\nLand-Path: direct\nPR-Created-At: 2026-12-02T07:00:00.000Z',
      'Summary\n\nSeat: HAND-1\nRuntime: eln\nModel: fixture-1\nRun: fixture-run\nLand-Path: train\nPR-Created-At: 2026-12-02T07:00:00.000Z',
    ]);
    expect(summary.total).toBe(3);
    expect(emptyTable).toContain('| Author kind | Path | Landings | Mean PR age |');
    expect(emptyTable).not.toContain('Landing contributions: Unmeasured');
    expect(unavailableTable).toContain('Landing contributions: Unmeasured');
    expect(table).toContain('| hand | direct | 1 | 30.0 min |');
    expect(table).toContain('| harness-ta | train | 1 | 30.0 min |');
    expect(table).toContain('| hand | Unmeasured | 2 | Unmeasured |');
    expect(table).toContain('| unidentified | Unmeasured | 1 | Unmeasured |');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('retains existing trailers and marks metadata gaps without inventing an identity', () => {
  const body = 'Summary\n\nSeat: HAND-01\nRuntime: eln';
  const landed = withLandingTrailers(body, { body: 'Seat: HAND-02\nRuntime: harness' }, 'direct');
  expect(landed).toBe('Summary\n\nSeat: HAND-01\nRuntime: eln\nModel: -\nLand-Path: direct');
  const unknown = withLandingTrailers('', { body: 'Seat: HAND-01\nSeat: HAND-02' }, 'train');
  expect(parseAttributionSignals('', unknown)).toMatchObject({ seat: null, runtime: null, model: null });
});


test('retains the mixed-author classification for conflicting existing trailers', () => {
  const body = 'Summary\n\nSeat: HAND-01\nSeat: HAND-02\nRuntime: eln\nRuntime: harness';
  const landed = withLandingTrailers(body, {}, undefined);
  expect(landed).toBe('Summary\n\nSeat: HAND-01\nSeat: HAND-02\nRuntime: eln\nRuntime: harness\nModel: -\nLand-Author-Mixed: true\nLand-Path: -');
  expect(parseAttributionSignals('', landed)).toMatchObject({ mixed: true, seat: null, runtime: null, bucket: 'unidentified', conflictSeats: ['HAND-01', 'HAND-02'], conflictRuntimes: ['eln', 'harness'] });
});

test('readGitLandFacts does not reuse minute-truncated cache across different same-minute boundaries', () => {
  const root = mkdtempSync(join(tmpdir(), 'kpi-cache-boundary-'));
  try {
    const git = (args: readonly string[], env: Record<string, string> = {}) => execFileSync('git', ['-C', root, ...args], {
      encoding: 'utf8',
      env: { ...process.env, ...env },
    }).trim();
    git(['init', '-q', '-b', 'main']);
    git(['config', 'user.name', 'Test']);
    git(['config', 'user.email', 'test@example.test']);
    for (const [pr, ts] of [
      [101, '2026-12-02T07:00:15Z'],
      [102, '2026-12-02T07:00:30Z'],
      [103, '2026-12-02T07:00:45Z'],
    ] as const) {
      git(['-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '--no-verify', '-m', `land (#${pr})`], {
        GIT_AUTHOR_DATE: ts,
        GIT_COMMITTER_DATE: ts,
      });
    }
    git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);
    const gitDir = join(root, '.git');

    const narrow = readGitLandFacts(new Date('2026-12-02T07:00:20Z'), new Date('2026-12-02T07:00:40Z'), gitDir);
    expect(narrow?.map(f => f.ref)).toEqual(['102']);

    const wide = readGitLandFacts(new Date('2026-12-02T07:00:10Z'), new Date('2026-12-02T07:00:50Z'), gitDir);
    expect(wide?.map(f => f.ref)).toEqual(['103', '102', '101']);

    const tighter = readGitLandFacts(new Date('2026-12-02T07:00:25Z'), new Date('2026-12-02T07:00:35Z'), gitDir);
    expect(tighter?.map(f => f.ref)).toEqual(['102']);

    const halfOpen = readGitLandFacts(new Date('2026-12-02T07:00:15Z'), new Date('2026-12-02T07:00:45Z'), gitDir);
    expect(halfOpen?.map(f => f.ref)).toEqual(['102', '101']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
