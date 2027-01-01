import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordLandingWindow } from './landing-window.js';
import type { RunState } from './release-graph-exec.js';

const start = '2026-12-24T04:00:00Z', end = '2026-12-24T06:00:00Z';
test('window records a single incident for zero landings and known pending work, never unknown', () => {
  const root = mkdtempSync(join(tmpdir(), 'landing-window-')), repo = join(root, 'repo');
  try {
    mkdirSync(repo); execFileSync('git', ['init', '-q', repo]);
    writeFileSync(join(repo, 'a'), 'a');
    const env = { ...process.env, GIT_AUTHOR_NAME: 'Sim', GIT_AUTHOR_EMAIL: 'sim@example.invalid', GIT_COMMITTER_NAME: 'Sim', GIT_COMMITTER_EMAIL: 'sim@example.invalid', GIT_AUTHOR_DATE: '2026-12-24T03:00:00Z', GIT_COMMITTER_DATE: '2026-12-24T03:00:00Z' };
    execFileSync('git', ['-C', repo, 'add', 'a']); execFileSync('git', ['-C', repo, 'commit', '-qm', 'before'], { env });
    execFileSync('git', ['-C', repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD']);
    const state = { version: '0.4.27', steps: { cut: { status: 'done', endedAt: start }, publish: { status: 'done', endedAt: end } } } as unknown as RunState;
    const now = new Date(end), dir = join(root, 'release-graph', state.version, 'landing-window');
    const measure = () => JSON.parse(readFileSync(join(dir, 'metric.json'), 'utf8'));
    const incidents = () => readdirSync(dir).filter(x => x.startsWith('suspected-freeze-'));
    mkdirSync(join(root, 'land-graph'));
    const pending = (v: unknown, mode = 'live', at = '2026-12-24T05:59:00Z') => writeFileSync(join(root, 'land-graph', 'last-tick.json'), JSON.stringify({ at, mode, readyNotLanded: v }));
    pending(0); recordLandingWindow(root, repo, state, now); expect(measure()).toMatchObject({ landings: 0, perHour: 0, pending: 0, landedPrs: [], unattributedLandings: 0, landingDetails: [] }); expect(incidents()).toHaveLength(0);
    pending('unknown'); recordLandingWindow(root, repo, state, now); expect(measure().pending).toBeNull(); expect(incidents()).toHaveLength(0);
    pending(2, 'live', '2026-12-24T04:01:00Z'); recordLandingWindow(root, repo, state, now); expect(measure().pending).toBeNull();
    pending(2, 'shadow'); recordLandingWindow(root, repo, state, now); expect(measure().pending).toBeNull();
    pending(2); recordLandingWindow(root, join(root, 'missing-repo'), state, now); expect(measure()).toMatchObject({ landings: null, landedPrs: null, unattributedLandings: null, landingDetails: null }); expect(incidents()).toHaveLength(0);
    recordLandingWindow(root, repo, state, now); recordLandingWindow(root, repo, state, now); expect(incidents()).toHaveLength(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
