import { join } from 'node:path';
import { createRun, loadRun, readLedger, tickRelease } from '../../../release-loop/release-graph-exec.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELEASE-REHEARSAL-WAIVE-STILL-STOPS',
  title: 'An unsuccessful rehearsal receipt and empty release notes remain advisory at cut in both profiles',
  async run(ctx) {
    const version = '0.4.3';
    const clock = {
      rehearsalAt: '2026-12-02T16:00:00Z',
      cutAt: '2026-12-02T19:00:00Z',
      publishAt: '2026-12-02T22:00:00Z',
    };
    const now = new Date('2026-12-02T19:00:32Z');
    for (const profile of ['normal', 'quick-surgery'] as const) {
      const stateRoot = join(ctx.universeRoot, profile);
      const planOptions = { seatState: stateRoot, repo: stateRoot, instanceRoot: stateRoot };
      createRun(stateRoot, {
        version, quick: true, profile, clock,
        notesFile: join(stateRoot, 'notes.md'), prepDir: join(stateRoot, 'prep'),
      }, new Date(clock.rehearsalAt), planOptions);
      const started: string[] = [];
      await tickRelease(version, {
        now: () => now, stateRoot, planOptions, mode: () => 'live',
        detect: async () => null,
        start: step => started.push(step.id),
        alive: () => true,
        post: () => 'synthetic-card',
        readNextNotes: () => '## What you get\n<!-- pending -->\n',
        probes: {
          now: () => now, watch: async () => null, mtimeMs: () => null,
          readJson: () => ({ ok: false }), readLines: () => [],
          cells: async () => [], idleSeats: async () => [], landedCount: async () => 0,
          handsUpCount: async () => 0, publishedVersions: async () => [], installedVersion: async () => null,
        },
      });
      const state = loadRun(stateRoot, version);
      const ledger = readLedger(stateRoot, version);
      const evidence = {
        profile: state?.profile,
        hardStop: state?.hardStop,
        cutStarts: started.filter(step => step === 'cut').length,
        ledgerStop: ledger.some(event => event.kind === 'hard-stop'),
        cutWarnings: ledger.filter(event => event.kind === 'advisory' && event.step === 'cut')
          .flatMap(event => Array.isArray(event.warnings) ? event.warnings : []),
      };
      ctx.recorder.event('release.cut-advisories', evidence);
      if (evidence.profile !== profile || evidence.hardStop !== null || evidence.ledgerStop || evidence.cutStarts !== 1
        || !evidence.cutWarnings.some(warning => typeof warning === 'string' && warning.startsWith('rehearsal-receipt:') && warning.includes('ok=false'))
        || !evidence.cutWarnings.includes('release/next.md: What you get is empty or missing')) {
        return { ok: false, reason: 'Cut did not start with both advisories recorded', diff: JSON.stringify(evidence) };
      }
    }
    return { ok: true };
  },
}];
