import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildUserConfig, findRetiredConfigKeysInFile, saveUserConfig } from '../user-config.js';
import type { LogsConfig } from './types.js';

test('legacy log retention is retired while the log instance name survives load and save', () => {
  const dir = mkdtempSync(join(tmpdir(), 'log-retention-defaults-'));
  const path = join(dir, 'config.json');
  const expected: LogsConfig = { instanceName: 'test:retention' };
  try {
    const disabled = 0;
    writeFileSync(path, JSON.stringify({
      logs: { ...expected, retention: { maxAgeDays: disabled, maxDbMb: disabled, minRetainHours: disabled } },
    }));
    const config = buildUserConfig(path);
    expect(config.logs).toEqual(expected);
    expect(findRetiredConfigKeysInFile(path).map(({ path }) => path).sort()).toEqual([
      'logs.retention.maxAgeDays',
      'logs.retention.maxDbMb',
      'logs.retention.minRetainHours',
    ]);
    saveUserConfig(config, path);
    expect(JSON.parse(readFileSync(path, 'utf8')).logs).toEqual(expected);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
