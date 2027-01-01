// Partial evidence: preserve identifiable first-parent landings for a later policy audit.
// This scene does not establish policy enforcement or operational measurements.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { recordLandingWindow } from '../../../release-loop/landing-window.js';
import type { RunState } from '../../../release-loop/release-graph-exec.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-WINDOW-CLOSED-REST-REMAINING',
  title: 'Landing observations retain PR identities and unknowns',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'landing-observation');
    const repo = join(root, 'repo');
    mkdirSync(repo, { recursive: true });
    const git = (args: string[], date?: string) => execFileSync('git', ['-C', repo, ...args], {
      stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_NAME: 'Sim', GIT_AUTHOR_EMAIL: 'sim@example.invalid',
        GIT_COMMITTER_NAME: 'Sim', GIT_COMMITTER_EMAIL: 'sim@example.invalid',
        ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}) },
    });
    git(['init', '-q']);
    for (const [text, date, message] of [
      ['base', '2026-12-24T03:00:00Z', 'base'],
      ['pr', '2026-12-24T04:30:00Z', 'landed change (#123)'],
      ['unknown', '2026-12-24T05:00:00Z', 'unattributed change'],
    ]) {
      writeFileSync(join(repo, 'file'), text!);
      git(['add', 'file']); git(['commit', '-qm', message!], date);
    }
    git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);
    const state = { version: '0.4.32', steps: { cut: { status: 'done', endedAt: '2026-12-24T04:00:00Z' },
      publish: { status: 'done', endedAt: '2026-12-24T06:00:00Z' } } } as unknown as RunState;
    const metric = join(root, 'release-graph', '0.4.32', 'landing-window', 'metric.json');
    const now = new Date('2026-12-24T06:00:00Z');
    recordLandingWindow(root, repo, state, now);
    recordLandingWindow(root, repo, state, now);
    const measured = JSON.parse(readFileSync(metric, 'utf8'));
    if (measured.landings !== 2 || JSON.stringify(measured.landedPrs) !== '[123]' || measured.unattributedLandings !== 1 || measured.pending !== null
      || JSON.stringify(measured.landingDetails?.map((d: { at: string; pr: number | null }) => [d.at, d.pr]))
        !== JSON.stringify([['2026-12-24T05:00:00.000Z', null], ['2026-12-24T04:30:00.000Z', 123]]))
      return simWorldFailure(`expected 2 landings, PR [123], 1 unattributed and unknown pending; got ${JSON.stringify(measured)}`);
    recordLandingWindow(root, join(root, 'missing-repo'), state, now);
    const unreadable = JSON.parse(readFileSync(metric, 'utf8'));
    if (unreadable.landings !== null || unreadable.landedPrs !== null || unreadable.unattributedLandings !== null)
      return simWorldFailure(`unreadable repository must stay unknown: ${JSON.stringify(unreadable)}`);
    ctx.recorder.event('landing-observation', { landed: 2, attributed: 1, unattributed: 1, unreadable: null });
    return { ok: true };
  },
}];
