import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scheduleGraphTick } from '../../../cli/release-graph-cli-tick.js';
import { opsNumber } from '../../../kit/ops-values/reader.js';
import { loadRun } from '../../../release-loop/release-graph-exec.js';
import { claimScheduledGraphAction } from '../../../release-loop/scheduled-graph-claim.js';

const version = '0.4.23';
const cutAt = '2026-12-21T15:00:00.000Z';
const cut = Date.parse(cutAt);
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function scene() {
  const stateRoot = mkdtempSync(join(tmpdir(), 'precut-'));
  roots.push(stateRoot);
  const alerts: string[] = [];
  const deadline = cut + opsNumber('release-cadence.yaml#primary.no_run_grace_minutes', stateRoot) * 60_000;
  const tick = (at: number) => scheduleGraphTick({
    stateRoot, version,
    schedule: () => ({
      version, cutAt, rehearsalAt: '2026-12-21T14:00Z', publishAt: '2026-12-21T17:00Z',
      landBy: null, updatedAt: cutAt, updatedBy: 'sim',
    }),
    d: {
      mode: () => 'live', now: () => new Date(at),
      post: (to, kind, body) => { alerts.push(`${to}/${kind} ${body}`); return 'sim'; },
    },
  });
  return { stateRoot, alerts, deadline, tick };
}

test('rehearsal ticks stay quiet, then a late first tick alerts once and creates the run', async () => {
  const { stateRoot, alerts, deadline, tick } = scene();
  for (const time of ['14:01', '14:03']) await tick(Date.parse(`2026-12-21T${time}Z`));
  expect(alerts).toEqual([]);
  expect(loadRun(stateRoot, version)).toBeFalsy();
  await tick(deadline + 1);
  expect(alerts).toHaveLength(1);
  expect(alerts[0]).toContain(`OP/alert 🔴 release graph ${version}`);
  expect(loadRun(stateRoot, version)?.clock.cutAt).toBe(cutAt);
  await tick(deadline + 2);
  expect(alerts).toHaveLength(1);
});

test('a stranded create claim stays quiet through grace and escalates once across ticks', async () => {
  const { stateRoot, alerts, deadline, tick } = scene();
  await claimScheduledGraphAction({
    path: join(stateRoot, 'release-graph', 'schedule-claims.sqlite'),
    version, cutAt, phase: 'create', run: async () => {},
  });
  await tick(cut);
  await tick(deadline);
  expect(alerts).toEqual([]);
  await tick(deadline + 1);
  await tick(deadline + 2);
  expect(alerts).toHaveLength(1);
  expect(alerts[0]).toContain('reconcile');
  expect(loadRun(stateRoot, version)).toBeFalsy();
});
