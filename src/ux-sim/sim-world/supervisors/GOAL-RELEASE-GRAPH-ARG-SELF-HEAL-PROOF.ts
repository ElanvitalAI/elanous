import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRun, loadRun, readLedger, saveRun, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'GOAL-RELEASE-GRAPH-ARG-SELF-HEAL-PROOF',
  title: 'Budget failure resumes without bypassing release gates',
  async run(ctx) {
    // Narrow proof: real tick → captured budget stderr → official resume → publish.
    // Unknown causes stay stopped. CEO/stall guarantees are explicitly not claimed by this slice.
    for (const cause of ['budget', 'unknown', 'exhausted', 'security'] as const) {
      const root = join(ctx.universeRoot, cause);
      const version = '0.4.24';
      let now = new Date('2026-12-21T19:00:00Z');
      const clock = { rehearsalAt: '2026-12-21T18:00:00Z', cutAt: now.toISOString(), publishAt: '2026-12-21T21:00:00Z' };
      const opts = { repo: root, seatState: root, instanceRoot: root, railHqHost: null };
      const s = createRun(root, { version, quick: true, clock, prepDir: join(root, 'prep'), notesFile: join(root, 'notes') }, now, opts);
      // Synthetic completed prerequisites, with two real command transitions still to execute.
      for (const step of Object.values(s.steps)) { step.status = 'done'; step.by = 'fixture-receipt'; }
      s.steps['dev-bump'] = { status: 'pending' }; s.steps.publish = { status: 'pending' };
      saveRun(root, s);
      let attempts = 0;
      const starts: string[] = [];
      const deps: ExecDeps = {
        stateRoot: root, now: () => now, mode: () => 'live', planOptions: opts,
        probes: { now: () => now, readJson: () => null, readLines: () => [], mtimeMs: () => null, watch: async () => null,
          cells: async () => [], idleSeats: async () => [], landedCount: async () => 0, handsUpCount: async () => 0,
          publishedVersions: async () => [], installedVersion: async () => null },
        detect: async () => null, alive: () => false, post: () => 'fixture-mail',
        start: (step, _cmd, log, rc, security) => {
          starts.push(step.id);
          const fail = step.id === 'dev-bump' && (++attempts === 1 || cause !== 'budget');
          writeFileSync(log, fail ? cause === 'unknown' ? 'unrecognized failure\n' : 'gh-budget: GraphQL budget exhausted\n' : 'completed\n');
          writeFileSync(rc, fail ? '1' : '0');
          if (cause === 'security') writeFileSync(security, 'security finding');
          return 12345;
        },
      };
      for (let i = 0; i < 12; i++) { await tickRelease(version, deps); now = new Date(now.getTime() + 60_000); }
      now = new Date(clock.publishAt);
      for (let i = 0; i < 3; i++) await tickRelease(version, deps);
      const state = loadRun(root, version)!;
      const heals = readLedger(root, version).filter(r => r.kind === 'supervisor-heal');
      if (cause === 'budget') {
        if (attempts !== 2 || state.hardStop || state.steps.publish?.status !== 'done' || heals.length !== 1 || heals[0]?.result !== 'resumed')
          return { ok: false, diff: `Budget recovery did not reach publish: ${JSON.stringify({ attempts, heals, stop: state.hardStop, publish: state.steps.publish })}` };
        const resume = readLedger(root, version).find(r => r.kind === 'resumed');
        if (!resume || (resume.markedDone as string[]).length !== 0) return { ok: false, diff: 'Official resume door missing or invented completion' };
      } else if (!state.hardStop || starts.includes('publish') || heals.length !== (cause === 'exhausted' ? 2 : 0)) {
        return { ok: false, diff: `Unsafe recovery for ${cause}` };
      }
    }
    return { ok: true };
  },
}];
