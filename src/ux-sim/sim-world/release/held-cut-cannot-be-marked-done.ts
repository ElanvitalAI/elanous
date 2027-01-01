// HELD-CUT-CANNOT-BE-MARKED-DONE — A failed rehearsal holds the cut until waiver or resume.
import { dirname, join } from 'node:path';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import {
  createRun,
  loadRun,
  markDone,
  rehearsalReceiptPath,
  skipStep,
  tickRelease,
} from '../../../release-loop/release-graph-exec.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HELD-CUT-CANNOT-BE-MARKED-DONE',
    title: 'A failed rehearsal holds the cut until waiver or resume',
    async run(ctx) {
      const version = '0.5.2';
      const clock = {
        rehearsalAt: '2027-01-05T16:00:00Z',
        cutAt: '2027-01-05T19:00:00Z',
        publishAt: '2027-01-05T22:00:00Z',
      };
      const now = new Date(clock.cutAt);
      const stateRoot = ctx.universeRoot;
      const planOptions = { seatState: stateRoot, repo: stateRoot, instanceRoot: stateRoot };
      createRun(stateRoot, {
        version, quick: true, profile: 'quick-surgery', clock,
        notesFile: join(stateRoot, 'notes.md'), prepDir: join(stateRoot, 'prep'),
      }, new Date(clock.rehearsalAt), planOptions);

      const receiptPath = rehearsalReceiptPath(version, stateRoot);
      mkdirSync(dirname(receiptPath), { recursive: true });
      writeFileSync(receiptPath, JSON.stringify({ version, ok: false, productFailures: ['prepare'], rehearsalFaults: [] }));
      const started: string[] = [];
      const cards: string[] = [];
      const deps = {
        now: () => now,
        stateRoot,
        planOptions,
        mode: () => 'live' as const,
        detect: async () => null,
        start: (step: { id: string }) => started.push(step.id),
        alive: () => true,
        post: (_to: string, _kind: string, body: string) => { cards.push(body); return 'sim-card'; },
        probes: {
          now: () => now, watch: async () => null, mtimeMs: () => null,
          readJson: (path: string) => JSON.parse(readFileSync(path, 'utf8')),
          readLines: () => [], cells: async () => [], idleSeats: async () => [], landedCount: async () => 0,
          handsUpCount: async () => 0, publishedVersions: async () => [], installedVersion: async () => null,
        },
      };
      await tickRelease(version, deps);

      const markError = (() => {
        try { markDone(stateRoot, version, 'cut', 'OP', 'cut by hand', now, planOptions); return ''; }
        catch (error) { return String(error); }
      })();
      const skipError = (() => {
        try { skipStep(stateRoot, version, 'cut', 'OP', 'cut by hand', now, planOptions); return ''; }
        catch (error) { return String(error); }
      })();
      const wayOut = `signed-waiver OP <reason>`;
      const resume = `eln release graph run ${version} --resume cut`;
      const c1 = markError.includes('failed at prepare') && markError.includes(wayOut) && markError.includes(resume)
        && skipError.includes('failed at prepare') && skipError.includes(wayOut) && skipError.includes(resume)
        && loadRun(stateRoot, version)?.steps.cut?.status === 'pending';
      ctx.recorder.event('held-cut.refused', { markError, skipError, c1 });
      if (!c1) return simWorldFailure('C1: held cut was not refused with reason and recovery command', JSON.stringify({ markError, skipError }));

      const heldCards = cards.filter(body => body.includes('real cut held'));
      const c2 = heldCards.length > 0 && heldCards.every(body => body.includes('rehearsal-waiver.txt')
        && body.includes(resume) && !body.includes('graph mark'));
      ctx.recorder.event('held-cut.card', { cards: heldCards, c2 });
      const afterCutStarted = started.filter(id => ['cut', 'cut-push', 'notes', 'prepare'].includes(id));
      const u1 = afterCutStarted.length === 0;
      ctx.recorder.event('held-cut.universe', { afterCutStarted, u1 });
      if (!c2) return simWorldFailure('C2: held cut card did not offer waiver and resume without mark', JSON.stringify({ heldCards }));
      if (!u1) return simWorldFailure('U1: a held cut allowed cut work to start', JSON.stringify({ afterCutStarted }));
      return { ok: true };
    },
  },
];
