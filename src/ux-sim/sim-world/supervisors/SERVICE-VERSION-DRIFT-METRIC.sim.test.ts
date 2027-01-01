import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { missingDriftSurface, simWorldScenarios } from './SERVICE-VERSION-DRIFT-METRIC.js';
import { runSimWorlds } from '../kernel.js';

test('23-hour-old nexus compares service and trigger-runner startup facts on dashboard and audit', async () => {
  const root = mkdtempSync(join(tmpdir(), 'version-drift-'));
  const events: Array<{ dashboard: string; audit: string }> = [];
  try {
    const ctx = { universeRoot: root, seed: 1, engine: 'legacy', recorder: { event: (_kind: string, data: unknown) => events.push(data as typeof events[number]) } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result).toEqual({ ok: true });
    expect(events).toHaveLength(1);
    expect(events[0]?.dashboard).toContain('service startup version aaaaaaaaaaaa at 2026-12-29T13:00:00.000Z');
    expect(events[0]?.dashboard).toContain('trigger-runner startup version aaaaaaaaaaaa at 2026-12-29T13:00:00.000Z');
    expect(events[0]?.dashboard).toContain('version drift 2');
    expect(events[0]?.dashboard).toContain('version drift 0');
    expect(events[0]?.audit).toContain('version drift 2');
    expect(events[0]?.audit).toContain('version drift 0');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('disabling the dashboard or audit metric fails the scene guard', () => {
  const failure = missingDriftSurface('service startup version aaaaaaaaaaaa', 'resident contract records');
  expect(failure).toContain('dashboard and audit must expose literal drift counts');
});

test('registered scene passes in both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'version-drift-engines-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: 'SERVICE-VERSION-DRIFT-METRIC', seed: 1, engine: 'both', stateRoot: root, runId: 'version-drift', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict, row.observedReason])).toEqual([
      ['legacy', 'pass', 'pass', null],
      ['graph', 'pass', 'pass', null],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
