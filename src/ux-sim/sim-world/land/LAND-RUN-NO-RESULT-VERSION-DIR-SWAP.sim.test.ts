import { expect, test } from 'bun:test';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { liveDeskStore, loadJobKinds, runJobOnce } from '../../../kit/gate-desk/live.js';
import { submit } from '../../../kit/gate-desk/index.js';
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

test('an intact install with a crashing finisher is not replayed', () => {
  const root = mkdtempSync(join(tmpdir(), 'finisher-intact-'));
  try {
    const bin = join(root, 'versions/A/node_modules/elanous/bin/elanous.mjs');
    mkdirSync(dirname(bin), { recursive: true });
    writeFileSync(bin, 'process.exit(1);');
    const store = liveDeskStore(root);
    const { job } = submit(store, loadJobKinds(), { kind: 'land-finisher', by: 'sim', params: { batch: 'intact' } }, Date.now());
    store.write({ ...job, status: 'running', host: 'sim' });
    expect(runJobOnce(root, job.key, Date.now, { landBin: bin })).toMatchObject({
      status: 'failed', attempt: 1, result: { why: 'No finisher receipt (exit 1)' },
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
