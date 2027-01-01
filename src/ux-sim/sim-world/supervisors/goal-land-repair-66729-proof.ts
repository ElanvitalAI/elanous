import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRun, loadRun, saveRun, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import { holdPublicCopy } from '../../../release-loop/public-hold.js';
import { simWorldScenarios as desktopScenes } from '../release/desktop-daily-win-sign-silent-fail.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-66729-PROOF',
  title: 'An invalid Windows feed receipt stays failed without holding the public-copy tail',
  async run(ctx) {
    const desktop = desktopScenes.find(scene => scene.id === 'DESKTOP-DAILY-WIN-SIGN-SILENT-FAIL');
    if (!desktop) return { ok: false, diff: 'Desktop blocker scene missing' };
    const baseline = await desktop.run(ctx);
    if (!baseline.ok) return baseline;
    const root = join(ctx.universeRoot, 'public-copy');
    const version = '9.9.9';
    let now = new Date('2026-12-25T21:00:00.000Z');
    const clock = { rehearsalAt: '2026-12-25T13:00:00.000Z', cutAt: '2026-12-25T19:00:00.000Z', publishAt: now.toISOString() };
    const opts = { railHqHost: null, seatState: '/hq/seat-state', uid: 501, cli: 'elanous', repo: '/r', instanceRoot: '/i', pregateHosts: ['a'] };
    const run = createRun(root, { version, quick: true, clock, prepDir: join(root, 'home', 'prep') }, now, opts);
    for (const id of ['cut', 'cut-push', 'cli-fresh', 'notes', 'roster', 'schedule', 'pregate', 'prebuild', 'prepare', 'rehearsal', 'go', 'notes-public', 'dev-bump', 'desktop-build', 'desktop-win-sign', 'desktop-win-feed-stage']) {
      if (run.steps[id]) run.steps[id] = { status: 'done', by: 'graph', exit: 0, endedAt: now.toISOString() };
    }
    saveRun(root, run);
    mkdirSync(join(root, 'home'), { recursive: true });
    holdPublicCopy(join(root, 'home'), 'OP', 'not yet', now);
    const started: string[] = [];
    const deps: ExecDeps = {
      now: () => now, stateRoot: root, mode: () => 'live', planOptions: opts, detect: async () => null, alive: () => false, post: () => 'msg#1',
      probes: { now: () => now, watch: async () => null, mtimeMs: () => null, readJson: () => ({ ok: true }), readLines: () => [], cells: async () => [], idleSeats: async () => [], landedCount: async () => 0, handsUpCount: async () => 0, publishedVersions: async () => [version], installedVersion: async () => null },
      start: (step, _cmd, log, rc) => { started.push(step.id); writeFileSync(log, 'ok\n'); writeFileSync(rc, '0\n'); return 1; },
    };
    // source: src/release-loop/public-hold.test.ts — enough virtual ticks for the held release tail.
    for (let i = 0; i < 20; i++) { await tickRelease(version, deps); now = new Date(+now + 60_000); }
    const result = loadRun(root, version)!;
    const feed = result.steps['desktop-feed-publish'];
    if (feed?.status !== 'failed' || !feed.invalidDesktopReceipt || result.hardStop || !started.includes('desktop-mac-feed') || result.steps['verify-notes']?.held?.by !== 'OP' || !started.includes('rail')) {
      return { ok: false, diff: JSON.stringify({ feed, hardStop: result.hardStop, started, verifyNotes: result.steps['verify-notes'] }) };
    }
    ctx.recorder.event('land-repair-66729', { invalidFeed: 'failed', macAndReleaseTail: 'continued' });
    return { ok: true };
  },
}];