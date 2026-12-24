import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './UNDO-RECORD-ANSWERS-THE-ROW.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';

const originalEnv = { ...process.env };
const originalConfig = getElanousConfigDirOverride(), originalConfigSource = getElanousConfigDirOverrideSource();
afterEach(() => { process.env = { ...originalEnv }; if (originalConfig) setElanousConfigDir(originalConfig, originalConfigSource); else resetElanousConfigDir(); });
function isolate(root: string) { process.env.ELANOUS_STATE_DIR = root; process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit'; setElanousConfigDir(root); }

test('sealed undo records answer the shipped judge round', async () => {
  const root = mkdtempSync(join(tmpdir(), 'undo-row-test-'));
  try {
    isolate(root);
    const result = await simWorldScenarios[0]!.run({ universeRoot: root, recorder: { event() {} } } as never);
    if (!result.ok) console.error(result.diff);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000); // source: #54762
