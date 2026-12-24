import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const packRoot = resolve(import.meta.dir, '../../worlds');
const id = 'GOAL-RTCU-TELEGRAM-RESULT-CARD-PROOF';
test('synthetic completion -> one Telegram result card across five seeds on both SimKit engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'rtcu-telegram-proof-'));
  try {
    for (const seed of [1, 2, 3, 4, 5]) {
      const out = await runSimWorldPackInProcess({ world: 'supervisors', packRoot,
        only: id, seed, engine: 'both', runDir: join(runDir, String(seed)),
        expectFile: join(packRoot, 'expect/supervisors', `${id}.json`), expectBaseFile: null });
      expect(out.rows.map(row => `${row.engine}:${row.actual}:${row.verdict}`)).toEqual([
        'legacy:pass:pass', 'graph:pass:pass',
      ]);
    }
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});
