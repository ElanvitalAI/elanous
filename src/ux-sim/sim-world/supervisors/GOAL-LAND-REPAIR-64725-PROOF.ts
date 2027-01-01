import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runOfficeRollout } from '../../../platform/office-rollout.js';
import { exerciseOfficeRollout, rolloutFixture } from './GOAL-OFFICE-ELANOUS-ROLLOUT-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export async function exerciseRepair64725() {
  await exerciseOfficeRollout('shipped-ports');
  const { root, targets, plan } = rolloutFixture(1);
  const shell = join(root, 'powershell');
  const fetchBefore = globalThis.fetch;
  try {
    writeFileSync(shell, `#!/bin/sh\nif [ -f '${root}/first' ]; then\n  cat > '${root}/second'\n  echo '{"status":"installed","reason":"installed"}'\nelse\n  cat > '${root}/first'\n  echo '{"status":"failed","reason":"doctor-failed"}'\nfi\n`, { mode: 0o700 });
    globalThis.fetch = (async () => new Response(`version: ${plan.version}\nfiles:\n  - url: setup.exe\n    sha512: ${'A'.repeat(86)}==\n`)) as unknown as typeof fetch;
    const system = { platform: 'win32', shell: () => shell };
    const first = await runOfficeRollout({ root, system });
    assert.equal(first.rows[0]?.reason, 'doctor-failed');
    assert.equal(first.rows[0]?.status, 'failed');
    const second = await runOfficeRollout({ root, system, retry: true });
    assert.equal(second.rows[0]?.reason, 'skydive-check-required');
    assert.equal(second.rows[0]?.status, 'needs-human');
    const initialRequest = JSON.parse(readFileSync(join(root, 'first'), 'utf8'));
    const retryRequest = JSON.parse(readFileSync(join(root, 'second'), 'utf8'));
    assert.equal(initialRequest.target.id, targets[0]?.id);
    assert.equal(initialRequest.stage, 'install');
    assert.equal(retryRequest.target.id, targets[0]?.id);
    assert.equal(retryRequest.stage, 'doctor');
    assert.equal(retryRequest.artifact, undefined);
    const persisted = JSON.parse(readFileSync(join(root, 'office-rollout', 'receipt.json'), 'utf8'));
    assert.deepEqual(persisted, second);
  } finally {
    globalThis.fetch = fetchBefore;
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64725-PROOF',
  title: 'The office rollout retries doctor after the combined initial invocation',
  async run() { await exerciseRepair64725(); return { ok: true }; },
}];
