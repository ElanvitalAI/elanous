import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { simWorldScenarios } from './GOAL-RELEASE-NEXT-SCHEDULE-ON-FLIP-PROOF.js';

const packRoot = resolve(import.meta.dir, '../../worlds');
for (const scene of simWorldScenarios) test(scene.title, async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'release-flip-'));
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot, only: scene.id, seed: 1, engine: 'both', runDir,
      expectFile: join(packRoot, 'expect/supervisors/GOAL-RELEASE-NEXT-SCHEDULE-ON-FLIP-PROOF.json'), expectBaseFile: null,
    });
    expect(rows.filter(r => r.actual !== 'pass').map(r => r.diffFirstLine)).toEqual([]);
    expect(rows.map(r => r.verdict)).toEqual(['pass', 'pass']);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 30000);
