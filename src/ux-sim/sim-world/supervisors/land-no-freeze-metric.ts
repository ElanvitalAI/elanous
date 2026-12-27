// Partial evidence: reliable first-parent observations, not the complete release-window contract.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { createRun, saveRun, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import { releaseSteps } from '../../../release-loop/release-graph-exec.js';
import type { ConditionProbes } from '../../../loops/trigger-conditions.js';
import { join } from 'node:path';
import { mainCommits, mainGit } from '../../../fed-state/main-landings.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-NO-FREEZE-METRIC',
  title: 'First-parent landing evidence refuses malformed commit identities',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'landing-repo');
    mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'Sim', GIT_AUTHOR_EMAIL: 'sim@example.invalid', GIT_COMMITTER_NAME: 'Sim', GIT_COMMITTER_EMAIL: 'sim@example.invalid', GIT_AUTHOR_DATE: '2026-12-24T05:00:00Z', GIT_COMMITTER_DATE: '2026-12-24T05:00:00Z' } });
    git('init', '-q');
    writeFileSync(join(repo, 'file'), 'landing\n');
    git('add', 'file'); git('commit', '-qm', 'landing'); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const start = new Date('2026-12-24T04:00:00Z'), end = new Date('2026-12-24T06:00:00Z');
    const measured = mainCommits(start, end, mainGit(repo));
    if (measured?.length !== 1) return simWorldFailure('real git landing count was not one');
    const broken = mainCommits(start, end, () => ({ status: 0, stdout: '2026-12-24T05:00:00Z\0unknown\0landing\0\0' }));
    if (broken !== null) return simWorldFailure('malformed commit identity was accepted');
    if (mainCommits(start, end, () => ({ status: 1, stdout: '' })) !== null) return simWorldFailure('failed read was accepted');
    const root = join(ctx.universeRoot, 'state'), version = '0.4.27';
    const clock = { rehearsalAt: '2026-12-24T03:00:00Z', cutAt: '2026-12-24T04:00:00Z', publishAt: '2026-12-24T06:00:00Z' };
    const now = new Date('2026-12-24T06:00:00Z');
    const probes: ConditionProbes = { now: () => now, watch: async () => null, mtimeMs: () => null, readJson: () => null, readLines: () => [], cells: async () => [], idleSeats: async () => [], landedCount: async () => 0, handsUpCount: async () => 0, publishedVersions: async () => [], installedVersion: async () => null };
    const deps: ExecDeps = { stateRoot: root, now: () => now, mode: () => 'live', probes, detect: async () => null, alive: () => false, start: () => 1, post: () => 'sim', planOptions: { repo, seatState: root, instanceRoot: root } };
    const state = createRun(root, { version, quick: true, clock, prepDir: join(root, 'prep') }, now);
    state.steps.cut = { status: 'done', endedAt: '2026-12-24T04:00:00Z' };
    state.steps.publish = { status: 'done', endedAt: '2026-12-24T06:00:00Z' };
    state.hardStop = { at: now.toISOString(), by: 'sim', reason: 'isolate observation' };
    saveRun(root, state);
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    const pending = (count: number) => writeFileSync(join(root, 'land-graph', 'last-tick.json'), JSON.stringify({ at: '2026-12-24T05:59:00Z', mode: 'live', readyNotLanded: count }));
    const dir = join(root, 'release-graph', version, 'landing-window');
    const metric = () => JSON.parse(readFileSync(join(dir, 'metric.json'), 'utf8')) as { landings: number | null; perHour: number | null; pending: number | null };
    const incidents = () => readdirSync(dir).filter(x => x.startsWith('suspected-freeze-'));
    pending(2); await tickRelease(version, deps);
    if (metric().landings !== 1 || metric().perHour !== 0.5 || incidents().length !== 0) return simWorldFailure('two-hour window rate or nonzero landing incident is wrong');
    // Move the fake main back before the window; the graph still takes the production observation path.
    const emptyRepo = join(ctx.universeRoot, 'empty-repo'); mkdirSync(emptyRepo, { recursive: true });
    execFileSync('git', ['init', '-q', emptyRepo]);
    execFileSync('git', ['-C', emptyRepo, 'fetch', '-q', repo, 'HEAD:refs/remotes/origin/main']);
    const previous = execFileSync('git', ['-C', emptyRepo, 'commit-tree', 'refs/remotes/origin/main^{tree}', '-m', 'before'], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'Sim', GIT_AUTHOR_EMAIL: 'sim@example.invalid', GIT_COMMITTER_NAME: 'Sim', GIT_COMMITTER_EMAIL: 'sim@example.invalid', GIT_AUTHOR_DATE: '2026-12-24T03:00:00Z', GIT_COMMITTER_DATE: '2026-12-24T03:00:00Z' } }).trim();
    execFileSync('git', ['-C', emptyRepo, 'update-ref', 'refs/remotes/origin/main', previous]);
    deps.planOptions!.repo = emptyRepo;
    pending(0); await tickRelease(version, deps);
    if (metric().landings !== 0 || metric().perHour !== 0 || incidents().length !== 0) return simWorldFailure('zero pending was treated as a freeze');
    pending(2); await tickRelease(version, deps); await tickRelease(version, deps);
    if (metric().landings !== 0 || metric().pending !== 2 || incidents().length !== 1) return simWorldFailure('zero landings with pending did not record one incident');
    const incident = JSON.parse(readFileSync(join(dir, incidents()[0]!), 'utf8')) as { kind: string; cutAt: string; endAt: string; landings: number; perHour: number; pending: number; published: boolean };
    const expectedIncident = { kind: 'suspected-freeze', cutAt: new Date(clock.cutAt).toISOString(), endAt: new Date(clock.publishAt).toISOString(), landings: 0, perHour: 0, pending: 2, published: true };
    for (const [key, expected] of Object.entries(expectedIncident)) {
      const observed = incident[key as keyof typeof incident];
      if (observed !== expected) return simWorldFailure(`expected incident ${key}=${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    }
    const v2 = '0.4.28';
    const state2 = createRun(root, { version: v2, quick: true, clock, prepDir: join(root, 'prep-2') }, now);
    state2.steps.cut = { status: 'done', endedAt: '2026-12-24T04:00:00Z' };
    state2.steps.publish = { status: 'done', endedAt: '2026-12-24T06:00:00Z' };
    state2.hardStop = { at: now.toISOString(), by: 'sim', reason: 'isolate observation' };
    saveRun(root, state2);
    const deps2: ExecDeps = { ...deps, planOptions: { ...deps.planOptions, repo } };
    await tickRelease(v2, deps2);
    const v2Entries = readdirSync(join(root, 'release-graph', v2));
    if (!v2Entries.includes('landing-window')) return simWorldFailure(`expected landing-window directory for ${v2} after tickRelease, observed ${JSON.stringify(v2Entries)}`);
    const m2 = JSON.parse(readFileSync(join(root, 'release-graph', v2, 'landing-window', 'metric.json'), 'utf8')) as { landings: number | null; published: boolean };
    if (m2.landings !== 1 || !m2.published) return simWorldFailure(`expected 1 landing in published window for ${v2}, observed ${JSON.stringify(m2)}`);
    const positiveRate = (m2 as { perHour?: unknown }).perHour;
    if (positiveRate !== 0.5) return simWorldFailure(`expected 0.5 landings per hour for the two-hour window, observed ${JSON.stringify(positiveRate)}`);
    const steps2 = releaseSteps(v2, clock, { notesFile: state2.notesFile, prepDir: state2.prepDir }, deps2.planOptions);
    const cutPushCmd = steps2.find(s => s.id === 'cut-push')?.cmd ?? '';
    const prepareCmd = steps2.find(s => s.id === 'prepare')?.cmd ?? '';
    const publishCmd = steps2.find(s => s.id === 'publish')?.cmd ?? '';
    if (!cutPushCmd.includes(`refs/heads/release/${v2}`) || cutPushCmd.includes('origin/main')) {
      return simWorldFailure(`expected cut-push to target refs/heads/release/${v2} without origin/main, observed ${cutPushCmd}`);
    }
    if (!prepareCmd.includes('--cut $(cat ') || !prepareCmd.includes('--cut-commit $(cat ') || prepareCmd.includes('origin/main')) {
      return simWorldFailure(`expected prepare to bind to cut SHA without origin/main, observed ${prepareCmd}`);
    }
    if (!publishCmd.includes('release publish --dir ') || publishCmd.includes('origin/main')) {
      return simWorldFailure(`expected publish to use prepared cut artifact without origin/main, observed ${publishCmd}`);
    }
    ctx.recorder.event('landing.window', { count: 0, incidentCount: 1 });
    return { ok: true };
  },
}];
