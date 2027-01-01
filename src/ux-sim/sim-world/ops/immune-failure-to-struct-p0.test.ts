import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { failures, promoteRepeatFailures, recordFailure } from '../../../kit/failure-inbox/index.js';
import { opsNumber } from '../../../kit/ops-values/reader.js';
import type { ChecklistAddInput } from '../../../release-loop/checklist.js';
import { runSimWorlds } from '../kernel.js';

test('ops repeat failure scene and its expectation are green', async () => {

  const root = mkdtempSync(join(tmpdir(), 'immune-ops-world-'));
  try {
    const result = await runSimWorlds({ worldId: 'ops', only: 'IMMUNE-FAILURE-TO-STRUCT-P0',
      engine: 'legacy', seed: 1, stateRoot: root, runId: 'repeat-ops', isolate: 'inline', expectBaseFile: null });
    if (!result.ok) console.error(JSON.stringify(result.scenarios));
    expect(result.ok).toBe(true);
    expect(result.scenarios).toHaveLength(1);
    expect(result.scenarios[0]).toMatchObject({ actual: 'pass', verdict: 'pass' });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

for (const seed of [2, 3]) test(`ops repeat failure scene is green for seed ${seed}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'immune-ops-world-'));
  try {
    const result = await runSimWorlds({ worldId: 'ops', only: 'IMMUNE-FAILURE-TO-STRUCT-P0',
      engine: 'legacy', seed, stateRoot: root, runId: `repeat-ops-${seed}`, isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios).toHaveLength(1);
    expect(result.scenarios[0]).toMatchObject({ actual: 'pass', verdict: 'pass' });
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('a failed structural registration is recorded and later retries without aborting promotion', () => {
  const root = mkdtempSync(join(tmpdir(), 'immune-register-retry-'));
  const prior = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
  const state = process.env.ELANOUS_STATE_DIR, stateSource = process.env.ELANOUS_STATE_DIR_SOURCE;
  try {
    process.env.ELANOUS_STATE_DIR = root;
    process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
    setElanousConfigDir(root, 'programmatic');
    const min = opsNumber('failure-inbox.yaml#repeat_structural_min', root);
    const hit = (line: string) => {
      let id = '';
      for (let n = 0; n < min; n++) id = recordFailure(line, { kind: 'test', ref: line }, root, n + 1);
      return id;
    };
    const bad = hit('direct registration failure');
    const good = hit('direct second repeated failure');
    const registered = new Map<string, ChecklistAddInput>();
    const register = (_version: string, cell: ChecklistAddInput) => {
      if (cell.id === 'FAIL-STRUCT-' + bad) throw new Error('register unavailable');
      registered.set(cell.id, cell);
    };
    const first = promoteRepeatFailures(root, 200, register);
    expect(first).toEqual(['FAIL-STRUCT-' + good]);
    expect(failures(root).find(row => row.id === bad)?.error).toContain('register unavailable');
    expect(failures(root).find(row => row.id === bad)?.structCell).toBeUndefined();
    expect(registered.get('FAIL-STRUCT-' + good)?.priority).toBe('P0');
  } finally {
    if (state === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = state;
    if (stateSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE; else process.env.ELANOUS_STATE_DIR_SOURCE = stateSource;
    resetElanousConfigDir();
    if (prior) setElanousConfigDir(prior, source);
    rmSync(root, { recursive: true, force: true });
  }
});
