import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRun, loadRun, readLedger, runDir, saveRun, stepsFor, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import type { SimWorldScenario } from '../types.js';

const VERSION = '0.4.33';
const CLOCK = { rehearsalAt: '2026-12-30T13:00:00Z', cutAt: '2026-12-30T19:00:00Z', publishAt: '2026-12-30T21:00:00Z' };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-FEED-WAITS-FOR-INSTALL-PART',
  title: 'The Windows download address waits for the signed install part',
  async run({ universeRoot, recorder }) {
    const bad = (reason: string, details: unknown) => ({ ok: false as const, reason, diff: `${reason}: ${JSON.stringify(details)}` });
    for (const outcome of ['success', 'failed', 'skipped'] as const) {
      const root = join(universeRoot, outcome);
      mkdirSync(root, { recursive: true });
      let now = new Date(CLOCK.publishAt);
      const opts = { railHqHost: null, seatState: root, repo: root, instanceRoot: root, pregateHosts: ['sim'] };
      const run = createRun(root, { version: VERSION, quick: true, clock: CLOCK, prepDir: join(root, 'prep') }, now, opts);
      for (const step of Object.values(run.steps)) Object.assign(step, { status: 'done', by: 'graph', exit: 0 });
      for (const id of ['desktop-feed-publish', 'desktop-mac-feed', 'notes-land']) run.steps[id] = { status: 'pending' };
      run.steps['install-parts'] = outcome === 'skipped' ? { status: 'skipped', by: 'OP', ref: 'not sent' }
        : outcome === 'failed' ? { status: 'done', by: 'graph(soft-fail)', exit: 1 }
        : { status: 'running', pid: 100, startedAt: now.toISOString() };
      saveRun(root, run);
      const logs = join(runDir(root, VERSION), 'logs');
      mkdirSync(logs, { recursive: true });
      const starts: { step: string; at: number }[] = [], mail: string[] = [];
      const deps: ExecDeps = {
        stateRoot: root, planOptions: opts, now: () => now, mode: () => 'live', detect: async () => null,
        probes: { now: () => now, watch: async () => null, mtimeMs: () => null, readJson: () => null, readLines: () => [], cells: async () => [], idleSeats: async () => [], landedCount: async () => 0, handsUpCount: async () => 0, publishedVersions: async () => [], installedVersion: async () => null },
        alive: pid => pid === 100 && +now < Date.parse(CLOCK.publishAt) + 20 * 60_000,
        post: (_to, _kind, body) => { mail.push(body); return 'sim'; },
        start: (step, _cmd, log, rc) => {
          starts.push({ step: step.id, at: +now });
          writeFileSync(log, 'simulated execution\n');
          // Keep Mac feed running, ensuring its shared pointer write serializes with Windows.
          if (step.id !== 'desktop-mac-feed') writeFileSync(rc, '0\n');
          return 200 + starts.length;
        },
      };
      writeFileSync(join(logs, 'install-parts.log'), 'simulated upload\n');
      const plan = stepsFor(run, opts);
      if (!plan.find(s => s.id === 'desktop-feed-publish')?.needs.includes('install-parts') || plan.filter(s => s.needs.includes('install-parts')).map(s => s.id).join() !== 'desktop-feed-publish') return bad('dependency is not isolated to the Windows feed', plan.map(s => [s.id, s.needs]));
      await tickRelease(VERSION, deps);
      now = new Date(+now + 19 * 60_000);
      await tickRelease(VERSION, deps);
      const prior = loadRun(root, VERSION)!;
      recorder.event('win-feed.before-upload', { outcome, starts, feed: prior.steps['desktop-feed-publish']?.status, mail });
      if (starts.some(s => s.step === 'desktop-feed-publish') || !starts.some(s => s.step === 'desktop-mac-feed') || !starts.some(s => s.step === 'notes-land')) return bad('Windows advanced early or independent work waited', { outcome, starts });
      if (outcome !== 'success') {
        const rows = readLedger(root, VERSION);
        if (prior.steps['desktop-feed-publish']?.status !== 'skipped' || !rows.some(r => r.kind === 'card' && String(r.body).includes('previous download address'))) return bad('missing upload was not held and reported', { outcome, rows });
        continue;
      }
      now = new Date(Date.parse(CLOCK.publishAt) + 20 * 60_000);
      writeFileSync(join(logs, 'install-parts.rc'), '0\n');
      // Complete the simulated Mac write before Windows can write the shared pointer.
      writeFileSync(join(logs, 'desktop-mac-feed.rc'), '0\n');
      writeFileSync(join(logs, 'desktop-mac-feed.receipt.json'), JSON.stringify({ version: VERSION, commit: 'a'.repeat(40), macFeedVerified: true }));
      await tickRelease(VERSION, deps);
      const after = loadRun(root, VERSION)!;
      recorder.event('win-feed.after-upload', { starts, part: after.steps['install-parts'], feed: after.steps['desktop-feed-publish'] });
      if (after.steps['install-parts']?.status !== 'done' || !starts.some(s => s.step === 'desktop-feed-publish' && s.at >= +now)) return bad('Windows did not start after upload completed', { starts, part: after.steps['install-parts'], feed: after.steps['desktop-feed-publish'] });
    }
    return { ok: true };
  },
}];
