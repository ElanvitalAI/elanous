import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { writeRoster, readRoster, rosterRank } from '../../../kit/work-pull/index.js';
import { addItem } from '../../../release-loop/checklist.js';
import { flipBoardAfterPublish } from '../../../release-loop/current-board.js';
import { nextReleaseAfter } from '../../../release-loop/release-next.js';
import { writeSchedule } from '../../../release-loop/feature-store.js';
import { createRun, markDone, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import { simCli } from '../../in-process-cli.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { liveGhTargetDeps, resolveGhTarget } from '../../../steward/space/sources.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELEASE-ROSTER-NEXT-AUTO',
  title: 'A published board activates the next roster for work next',
  async run({ universeRoot: root, recorder }) {
    const old = getElanousConfigDirOverride();
    const current = '0.4.10', next = '0.4.11';
    const now = new Date('2026-12-10T06:00:00Z');
    const planOptions = { instanceRoot: root, repo: root, seatState: root };
    setElanousConfigDir(root);
    try {
      writeSchedule(next, { cutAt: '2026-12-10T12:00:00Z', publishAt: '2026-12-11T06:00:00Z' }, 'OP', root);
      writeRoster(root, { version: current, cells: ['CURRENT'], by: 'OP', nowMs: now.getTime() });
      writeRoster(root, { version: next, cells: ['NEXT-B', 'NEXT-A'], by: 'OP', nowMs: now.getTime() });
      const currentPreservedOnPreparation = rosterRank(readRoster(root), current)?.get('CURRENT') === 0;
      writeRoster(root, { version: current, cells: ['CURRENT'], by: 'OP', nowMs: now.getTime() });
      for (const id of ['NEXT-A', 'NEXT-B']) addItem(next, { id, title: id, priority: 'P1', doneCriterion: `${id} done` });
      createRun(root, { version: current, quick: true, clock: { rehearsalAt: '2026-12-09T06:00:00Z', cutAt: '2026-12-09T12:00:00Z', publishAt: now.toISOString() } }, now, planOptions);
      let flipped = false;
      const deps: ExecDeps = {
        stateRoot: root, planOptions, now: () => now, mode: () => 'shadow', probes: {} as ExecDeps['probes'],
        detect: async () => null, start: () => 1, alive: () => false, post: () => 'fixture',
        flipBoard: (published, input) => {
          flipped = true;
          const r = flipBoardAfterPublish({ published, to: nextReleaseAfter(published, { ledgerRoot: root }).version, ledgerRoot: root, ...input });
          return { kind: r.kind, current: r.record.current, previous: r.record.previous };
        },
      };
      await tickRelease(current, deps);
      recorder.event('release.before-publish', { flipped, active: readRoster(root)?.version });
      if (flipped || readRoster(root)?.version !== current) return { ok: false, diff: 'A graph without a publish receipt changed the active roster' };
      markDone(root, current, 'publish', 'OP', 'synthetic publish', now, planOptions);
      await tickRelease(current, deps);
      const target = resolveGhTarget(undefined, liveGhTargetDeps());
      const slug = target.args[0] === '--repo' ? target.args[1] ?? null : null;
      const snapshot = snapshotPath(root, { slug });
      mkdirSync(dirname(snapshot), { recursive: true });
      writeFileSync(snapshot, JSON.stringify({ v: 1, slug, fetchedAt: Date.now(), prs: [] }));
      const home = join(root, 'home');
      mkdirSync(join(home, 'elanous-hq', 'seat-state', 'RES', 'evidence', 'PREGATE-GREEN'), { recursive: true });
      mkdirSync(join(root, 'review-results'), { recursive: true });
      const result = await simCli(['--config-dir', root, 'work', 'next', '--seat', 'TC-1', '--json'], {
        mode: 'spawn', stateRoot: root, configRoot: root, env: { HOME: home }, allowPaths: [['work', 'next']], timeoutMs: 60000,
      });
      let claimed: { code?: number; version?: string; cell?: { id?: string } } = {};
      try { claimed = JSON.parse(result.stdout); } catch { /* The failure below retains the CLI output. */ }
      const chosen = nextReleaseAfter(current, { ledgerRoot: root });
      recorder.event('release.roster-next', { schedule: chosen, currentPreservedOnPreparation, active: readRoster(root)?.version, currentRank: rosterRank(readRoster(root), current)?.get('CURRENT'), exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr });
      if (!currentPreservedOnPreparation || chosen.source !== 'schedule' || chosen.version !== next || readRoster(root)?.version !== next || rosterRank(readRoster(root), current)?.get('CURRENT') !== 0 || result.exitCode !== 0 || claimed.code !== 0 || claimed.version !== next || claimed.cell?.id !== 'NEXT-B') {
        return { ok: false, diff: `expected active ${next}, preserved CURRENT and NEXT-B claimed; got ${JSON.stringify(result)}` };
      }
      return { ok: true };
    } finally { if (old === undefined) resetElanousConfigDir(); else setElanousConfigDir(old); }
  },
}];
