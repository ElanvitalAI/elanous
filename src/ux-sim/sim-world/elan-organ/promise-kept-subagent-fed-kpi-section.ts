// PROMISE-KEPT-SUBAGENT-FED-KPI-SECTION — Fleet KPI section computes all six KPIs from live evidence and renders 24h trend
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runFedKpiCli } from '../../../fed-state/fed-cli.js';
import type { SimWorldScenario } from '../types.js';

const NOW = Date.parse('2026-12-20T12:00:00Z');
const HOUR = 3_600_000;

async function invokeFleetCli(stateDir: string, json: boolean): Promise<string> {
  const out: string[] = [];
  const origLog = console.log;
  const prevStateDir = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = stateDir;
  console.log = (...args: unknown[]) => { out.push(args.join(' ')); };
  try {
    const code = await runFedKpiCli({ section: 'fleet', json }, {
      now: () => new Date(NOW),
      observeIdle: async () => { throw new Error('Fleet section must not walk the unrelated board'); },
    });
    assert.equal(code, 0);
  } finally {
    console.log = origLog;
    if (prevStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = prevStateDir;
  }
  assert.equal(out.length, 1);
  return out[0]!;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-SUBAGENT-FED-KPI-SECTION',
    title: 'Fleet KPI section computes all six KPIs from live evidence and renders 24h trend',
    async run(ctx) {
      const dir = join(ctx.universeRoot, 'loop-agents', 'fleet-conductor');
      mkdirSync(dir, { recursive: true });
      const iso = (ms: number) => new Date(ms).toISOString();

      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({
        batches: {
          b1: {
            at: iso(NOW - 24 * HOUR), finishedAt: iso(NOW - 23 * HOUR), executionPath: 'subagent',
            scheduler: { g1: { level: 'L2b', escalated: false, memoryMb: 2048, hours: 1 } },
            outcomes: [{ goal: 'g1', class: 'pr', wallMin: 60, peakRssMb: 2048, diskMb: 4096 }],
          },
          b2: {
            at: iso(NOW - 11 * HOUR), finishedAt: iso(NOW - 10 * HOUR), executionPath: 'subagent',
            scheduler: { g2: { level: 'L1', escalated: true, memoryMb: 1024, hours: 2 } },
            outcomes: [{ goal: 'g2', class: 'closed-with-evidence', memoryGbHours: 2, diskGbHours: 2 }],
          },
          b3: {
            at: iso(NOW - 3 * HOUR), finishedAt: iso(NOW - 2 * HOUR), executionPath: 'capsule',
            scheduler: { g3: { level: 'L3', escalated: false, memoryMb: 2048, hours: 1 } },
            outcomes: [{ goal: 'g3', class: 'failed', memoryGbHours: 2, diskGbHours: 2 }],
          },
          b4: {
            at: iso(NOW - 3 * HOUR), finishedAt: iso(NOW - 2 * HOUR), executionPath: 'subagent',
            scheduler: { g4: { level: 'L3', escalated: false, memoryMb: 2048, hours: 1 } },
            outcomes: [{ goal: 'g4', class: 'pr', memoryGbHours: 2, diskGbHours: 2 }],
          },
          'b-old': {
            at: iso(NOW - 26 * HOUR), finishedAt: iso(NOW - 25 * HOUR), executionPath: 'subagent',
            scheduler: { g5: { level: 'L0', escalated: false } },
            outcomes: [{ goal: 'g5', class: 'pr', memoryGbHours: 1, diskGbHours: 1 }],
          },
          'b-placed': {
            at: iso(NOW - HOUR), state: 'placed', executionPath: 'subagent',
          },
        },
      }));

      writeFileSync(join(dir, 'scheduler-ledger.json'), JSON.stringify({
        samples: {
          'b3/g3': { level: 'L3', usedL3: false },
          'b4/g4': { level: 'L3', usedL3: true },
        },
      }));

      // C1 + U1: shipped CLI entry (JSON and text) computes all 6 KPIs from live evidence + 24h trend
      const k = JSON.parse(await invokeFleetCli(ctx.universeRoot, true));
      assert.equal(k.section, 'fleet');
      assert.equal(k.jobs, 4);
      assert.equal(k.usableOutputs, 3);
      assert.equal(k.usablePerMemoryGbHour, 0.375);
      assert.equal(k.usablePerDiskGbHour, 0.3);
      assert.equal(k.subagentShare, 0.75);
      assert.equal(k.promotionRate, 0.25);
      assert.equal(k.overIsolationRate, 0.25);
      assert.equal(k.unavailable, null);
      assert.equal(k.hint, null);
      assert.equal(k.trend.length, 24);
      assert.equal(k.trend.filter((r: { status: string }) => r.status === 'observed').length, 3);
      assert.equal(k.trend.filter((r: { status: string }) => r.status === 'gap').length, 21);

      const text = await invokeFleetCli(ctx.universeRoot, false);
      assert.match(text, /Fleet KPI /);
      assert.match(text, /usable=3/);
      assert.match(text, /memory-output\/GBh=0\.375/);
      assert.match(text, /disk-output\/GBh=0\.3/);
      assert.match(text, /subagent-share=0\.75/);
      assert.match(text, /promotion-rate=0\.25/);
      assert.match(text, /over-isolation-rate=0\.25/);
      assert.match(text, /24h trend/);
      assert.match(text, /GAP/);
      assert.doesNotMatch(text, /UNMEASURED/);

      // E1/E2: empty state shows helpful hint and all-gap trend
      const emptyRoot = join(ctx.universeRoot, 'empty-root');
      mkdirSync(emptyRoot, { recursive: true });
      const emptyJson = JSON.parse(await invokeFleetCli(emptyRoot, true));
      assert.equal(emptyJson.jobs, 0);
      assert.match(emptyJson.hint, /No fleet samples/);
      assert.ok(emptyJson.trend.every((r: { status: string }) => r.status === 'gap'));

      // Failure is not a success: corrupt ledger stays unmeasured with unavailable reason
      const corruptDir = join(ctx.universeRoot, 'corrupt-root', 'loop-agents', 'fleet-conductor');
      mkdirSync(corruptDir, { recursive: true });
      writeFileSync(join(corruptDir, 'ledger.json'), '{bad json');
      const corruptJson = JSON.parse(await invokeFleetCli(join(ctx.universeRoot, 'corrupt-root'), true));
      assert.equal(corruptJson.jobs, 0);
      assert.equal(corruptJson.usableOutputs, null);
      assert.match(corruptJson.unavailable, /unreadable/i);

      ctx.recorder.event('fleet.promise.kept', k);
      return { ok: true };
    },
  },
];
