import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildWorkerCensus, loadCensusPolicy } from '../../../worker/census.js';
import { loadWorkerProfilePolicy, type RegistryFacts } from '../../../worker/profile.js';
import { bodyCaptainsPath, runBodyCaptains } from '../../../kit/immune/body-captains.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import type { SimWorldScenario } from '../types.js';

// setsid, double-fork, sync-busy, reaper, Windows, inherited-fd: n/a — no process lifecycle changes.
// Synthetic registry events enter the real census -> live patrol -> durable recovery intake.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-IMMUNE-BODY-ZONE-FIELD-CAPTAINS-PROOF',
  title: 'Five field captains deliver existing body verdicts to recovery',
  async run() {
    const root = mkdtempSync(join(tmpdir(), 'body-captains-'));
    const now = new Date();
    try {
      const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
      mkdirSync(dir, { recursive: true });
      const batch = { id: 'synthetic-capsule', host: 'synthetic-host', goals: ['synthetic-cell'], at: now.toISOString(), state: 'lost', executionPath: 'capsule' };
      const ledger = { goals: {}, batches: { [batch.id]: batch }, pregates: {} };
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
      const registry: RegistryFacts[] = ['ta', 'hand', 'child-harness', 'subagent'].map(driver => ({
        id: `synthetic-${driver}`, kind: 'agent', host: 'synthetic-host', owner: 'SIM', parent: null,
        actualState: 'stalled', updatedAt: now.toISOString(), capabilitiesJson: JSON.stringify({ fleet: { driver } }),
      }));
      const census = (rows = registry, sourceErrors: string[] = []) => buildWorkerCensus({
        hands: [], discovery: null, registry: rows, policy: loadWorkerProfilePolicy(), census: loadCensusPolicy(), now: +now, sourceErrors,
      });
      const tick = (c = census()) => runBodyCaptains({ stateRoot: root, now, census: c });
      const rows = tick();
      assert.deepEqual(rows.map(r => r.kind), ['capsule', 'ta-pod', 'hand-tab', 'harness-child', 'subagent']);
      assert.deepEqual(rows.map(r => [r.observed, r.failures.length, r.incomplete]), Array.from({ length: 5 }, () => [1, 1, null]));
      assert.deepEqual(JSON.parse(readFileSync(bodyCaptainsPath(root), 'utf8')), rows);
      assert.equal(failures(root).length, 5);
      assert(failures(root).every(f => f.kind === 'loop' && f.status === 'new' && f.evidence?.includes('synthetic-host')));
      tick();
      assert(failures(root).every(f => f.count === 1)); // no repeated alarms or extra CEO messages
      // Progress / successful harvest clears the observed fault; intake still requires its own proof to close.
      ledger.batches[batch.id] = { ...batch, state: 'harvested' };
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
      const healthy = tick(census(registry.map(r => ({ ...r, actualState: 'working' }))));
      assert(healthy.every(r => r.failures.length === 0));
      assert.equal(failures(root).length, 5);
      // Unreadable is not empty or healthy, and cannot generate failure treatment from stale evidence.
      writeFileSync(join(dir, 'ledger.json'), '{broken');
      const unknown = tick(census(registry, ['registry: unavailable']));
      assert(unknown.every(r => r.observed === null && r.incomplete && !r.failures.length));
      const absent = runBodyCaptains({ stateRoot: root, now, census: null });
      assert(absent.every(r => r.observed === null));
      // A repeat with changed evidence gets delivered again, using the same inbox's episode semantics.
      tick(census(registry.map(r => ({ ...r, updatedAt: new Date(+now + 1).toISOString() }))));
      assert.equal(failures(root).filter(f => f.count === 2).length, 4);
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
