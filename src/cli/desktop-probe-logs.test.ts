import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LogStore } from '../mss/logging/log-store.js';
import { recordDesktopProbeLogs } from './desktop-probe-logs.js';

test('probe log import is idempotent, isolated and redacts secrets', () => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-probe-logs-'));
  const before = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = root;
  try {
    const result = { layout: [], screenshot: 'cG5n', console: ['password=hunter2xyz'], ipc: ['channel'], main: ['warning'], eventIds: { console: ['session:1'], ipc: ['session:2'], main: ['session:3'] } };
    recordDesktopProbeLogs(result);
    recordDesktopProbeLogs(result);
    const store = LogStore.openReadOnly(join(root, 'logs', 'logs.db'));
    try {
      const rows = store.recent().filter(row => row.surface === 'desktop');
      expect(rows).toHaveLength(3);
      expect(rows.map(row => row.event)).toContain('password=***');
      expect(rows.map(row => row.event)).not.toContain('password=hunter2xyz');
    } finally { store.close(); }
  } finally {
    if (before === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = before;
    rmSync(root, { recursive: true, force: true });
  }
});
