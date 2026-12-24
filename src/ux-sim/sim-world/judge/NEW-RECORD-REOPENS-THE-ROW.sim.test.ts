import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './NEW-RECORD-REOPENS-THE-ROW.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';

const originalEnv = { ...process.env };
const config = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
afterEach(() => { process.env = { ...originalEnv }; if (config) setElanousConfigDir(config, source); else resetElanousConfigDir(); });
test('a sealed record reopens its refused row through the shipped judge', async () => {
  const root = mkdtempSync(join(tmpdir(), 'reopen-test-'));
  try {
    process.env.ELANOUS_STATE_DIR = root; process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit'; setElanousConfigDir(root);
    const result = await simWorldScenarios[0]!.run({ universeRoot: root, recorder: { event() {} } } as never);
    if (!result.ok) console.error(result.diff);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000); // source: #54762
