import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetEffectiveInstanceRoot } from '../instance/resolve.js';
import { runFedKpiCli } from './fed-cli.js';

test('real fed kpi emits capsule output in JSON and text from a synthetic ledger', async () => {
  const root = mkdtempSync(join(tmpdir(), 'capsule-cli-'));
  const oldDir = process.env.ELANOUS_STATE_DIR, oldSource = process.env.ELANOUS_STATE_DIR_SOURCE;
  process.env.ELANOUS_STATE_DIR = root; process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit'; resetEffectiveInstanceRoot();
  try {
    const dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ batches: { b: {
      at: '2026-12-20T11:10:00.000Z', finishedAt: '2026-12-20T11:30:00.000Z', executionPath: 'subagent',
      outcomes: [{ goal: 'g', class: 'pr', body: 'subagent', level: 'L1', wallMin: 60, peakRssMb: 512, diskMb: 256 }],
    } } }));
    const out: string[] = [];
    const deps = { now: () => new Date('2026-12-20T12:00:00.000Z'), observeIdle: async () => null, print: (s: string) => out.push(s) };
    expect(await runFedKpiCli({ window: '1h', json: true }, deps)).toBe(0);
    expect(JSON.parse(out.pop()!).capsuleOutput.total).toEqual({ rows: 1, usableOutputs: 1, memoryGbHours: 0.5, diskGbHours: 0.25, outputPerMemoryGbHour: 2, outputPerDiskGbHour: 4 });
    expect(await runFedKpiCli({ window: '1h' }, deps)).toBe(0);
    expect(out.pop()).toContain('Usable output per GB·h: mem=2 (1/0.5) · disk=4 (1/0.25)');
  } finally {
    if (oldDir === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldDir;
    if (oldSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE; else process.env.ELANOUS_STATE_DIR_SOURCE = oldSource;
    resetEffectiveInstanceRoot(); rmSync(root, { recursive: true, force: true });
  }
});
