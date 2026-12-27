import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const root = join(import.meta.dir, '..', '..', 'worlds');
test('invalid mirror recovery and no-repair control run in both engines', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mirror-recovery-proof-'));
  try {
    const result = await runSimWorldPackInProcess({ world: 'supervisors', packRoot: root,
      only: 'GOAL-FAIL-STRUCT-5D759BA6EBC5EF6EAB8B-268-PROOF', seed: 1, engine: 'both',
      expectFile: join(root, 'expect/supervisors/goal-fail-struct-5d759ba6ebc5ef6eab8b-268-proof.json'),
      expectBaseFile: null, runDir: dir });
    expect(result.rows.map(r => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
    for (const row of result.rows) {
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8');
      expect(events).toContain('mirror-recovery-control');
      expect(events).toContain('supervisors.mirror-recovery-proof');
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 240_000);
