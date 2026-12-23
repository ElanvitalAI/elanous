import { Database } from 'bun:sqlite';
import { mkdirSync, readFileSync, rmdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scheduleGraphTick } from '../../../cli/release-graph-cli-tick.js';
import { flipBoardAfterPublish, readBoardRecord } from '../../../release-loop/current-board.js';
import { readSchedule, readSchedules, writeSchedule } from '../../../release-loop/feature-store.js';
import { configuredMode, createRun, loadRun, markDone, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import { readGraphKnob } from '../../../release-loop/release-graph-knob.js';
import { nextReleaseAfter } from '../../../release-loop/release-next.js';
import { simWorldScenarios as prRefs } from './local-git-skip-missing-pr-ref.js';
import type { SimWorldScenario } from '../types.js';

const id = 'GOAL-RELEASE-NEXT-SCHEDULE-ON-FLIP-PROOF';
const published = '0.4.23', next = '0.4.24';
const clock = { rehearsalAt: '2026-12-21T13:00:00Z', cutAt: '2026-12-21T19:00:00Z', publishAt: '2026-12-21T21:00:00Z' };
const expected = { rehearsalAt: '2026-12-22T13:00:00.000Z', landBy: '2026-12-22T18:45:00.000Z',
  cutAt: '2026-12-22T19:00:00.000Z', publishAt: '2026-12-22T21:00:00.000Z' };

function fixture(root: string) {
  mkdirSync(root, { recursive: true });
  const path = join(root, 'config.json');
  const now = new Date(clock.publishAt);
  const plan = { instanceRoot: root, repo: root, seatState: root };
  const mail: string[] = [];
  writeFileSync(path, JSON.stringify({ release: { graph: { mode: 'live', version: published } } }));
  createRun(root, { version: published, quick: true, clock }, now, plan);
  markDone(root, published, 'publish', 'REL', 'synthetic publish receipt', now, plan);
  const d: ExecDeps = {
    stateRoot: root, planOptions: plan, graphConfigPath: path, now: () => now,
    mode: (v, state) => configuredMode(v, JSON.parse(readFileSync(path, 'utf8')), state),
    detect: async () => null, start: () => 1, alive: () => true,
    post: (to, kind, body) => { mail.push(`${to} ${kind} ${body}`); return 'sim'; },
    probes: {
      now: () => now, readJson: () => null, readLines: () => [], watch: async () => null, mtimeMs: () => null,
      cells: async () => [], idleSeats: async () => [], landedCount: async () => 0, handsUpCount: async () => 0,
      publishedVersions: async () => [], installedVersion: async () => null,
    },
    flipBoard: (version, input) => {
      const to = nextReleaseAfter(version, { ledgerRoot: root }).version;
      const r = flipBoardAfterPublish({ ...input, published: version, to, ledgerRoot: root });
      return { kind: r.kind, current: r.record.current, previous: r.record.previous };
    },
  };
  return { now, mail, path, publish: () => tickRelease(published, d),
    tick: (missing = false) => scheduleGraphTick({ stateRoot: root, version: next, d, schedule: v => missing ? null : readSchedule(v, root) }),
    snapshot: () => ({ approval: readGraphKnob(path).version, board: readBoardRecord(root)?.current,
      flip: loadRun(root, published)?.steps['board-flip']?.status, row: readSchedule(next, root) }) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'Publish schedules the next KST day and its cut creates a live run',
  async run(ctx) {
    const f = fixture(join(ctx.universeRoot, 'daily'));
    await f.publish();
    const result = f.snapshot();
    ctx.recorder.event('published', result);
    if (result.approval !== next || result.board !== next || result.flip !== 'done' ||
      !Object.entries(expected).every(([k, v]) => result.row?.[k as keyof typeof expected] === v))
      return { ok: false, diff: JSON.stringify(result) };
    f.now.setTime(Date.parse(expected.cutAt));
    if (await f.tick() !== 'done' || loadRun(join(ctx.universeRoot, 'daily'), next)?.createdBy !== 'release-rocket')
      return { ok: false, diff: 'cut did not create the run' };
    return prRefs[0]!.run(ctx);
  },
}, {
  id: id + '-ROLLBACK', title: 'SQLite refusal and config failure both leave approval and schedule untouched, then retry',
  async run(ctx) {
    const root = ctx.universeRoot, f = fixture(root);
    readSchedules(root);
    const db = new Database(join(root, 'release', 'features.sqlite'));
    try {
      db.exec("CREATE TRIGGER refuse BEFORE INSERT ON release_schedules BEGIN SELECT RAISE(ABORT, 'full'); END");
      for (const failure of ['ledger', 'commit', 'config']) {
        if (failure === 'commit') {
          db.exec(`DROP TRIGGER refuse;
            CREATE TABLE deferred_check (v TEXT REFERENCES release_schedules(version) DEFERRABLE INITIALLY DEFERRED);
            CREATE TRIGGER refuse AFTER INSERT ON release_schedules BEGIN INSERT INTO deferred_check VALUES ('missing'); END`);
        }
        if (failure === 'config') { db.exec('DROP TRIGGER refuse'); mkdirSync(f.path + '.knob.tmp'); }
        await f.publish();
        const s = f.snapshot();
        ctx.recorder.event(failure, s);
        if (s.approval !== published || s.row || s.flip !== 'pending') return { ok: false, diff: JSON.stringify(s) };
      }
      rmdirSync(f.path + '.knob.tmp');
      await f.publish();
      const s = f.snapshot();
      return s.approval === next && s.row?.cutAt === expected.cutAt && s.flip === 'done'
        ? { ok: true } : { ok: false, diff: JSON.stringify(s) };
    } finally { db.close(); }
  },
}, {
  id: id + '-PLANNED', title: 'A planned January number and manual clock survive a failed approval and retry',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'planned'), f = fixture(root);
    const planned = '0.5.1';
    writeSchedule(planned, { cutAt: '2026-12-31T20:00:00Z', rehearsalAt: '2026-12-31T14:00:00Z',
      landBy: '2026-12-31T19:45:00Z', publishAt: '2026-12-31T22:00:00Z' }, 'OP', root);
    const before = readSchedule(planned, root);
    mkdirSync(f.path + '.knob.tmp');
    await f.publish();
    rmdirSync(f.path + '.knob.tmp');
    await f.publish();
    const s = f.snapshot();
    ctx.recorder.event('manual', s);
    if (s.approval !== planned || s.board !== planned || s.row || JSON.stringify(before) !== JSON.stringify(readSchedule(planned, root)))
      return { ok: false, diff: JSON.stringify({ s, rows: readSchedules(root) }) };
    // Mirror case: the config is visible but SQLite rolled back on process loss.
    const retry = fixture(join(ctx.universeRoot, 'interrupted'));
    mkdirSync(retry.path + '.knob.tmp');
    await retry.publish();
    rmdirSync(retry.path + '.knob.tmp');
    writeFileSync(retry.path, JSON.stringify({ release: { graph: { mode: 'live', version: next } } }));
    retry.now.setTime(Date.parse(expected.cutAt));
    const outcome = await retry.tick();
    return outcome === 'done' && retry.snapshot().row?.cutAt === expected.cutAt
      ? { ok: true } : { ok: false, diff: JSON.stringify({ outcome, retry: retry.snapshot() }) };
  },
}, {
  id: id + '-MISSING', title: 'Missing schedule alerts once, escalates at T-2h and re-arms on recovery',
  async run(ctx) {
    const f = fixture(ctx.universeRoot);
    await f.publish();
    f.mail.length = 0;
    for (const t of ['2026-12-22T01:00Z', '2026-12-22T16:59Z', '2026-12-22T17:00Z', '2026-12-22T17:01Z']) {
      f.now.setTime(Date.parse(t));
      await f.tick(true);
      ctx.recorder.event('poll', { t, count: f.mail.length });
      if (f.mail.length !== (t < '2026-12-22T17:00Z' ? 1 : 2)) return { ok: false, diff: JSON.stringify(f.mail) };
    }
    await f.tick();
    await f.tick(true);
    const command = 'eln release schedule set --version 0.4.24 --cut-at 2026-12-22T19:00:00.000Z --land-by 2026-12-22T18:45:00.000Z --rehearsal-at 2026-12-22T13:00:00.000Z --publish-at 2026-12-22T21:00:00.000Z';
    return f.mail.length === 3 && f.mail.every(m => m.includes('Owner: OP') && m.endsWith(command)) &&
      !f.mail[0]!.includes('P0') && f.mail[1]!.includes('P0') ? { ok: true } : { ok: false, diff: JSON.stringify(f.mail) };
  },
}, {
  id: id + '-BEFORE-CUT', title: 'The release after the next is scheduled before the cut, so hands have work the moment it is cut',
  async run(ctx) {
    const root = ctx.universeRoot, f = fixture(root), after = nextReleaseAfter(next, { ledgerRoot: root }).version;
    await f.publish();
    const seen: Array<string | undefined> = [];
    for (const t of ['2026-12-22T16:59Z', '2026-12-22T17:00Z', expected.cutAt]) {
      f.now.setTime(Date.parse(t));
      await f.tick();
      seen.push(readSchedule(after, root)?.cutAt);
    }
    ctx.recorder.event('next', { after, seen });
    const want = [undefined, '2026-12-23T19:00:00.000Z', '2026-12-23T19:00:00.000Z'];
    return JSON.stringify(seen) === JSON.stringify(want) ? { ok: true } : { ok: false, diff: JSON.stringify({ after, seen, want }) };
  },
}];
