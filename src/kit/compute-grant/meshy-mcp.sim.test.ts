import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../../ux-sim/sim-world/kernel.js';

test('Codex MCP uses the seat ledger, keeps the GLB and enforces revocation', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'meshy-mcp-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../ux-sim/worlds');
    const only = 'GRANT-MESHY-IN-CODEX';
    const out = await runSimWorldPackInProcess({ world: 'supervisors', packRoot, only, seed: 1, engine: 'both',
      expectFile: join(packRoot, 'expect/supervisors', only + '.json'), expectBaseFile: null, runDir });
    expect(out.rows.map(r => r.actual === 'pass' ? r.actual : r.diffFirstLine)).toEqual(['pass', 'pass']);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});
