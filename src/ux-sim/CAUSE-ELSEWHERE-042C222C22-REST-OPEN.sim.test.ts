import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './sim-world/supervisors/cause-elsewhere-042c222c22-rest-open.js';
import { runSimWorlds } from './sim-world/kernel.js';

const id = 'CAUSE-ELSEWHERE-042C222C22-REST-OPEN';

test('cause-elsewhere proof runs the real supervisor scene on both engines', async () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([id]);
  const root = mkdtempSync(join(tmpdir(), 'cause-elsewhere-042c222c22-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'cause-elsewhere-042c222c22', worldId: 'supervisors', only: id,
      seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.ok).toBe(true);
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000); // source: #65178
