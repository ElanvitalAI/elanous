import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scheduleGraphTick } from '../../../cli/release-graph-cli-tick.js';
import { createRun, loadRun, saveRun } from '../../../release-loop/release-graph-exec.js';
import expectations from './expect.json';

const id = 'supervisors/GOAL-RELEASE-NEXT-VERSION-NO-RUN-ALERT-QUIET-PROOF';
const version = '0.4.24';
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function scene(published = true) {
  const stateRoot = mkdtempSync(join(tmpdir(), 'next-release-'));
  roots.push(stateRoot);
  const alerts: string[] = [];
  if (published) {
    const run = createRun(stateRoot, { version: '0.4.23', quick: true, clock: {
      rehearsalAt: '2026-12-20T13:00:00Z', cutAt: '2026-12-20T19:00:00Z', publishAt: '2026-12-20T21:00:00Z',
    } }, new Date('2026-12-20T19:00:00Z'));
    run.steps.publish = { status: 'done', endedAt: '2026-12-20T21:01:00Z' };
    run.publishedSuccessor = version;
    saveRun(stateRoot, run);
  }
  const tick = (at: string, broken = false) => scheduleGraphTick({
    stateRoot, version,
    schedule: () => { if (broken) throw new Error('synthetic store unavailable'); return null; },
    d: { mode: () => 'live', now: () => new Date(at), post: (_to, _kind, body) => { alerts.push(body); return 'sim'; } },
  });
  return { stateRoot, alerts, tick };
}

test('after publish is info; cut +10 min alerts once; later days cannot reset the deadline', async () => {
  const s = scene();
  const outcomes = [await s.tick('2026-12-20T21:20:00Z'), await s.tick('2026-12-21T18:59:00Z')];
  const before = s.alerts.length;
  outcomes.push(await s.tick('2026-12-21T19:10:00Z'));
  const after = s.alerts.length;
  await s.tick('2026-12-21T19:12:00Z');
  await s.tick('2026-12-22T21:20:00Z');
  expect({ outcomes, alerts: [before, after, s.alerts.length], run: !!loadRun(s.stateRoot, version) })
    .toEqual(expectations.entries[id].row);
});

test('edge: missing schedule without a publication handoff alerts once under concurrent ticks', async () => {
  const s = scene(false);
  const outcomes: string[] = await Promise.all([s.tick('2026-12-20T21:20:00Z'), s.tick('2026-12-20T21:20:00Z')]);
  await s.tick('2026-12-20T21:22:00Z');
  expect({ outcomes, alerts: s.alerts.length, run: !!loadRun(s.stateRoot, version) })
    .toEqual(expectations.entries[`${id}-MISSING`].row);
});

test('edge: store failure cannot masquerade as expected next-version quiet time', async () => {
  const s = scene();
  const outcomes = [await s.tick('2026-12-20T21:20:00Z', true), await s.tick('2026-12-20T21:22:00Z', true)];
  expect(s.alerts[0]).toContain('cannot read schedule');
  expect({ outcomes, alerts: s.alerts.length, run: !!loadRun(s.stateRoot, version) })
    .toEqual(expectations.entries[`${id}-UNREADABLE`].row);
});
