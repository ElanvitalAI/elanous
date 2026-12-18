import { expect, test } from 'bun:test';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { runVersionDirSwap, simWorldScenarios } from './LAND-RUN-NO-RESULT-VERSION-DIR-SWAP.js';

for (const scenario of simWorldScenarios) {
  test(scenario.title, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'version-dir-swap-scene-'));
    try {
      const context = { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
      expect(await scenario.run(context)).toEqual({ ok: true });
    } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  }, 240_000);
}

test('mutation: an installer that rewrites the installed folder in place turns the scene red', async () => {
  const root = mkdtempSync(join(tmpdir(), 'version-dir-swap-mutant-'));
  try {
    const mutant = join(root, 'install.sh');
    copyFileSync(join(import.meta.dir, '../../../../scripts/install.sh'), mutant);
    const source = readFileSync(mutant, 'utf8');
    const guard = 'if [ -f "$VERSION_DIR/node_modules/elanous/package.json" ]; then';
    expect(source).toContain(guard);
    writeFileSync(mutant, source.replace(guard, 'if false; then'));
    const r = await runVersionDirSwap(join(root, 'u'), mutant);
    expect(r.ok).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 240_000);
