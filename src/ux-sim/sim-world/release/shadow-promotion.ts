import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import type { SimWorldScenario } from '../types.js';
import { createRun, loadRun, tickRelease, type ExecDeps, type Mode } from '../../../release-loop/release-graph-exec.js';

export async function runShadowPromotion() {
  const root = mkdtempSync(join(tmpdir(), 'release-shadow-promotion-'));
  try {
    const version = '0.4.6';
    const clock = { rehearsalAt: '2026-12-06T00:00:00Z', cutAt: '2026-12-06T01:00:00Z', publishAt: '2026-12-06T05:00:00Z' };
    let now = new Date(clock.rehearsalAt);
    let mode: Mode = 'shadow';
    const started: string[] = [];
    // Commands are simulated, so planning can use a synthetic host without probing live workers.
    const planOptions = { seatState: root, repo: root, instanceRoot: root, pregateHosts: [basename(root)] };
    createRun(root, { version, quick: true, clock, notesFile: join(root, 'notes.md'), prepDir: join(root, 'prep') }, now, planOptions);
    const deps: ExecDeps = {
      stateRoot: root, mode: () => mode, now: () => now,
      planOptions,
      detect: async () => null, alive: () => false, post: () => 'synthetic-receipt',
      readNextNotes: () => '## What you get\nSynthetic release notes\n',
      start: (step, _cmd, _logPath, rcPath) => {
        started.push(step.id);
        writeFileSync(rcPath, '0\n');
        return started.length;
      },
      probes: {
        now: () => now, watch: async () => null, mtimeMs: () => null,
        readJson: () => ({ ok: true }), readLines: () => [],
        cells: async () => [], idleSeats: async () => [], landedCount: async () => 0, handsUpCount: async () => 0,
        publishedVersions: async () => [], installedVersion: async () => null,
      },
    };
    const tick = () => tickRelease(version, deps);
    const advance = () => { now = new Date(now.getTime() + 60_000); };
    await tick();
    now = new Date(clock.publishAt);
    for (let minute = 0; minute < 60; minute += 5) {
      if ((await tick()).done) break;
      now = new Date(now.getTime() + 5 * 60_000);
    }
    const before = loadRun(root, version)!;
    const shadowStarts = started.slice();
    mode = 'live';
    const live = await tick();
    const after = loadRun(root, version)!;
    const liveStarts = started.slice(shadowStarts.length);
    advance();
    await tick();
    const nextStarts = started.slice(shadowStarts.length + liveStarts.length);
    return { before, shadowStarts, live, after, liveStarts, nextStarts };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELEASE-GRAPH-SHADOW-WOULDRUN-STUCK',
  title: 'The next live tick starts eligible steps from a shadow run',
  async run(ctx) {
    const { before, shadowStarts, liveStarts, live, after, nextStarts } = await runShadowPromotion();
    ctx.recorder.event('release.shadow-completed', { done: before.done, cut: before.steps.cut.status, started: shadowStarts });
    ctx.recorder.event('release.first-live-tick', { done: live.done, started: liveStarts, go: after.steps.go.status });
    ctx.recorder.event('release.second-live-tick', { started: nextStarts });
    const ok = before.done === true && before.steps.cut.status === 'would-run' && shadowStarts.length === 0
      && !live.done && liveStarts.includes('cut') && liveStarts.includes('notes') && !liveStarts.includes('publish')
      && after.steps.go.status === 'pending' && !nextStarts.includes('cut') && nextStarts.includes('cli-fresh');
    return ok ? { ok: true } : { ok: false, diff: 'The live ticks did not replay the shadow steps in dependency order' };
  },
}];
