// PROMISE-KEPT-SUBAGENT-KPI-OUTPUT-PER-GBH — fed kpi attributes usable outputs to capsule rows by level and body
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runFedKpiCli } from '../../../fed-state/fed-cli.js';
import { resetEffectiveInstanceRoot } from '../../../instance/resolve.js';
import type { SimWorldScenario } from '../types.js';

const HOUR_MS = 3_600_000;
const NOW_MS = Date.parse('2026-12-20T12:00:00.000Z');

async function runKpi(
  root: string,
  ledgerRows: readonly Record<string, unknown>[],
  factRows: readonly Record<string, unknown>[],
): Promise<{ json: Record<string, unknown>; text: string; outputLine: string }> {
  mkdirSync(join(root, 'capsule-ws'), { recursive: true });
  mkdirSync(join(root, 'fed-state'), { recursive: true });
  writeFileSync(
    join(root, 'capsule-ws', 'ledger.jsonl'),
    ledgerRows.length ? `${ledgerRows.map(r => JSON.stringify(r)).join('\n')}\n` : '',
  );
  writeFileSync(
    join(root, 'fed-state', 'facts.jsonl'),
    factRows.length ? `${factRows.map(r => JSON.stringify(r)).join('\n')}\n` : '',
  );

  const prevDir = process.env.ELANOUS_STATE_DIR;
  const prevSource = process.env.ELANOUS_STATE_DIR_SOURCE;
  process.env.ELANOUS_STATE_DIR = root;
  process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
  resetEffectiveInstanceRoot();
  try {
    const out: string[] = [];
    const deps = {
      now: () => new Date(NOW_MS),
      observeIdle: async () => null,
      print: (s: string) => { out.push(s); },
    };
    assert.equal(await runFedKpiCli({ window: '1h', json: true }, deps), 0);
    const json = JSON.parse(out.pop()!) as Record<string, unknown>;
    assert.equal(await runFedKpiCli({ window: '1h' }, deps), 0);
    const text = out.pop()!;
    const outputLine = text.split('\n').find(l => l.startsWith('output/GB·h:')) ?? '';
    return { json, text, outputLine };
  } finally {
    if (prevDir === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = prevDir;
    if (prevSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE;
    else process.env.ELANOUS_STATE_DIR_SOURCE = prevSource;
    resetEffectiveInstanceRoot();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-SUBAGENT-KPI-OUTPUT-PER-GBH',
    title: 'fed kpi attributes usable outputs to capsule rows by level and body',
    async run(ctx) {
      const ts = new Date(NOW_MS - 60_000).toISOString();

      // 1. C1: Per-bucket attribution (each level/body reports its own matched output & rates, not a global count).
      const attributed = await runKpi(
        join(ctx.universeRoot, 'attributed'),
        [
          { id: 'c-l0', level: 'L0', body: 'subagent', startedAt: NOW_MS - HOUR_MS, endedAt: NOW_MS, memoryGb: 0.5, diskGb: 0.25 },
          { id: 'c-l2b', level: 'L2b', body: 'subagent', startedAt: NOW_MS - HOUR_MS, endedAt: NOW_MS, memoryGb: 1, diskGb: 0.5 },
          { id: 'c-l3', level: 'L3', body: 'child-harness', startedAt: NOW_MS - HOUR_MS, endedAt: NOW_MS, memoryGb: 2, diskGb: 1 },
        ],
        [
          { ts, type: 'land', state: 'green', capsuleId: 'c-l0' },
          { ts, type: 'receipt', state: 'green', capsuleId: 'c-l0' },
          { ts, type: 'decision', capsuleId: 'c-l3' },
          { ts, type: 'receipt', state: 'red', capsuleId: 'c-l2b' }, // non-accepted, ignored
          { ts, type: 'land', state: 'green', capsuleId: 'missing-cap' }, // unmatched -> excluded
        ],
      );
      ctx.recorder.event('fed.kpi.attributed', { line: attributed.outputLine });
      const kpi = attributed.json.outputPerGbh as {
        output: number;
        excluded: number;
        note: string | null;
        byLevelBody: Array<{ level: string; body: string; output: number; outputPerMemoryGbH: number; outputPerDiskGbH: number }>;
      };
      assert.equal(kpi.output, 3);
      assert.equal(kpi.excluded, 1);
      assert.equal(kpi.note, null);
      assert.deepEqual(
        kpi.byLevelBody.map(b => [b.level, b.body, b.output, b.outputPerMemoryGbH, b.outputPerDiskGbH]),
        [
          ['L0', 'subagent', 2, 4, 8],
          ['L2b', 'subagent', 0, 0, 0],
          ['L3', 'child-harness', 1, 0.5, 1],
        ],
      );
      assert.ok(attributed.outputLine.includes('output=3'), attributed.outputLine);
      assert.ok(attributed.outputLine.includes('excluded=1'), attributed.outputLine);
      assert.ok(attributed.outputLine.includes('L0/subagent memory 4 disk 8'), attributed.outputLine);
      assert.ok(attributed.outputLine.includes('L2b/subagent memory 0 disk 0'), attributed.outputLine);
      assert.ok(attributed.outputLine.includes('L3/child-harness memory 0.5 disk 1'), attributed.outputLine);

      // 2. Window without usable output shows 0 rates and "no output in window".
      const noOutput = await runKpi(
        join(ctx.universeRoot, 'no-output'),
        [{ id: 'c-l1', level: 'L1', body: 'subagent', startedAt: NOW_MS - HOUR_MS, endedAt: NOW_MS, memoryGb: 0.5, diskGb: 0.5 }],
        [],
      );
      ctx.recorder.event('fed.kpi.no-output', { line: noOutput.outputLine });
      assert.ok(noOutput.outputLine.includes('output=0'), noOutput.outputLine);
      assert.ok(noOutput.outputLine.includes('note: no output in window'), noOutput.outputLine);

      // 3. Outputs without matching capsule rows are excluded and distinguished from no output.
      const missingCapsule = await runKpi(
        join(ctx.universeRoot, 'missing-capsule'),
        [],
        [{ ts, type: 'land', state: 'green', capsuleId: 'no-row' }],
      );
      ctx.recorder.event('fed.kpi.missing-capsule', { line: missingCapsule.outputLine });
      assert.ok(missingCapsule.outputLine.includes('output=0'), missingCapsule.outputLine);
      assert.ok(missingCapsule.outputLine.includes('excluded=1'), missingCapsule.outputLine);
      assert.ok(missingCapsule.outputLine.includes('note: missing capsule evidence'), missingCapsule.outputLine);

      ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0 });
      return { ok: true };
    },
  },
];
