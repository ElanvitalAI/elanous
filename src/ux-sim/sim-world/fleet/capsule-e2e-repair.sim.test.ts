import { test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runChain, sceneCases } from './capsule-e2e-chain.js';

for (const name of sceneCases(true)) test(name + ' capsule through placement and harvest', async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()),'chain-'));
  try { await runChain(root, console.info, name); } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);
