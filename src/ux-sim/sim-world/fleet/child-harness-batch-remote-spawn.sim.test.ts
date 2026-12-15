// CHILD-HARNESS-BATCH-REMOTE-SPAWN-4-3 — the fleet pack's remote-spawn scenes through the sim-world kernel, seeds 1-5:
// L1 remote CHILD_RESULT · L2 unreachable-host fallback · lease-expiry redispatch · oversized receipt as an HQ artifact (-6).
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const packRoot = resolve(import.meta.dir, '../../worlds');
const expectFile = join(packRoot, 'expect/fleet/child-harness-batch-remote-spawn.json');
const prefix = 'CHILD-HARNESS-BATCH-REMOTE-SPAWN';
const ids = [prefix, `${prefix}-3`, `${prefix}-4`, `${prefix}-6`];

function eventsOf(dir: string, kind: string): unknown[] {
  return readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { kind: string; data: unknown })
    .filter((e) => e.kind === kind).map((e) => e.data);
}

test('remote-spawn scenes stay green on both engines for seeds 1-5 and record the four placed-batch outcomes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'remote-spawn-scene-'));
  try {
    const dirs = new Map<string, string>();
    for (const id of ids) for (const seed of [1, 2, 3, 4, 5]) {
      const result = await runSimWorldPackInProcess({ world: 'fleet', only: id, seed, engine: 'both', packRoot, expectFile,
        expectBaseFile: null, runDir: join(root, `${id}-${seed}`) });
      expect([id, seed, result.rows.map((row) => [row.engine, row.actual, row.verdict, row.diffFirstLine].filter(Boolean).join(':')).sort()])
        .toEqual([id, seed, ['graph:pass:pass', 'legacy:pass:pass']]);
      if (seed === 1) dirs.set(id, result.rows.find((row) => row.engine === 'legacy')!.dir);
    }
    const full = ['claim:CELL-4', 'probe:worker-a', 'run:worker-a', 'release:CELL-4'];
    expect(eventsOf(dirs.get(`${prefix}-4`)!, 'fleet.remote-batch-cases')).toEqual([{ observed: [
      { case: 'child-result', calls: full, waits: [], state: 'done', pr: 41, outputPr: 'example/project#41', artifact: false },
      { case: 'unreachable', calls: ['claim:CELL-4', 'probe:worker-a', 'probe:worker-b', 'run:worker-b', 'release:CELL-4'], waits: [], state: 'done', pr: 41, outputPr: 'example/project#41', artifact: false },
      { case: 'lease-expiry', calls: ['claim:CELL-4', 'probe:worker-a', 'run:worker-a', 'probe:worker-b', 'run:worker-b', 'release:CELL-4'], waits: [90000], state: 'done', pr: 41, outputPr: 'example/project#41', artifact: false },
      { case: 'artifact', calls: full, waits: [], state: 'done', pr: 41, outputPr: 'example/project#41', artifact: true },
    ] }]);
    const [artifact] = eventsOf(dirs.get(`${prefix}-6`)!, 'fleet.remote-batch-artifact') as Array<Record<string, unknown>>;
    const observed: unknown = { ...artifact, receiptBytes: (artifact!.receiptBytes as number) > 16777216 };
    expect(observed).toEqual({
      inlineLimit: 16777216, receiptBytes: true, calls: full, state: 'done', outputPr: 'example/project#41', underRoot: true,
      modes: [0o600, 0o700], byteExact: true, receiptTail: 'x\nCHILD_RESULT CELL-4 pr=41 head=abcdef012345',
      summary: [2, true, 'CHILD_RESULT CELL-4 pr=41 head=abcdef012345'],
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
