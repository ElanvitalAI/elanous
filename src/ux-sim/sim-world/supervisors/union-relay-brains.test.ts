import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import { simWorldScenarios } from './union-relay-brains.js';

test('union members think over the HQ relay', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'union-relay-'));
  try {
    for (const scene of simWorldScenarios) {
      const result = await runSimKit({ ref: `supervisors/${scene.id}`, seeds: [1], engine: 'graph', isolate: 'inline', parent,
        publish: () => null, sourceHead: null, isolationDeps: { lockParent: parent, portFree: async () => true } });
      expect(result.receipt.verdict, result.receipt.runs.map(r => readFileSync(r.summaryPath, 'utf8')).join('\n')).toBe('green');
    }
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 180_000);
