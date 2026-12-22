import { expect, test } from 'bun:test';
import { runSimWorlds } from '../kernel.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { failures, recordFailure } from '../../../kit/failure-inbox/index.js';
import { immuneClassificationProof } from './GOAL-IMMUNE-OTHER-FAILURE-CLASSIFY-PROOF.js';

test('synthetic inbox failures reduce other from 8/8 to 1/8 and reuse HEAL routing', async () => {
  expect(await immuneClassificationProof()).toEqual({ total: 8, other: 1, routed: true, unknownPreserved: true });
});

test('intake preserves explicit kinds, ambiguity, unknown targets and deduplication', () => {
  const root = mkdtempSync(join(tmpdir(), 'immune-kind-edges-'));
  try {
    const kind = (line: string, report: Parameters<typeof recordFailure>[1]) => {
      const id = recordFailure(line, report, root, 1);
      return failures(root).find(row => row.id === id)!.kind;
    };
    expect(kind('ENOSPC in test fixture', { kind: 'test', ref: 'sim-test' })).toBe('test');
    expect(kind('ENOSPC and EHOSTUNREACH', { ref: 'sim-target' })).toBe('other');
    expect(kind('ENOSPC', {})).toBe('other');
    expect(kind('generic timeout', { ref: 'sim-target' })).toBe('other');
    expect(kind('unknown\nENOSPC', { ref: 'sim-target', evidence: 'ENOSPC' })).toBe('other');
    const inferred = recordFailure('ENOSPC', { ref: 'sim-target' }, root, 1);
    const explicit = recordFailure('ENOSPC', { ref: 'sim-target', kind: 'disk' }, root, 2);
    expect(explicit).toBe(inferred);
    expect(failures(root).find(row => row.id === inferred)?.count).toBe(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('registered immune proof scene and its expectation are green', async () => {
  const root = mkdtempSync(join(tmpdir(), 'immune-world-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: 'GOAL-IMMUNE-OTHER-FAILURE-CLASSIFY-PROOF',
      engine: 'legacy', seed: 1, stateRoot: root, runId: 'immune-proof', isolate: 'inline', expectBaseFile: null });
    expect(result.ok).toBe(true);
    expect(result.scenarios).toHaveLength(1);
    expect(result.scenarios[0]).toMatchObject({ actual: 'pass', verdict: 'pass' });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
