import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scheduleGraphTick } from '../../../cli/release-graph-cli.js';
import { flipBoardAfterPublish } from '../../../release-loop/current-board.js';
import { readSchedule } from '../../../release-loop/feature-store.js';
import { configuredMode, createRun, loadRun, markDone, noGoWith, readLedger, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import { knobLedgerPath, readGraphKnob } from '../../../release-loop/release-graph-knob.js';
import { nextReleaseAfter } from '../../../release-loop/release-next.js';
import { setSchedule } from '../../../release-loop/release-schedule.js';
import { simWorldScenarios as outcomes } from './outcome-check.js';
import type { SimWorldScenario } from '../types.js';

const published = '0.4.16', next = '0.4.17';
const clock = { rehearsalAt: '2026-12-15T13:00:00Z', cutAt: '2026-12-15T19:00:00Z', publishAt: '2026-12-15T21:00:00Z' };
const upcoming = { rehearsalAt: '2026-12-16T13:00:00Z', cutAt: '2026-12-16T19:00:00Z', publishAt: '2026-12-16T21:00:00Z' };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RELEASE-NEXT-VERSION-AUTO-APPROVE-PROOF',
  title: 'Publish hands off live approval and an absent cut reaches RELEASE-ROCKET',
  async run(ctx) {
    for (const event of ['published', 'stopped', 'already']) {
      const root = join(ctx.universeRoot, event);
      mkdirSync(root, { recursive: true });
      const path = join(root, 'config.json');
      const now = new Date(clock.publishAt);
      const plan = { instanceRoot: root, repo: root, seatState: root };
      writeFileSync(path, JSON.stringify({ release: { graph: { mode: 'live', version: published } } }));
      setSchedule(next, upcoming, 'OP', root);
      createRun(root, { version: published, quick: true, clock }, now, plan);
      if (event === 'stopped') noGoWith(root, published, 'OP', 'publish interrupted', now);
      else markDone(root, published, 'publish', 'REL', 'synthetic publish receipt', now, plan);
      const d: ExecDeps = {
        stateRoot: root, planOptions: plan, graphConfigPath: path, now: () => now,
        mode: (v, state) => configuredMode(v, JSON.parse(readFileSync(path, 'utf8')), state),
        detect: async () => null, start: () => 1, alive: () => true, post: () => 'sim',
        probes: {
          now: () => now, readJson: () => null, readLines: () => [], watch: async () => null, mtimeMs: () => null,
          cells: async () => [], idleSeats: async () => [], landedCount: async () => 0, handsUpCount: async () => 0,
          publishedVersions: async () => [], installedVersion: async () => null,
        },
        flipBoard: (version, input) => {
          const r = flipBoardAfterPublish({ ...input, published: version, to: nextReleaseAfter(version, { ledgerRoot: root }).version, ledgerRoot: root });
          // Another writer wins between admission and the locked approval.
          if (event === 'already') writeFileSync(path, JSON.stringify({ release: { graph: { mode: 'live', version: next } } }));
          return { kind: r.kind, current: r.record.current, previous: r.record.previous };
        },
      };
      await tickRelease(published, d);
      await tickRelease(published, d);
      const version = readGraphKnob(path).version;
      const file = knobLedgerPath(root);
      const rows = existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
      const diff = JSON.stringify({ version, rows, flip: loadRun(root, published)?.steps['board-flip'] });
      ctx.recorder.event(event, { version, rows });
      if (event === 'stopped') {
        if (version !== published || rows.length || !readLedger(root, published).some(row => row.reason === 'publish interrupted')) return { ok: false, diff, reason: 'E1 stopped publish' };
        continue;
      }
      if (version !== next || loadRun(root, published)?.steps['board-flip']?.status !== 'done') return { ok: false, diff, reason: 'board handoff' };
      if (event === 'already') {
        if (rows.length) return { ok: false, diff, reason: 'E2 duplicate approval' };
        continue;
      }
      if (rows.length !== 1 || rows[0].from !== published || rows[0].to !== next || !rows[0].cause.includes(published)) return { ok: false, diff, reason: 'C1 approval evidence' };
      now.setTime(Date.parse(upcoming.cutAt));
      const cut = await scheduleGraphTick({ stateRoot: root, version, d, schedule: v => readSchedule(v, root) });
      if (cut !== 'done' || loadRun(root, next)?.createdBy !== 'release-rocket') return { ok: false, reason: '04:00 cut', diff: cut };
    }
    // The shipped registry fixture uses odd seeds for an absent state file.
    return outcomes.find(s => s.id === 'OUTCOME-CUT-ABSENT')!.run({ ...ctx, seed: ctx.seed | 1 });
  },
}];
