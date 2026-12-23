import { writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { DESIRED_FILENAME, pinDesiredSha, readDesiredRecord } from '../../../kit/stage-ledger/rail-desired.js';
import { createRun, loadRun, markDone, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import { admitLandingMerge } from '../../../self-implement/frozen-merges.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as daily } from './hq-daily-maint-window.js';
import { simWorldScenarios as event } from './hq-maint-event-trigger.js';

const version = '0.4.7';
const clock = {
  rehearsalAt: '2026-12-01T01:00:00Z',
  cutAt: '2026-12-01T03:00:00Z',
  publishAt: '2026-12-01T05:29:00Z',
};

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'RELEASE-NO-FREEZE-GUARD-7',
  title: 'Publication leaves landing and rail open during both HQ maintenance graph replays',
  async run(ctx) {
    const root = ctx.universeRoot;
    const now = new Date(clock.publishAt);
    const planOptions = { seatState: root, repo: root, instanceRoot: root, pregateHosts: [basename(root)] };
    createRun(root, {
      version, clock, quick: true, notesFile: join(root, 'notes.md'), prepDir: join(root, 'prep'),
    }, now, planOptions);

    // Start at the publication boundary with receipts for work already completed before publication.
    for (const step of ['cut', 'cut-push', 'notes', 'roster', 'prepare', 'go', 'notes-public']) {
      markDone(root, version, step, 'sim-maintenance', 'synthetic prerequisite receipt', now, planOptions);
    }
    let publication: { pid: number; receipt: string } | undefined;
    let pid = 0;
    const deps: ExecDeps = {
      stateRoot: root,
      planOptions,
      now: () => now,
      mode: () => 'live',
      detect: async () => null,
      post: () => 'synthetic-mail',
      alive: candidate => candidate === publication?.pid,
      readNextNotes: () => '## What you get\nSynthetic publication during HQ maintenance.\n',
      probes: {
        now: () => now,
        watch: async () => null,
        mtimeMs: () => null,
        readJson: () => null,
        readLines: () => [],
        cells: async () => [],
        idleSeats: async () => [],
        landedCount: async () => 0,
        handsUpCount: async () => 0,
        publishedVersions: async () => [],
        installedVersion: async () => null,
      },
      start(step, command, _log, receipt) {
        const processId = ++pid;
        if (step.id === 'publish') {
          if (publication || !command.includes(' release publish ') || !command.endsWith(' --yes')) {
            throw new Error('Expected one live release publication command');
          }
          publication = { pid: processId, receipt };
        } else {
          writeFileSync(receipt, '0\n');
        }
        return processId;
      },
    };

    const started = await tickRelease(version, deps);
    if (started.hardStop || !publication || loadRun(root, version)?.steps.publish?.status !== 'running') {
      return { ok: false, diff: 'The release graph did not start publication' };
    }
    ctx.recorder.event('release-publication-started', { version });

    const railDir = join(root, 'maintenance-rail');
    for (const [index, scene] of [...daily, ...event].entries()) {
      const outcome = await scene.run(ctx);
      if (!outcome.ok) return outcome;

      const admission = admitLandingMerge(null, root, {}, undefined, { prodFreezeRoot: root });
      const landing = admission.kind !== 'merge';
      if (admission.kind === 'merge') admission.end();
      const sha = (index + 1).toString(16).padStart(40, '0');
      const desired = pinDesiredSha({ railDir, sha, stateRoot: root, now, by: 'sim-maintenance' });
      const rail = !desired.ok || readDesiredRecord(join(railDir, DESIRED_FILENAME))?.sha !== sha;
      ctx.recorder.event('maintenance-admission', { scenario: scene.id, landing, rail });
      if (landing || rail) {
        return { ok: false, diff: `${scene.id}: landing blocked=${landing}, rail blocked=${rail}` };
      }
    }

    writeFileSync(publication.receipt, '0\n');
    const completed = await tickRelease(version, deps);
    if (completed.hardStop || loadRun(root, version)?.steps.publish?.status !== 'done') {
      return { ok: false, diff: 'The release graph did not accept the synthetic publication receipt' };
    }
    ctx.recorder.event('release-published', { version });
    return { ok: true };
  },
}];
