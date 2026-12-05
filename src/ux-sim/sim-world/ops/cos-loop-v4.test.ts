// Focused verification for COS-LOOP-V4 SimKit scene, pack, and expectation table.
import { expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveSimKitPackRef } from '../../simkit/pack-ref.js';
import { readSimWorldExpectTable } from '../expect-load.js';
import { runSimWorlds } from '../kernel.js';

setDefaultTimeout(120_000);

test('COS-LOOP-V4 pack and expectation row are registered in ops world', () => {
  const pack = resolveSimKitPackRef('ops/COS-LOOP-V4');
  expect(pack.world).toBe('ops');
  expect(pack.scenes).toEqual(['COS-LOOP-V4']);

  const table = readSimWorldExpectTable(join(import.meta.dir, '../../worlds/sim-world-expect.json'));
  const entry = table.entries['ops/COS-LOOP-V4'];
  expect(entry?.expect).toBe('red');
  expect(entry?.redReason).toBe('mail-queue KPI ledger before OP omits lossCount and originalContentDelivery metrics');
});

test('COS-LOOP-V4 scene passes 2000+ msg cap, burst reconciliation, bypass, and RUN-DOCTOR checks and xfails on missing KPI fields', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-cos-loop-v4-'));
  try {
    const result = await runSimWorlds({
      worldId: 'ops',
      seed: 1,
      engine: 'legacy',
      only: 'COS-LOOP-V4',
      stateRoot: root,
      runId: 'cos-loop-v4-test',
      expectBaseFile: null,
      isolate: 'inline',
    });

    expect(result.ok).toBe(true);
    expect(result.scenarios.map((row) => [row.scenario, row.verdict])).toEqual([['COS-LOOP-V4', 'xfail']]);
    const scenarioRow = result.scenarios[0]!;
    expect(scenarioRow.observedReason).toBe('mail-queue KPI ledger before OP omits lossCount and originalContentDelivery metrics');

    const events = readFileSync(join(scenarioRow.dir, 'events.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { kind: string; data?: Record<string, unknown> });

    const checks = new Map<string, { ok: boolean; reason: string }>();
    for (const ev of events) {
      if (ev.kind === 'check' && ev.data && typeof ev.data.name === 'string') {
        checks.set(ev.data.name, { ok: Boolean(ev.data.ok), reason: String(ev.data.reason ?? '') });
      }
    }

    expect(checks.get('threads-separated')?.ok).toBe(true);
    expect(checks.get('day-2000-op-direct-cap')?.ok).toBe(true);
    expect(checks.get('concurrent-burst-reconciliation')?.ok).toBe(true);
    expect(checks.get('tick-stop-bypass-and-receipt')?.ok).toBe(true);
    expect(checks.get('thread-backlog-run-doctor-receipts')?.ok).toBe(true);
    expect(checks.get('kpi-surface-before-op')?.ok).toBe(false);

    const metric = events.find((ev) => ev.kind === 'simkit.metric')?.data as Record<string, number> | undefined;
    expect(metric).toBeDefined();
    expect(metric!.totalSent).toBeGreaterThanOrEqual(2000); // source: 내부 문서 `LOOP-AGENT-V4` §10 (2000+/day load)
    expect(metric!.opBoxAll).toBeLessThanOrEqual(100); // source: 내부 문서 `LOOP-AGENT-V4` §7 (<=100/day OP cap)
    expect(metric!.opInboundTotalPerDay).toBeLessThanOrEqual(100); // source: 내부 문서 `LOOP-AGENT-V4` §7 (<=100/day OP cap)
    expect(metric!.lossCount).toBe(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
