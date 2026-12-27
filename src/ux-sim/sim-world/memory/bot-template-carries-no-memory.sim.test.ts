import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const packRoot = resolve(import.meta.dir, '../../worlds');
for (const seed of [1, 2]) test(`bot template scene seed ${seed} on both engines`, async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'bot-template-scene-'));
  try {
    const out = await runSimWorldPackInProcess({ world: 'memory', packRoot, only: 'BOT-TEMPLATE-CARRIES-NO-MEMORY', seed, engine: 'both', expectFile: join(packRoot, 'expect/memory/bot-template-carries-no-memory.json'), expectBaseFile: null, runDir });
    expect(out.rows.map(r => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});
