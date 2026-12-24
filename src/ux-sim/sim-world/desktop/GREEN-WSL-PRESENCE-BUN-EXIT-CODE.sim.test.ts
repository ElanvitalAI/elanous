import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'bun:test';
import { simWorldScenarios } from './GREEN-WSL-PRESENCE-BUN-EXIT-CODE.js';

test('unreadable Windows services remain unknown', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'green-wsl-'));
  try { await simWorldScenarios[0]!.run({ universeRoot } as never); }
  finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
