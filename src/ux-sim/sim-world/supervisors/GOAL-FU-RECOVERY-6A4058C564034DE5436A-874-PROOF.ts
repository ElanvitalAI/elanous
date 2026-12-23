import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { bodyCaptainsPath, runBodyCaptains } from '../../../kit/immune/body-captains.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import type { SimWorldScenario } from '../types.js';

// FU-RECOVERY-6A4058C564034DE5436A-874 regression — contract edge E1: the cell is placed again
// after its first capsule failed, and the incident stays pinned.
// The 12-07 event: batch fc-202612072225-1307 refused on minih for LAND-REPAIR-40385, delivered by the
// capsule field captain as "Body capsule: refused". This scene pins the shipped semantics: one durable
// incident per refused batch (re-placement grows its count, never a second row or alarm), and a harvest
// clears the observed fault while the intake still requires its own proof to close.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-6A4058C564034DE5436A-874-PROOF',
  title: 'A refused capsule batch pins to one durable recovery incident across re-placement',
  async run() {
    const root = mkdtempSync(join(tmpdir(), 'fu-recovery-874-'));
    const now = new Date('2026-12-07T22:25:28.214Z');
    try {
      const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
      mkdirSync(dir, { recursive: true });
      const batch = { id: 'fc-202612072225-1307', host: 'minih', goals: ['LAND-REPAIR-40385'],
        at: now.toISOString(), state: 'refused', executionPath: 'capsule' };
      const writeLedger = () => writeFileSync(join(dir, 'ledger.json'),
        JSON.stringify({ goals: {}, batches: { [batch.id]: batch }, pregates: {} }));
      writeLedger();
      const tick = () => runBodyCaptains({ stateRoot: root, now, census: null });
      // First placement: the refused capsule verdict reaches the durable recovery intake exactly once.
      const first = tick();
      const capsule = first.find(r => r.kind === 'capsule')!;
      assert.equal(capsule.observed, 1);
      assert.equal(capsule.incomplete, null);
      assert.equal(capsule.failures.length, 1);
      const [incident] = failures(root);
      assert.equal(incident.kind, 'loop');
      assert.equal(incident.ref, 'batch:fc-202612072225-1307');
      assert.equal(incident.line, 'Body capsule: refused');
      assert.equal(incident.count, 1);
      assert.equal(incident.status, 'new');
      assert.ok(incident.evidence!.includes('"host":"minih"') && incident.evidence!.includes('"state":"refused"'));
      assert.equal(incident.by, capsule.owner);
      // Placed again after the first failure: pinned — same incident id, count grows, still one row.
      batch.at = new Date(+now + 60_000).toISOString();
      writeLedger();
      const again = tick();
      assert.equal(again.find(r => r.kind === 'capsule')!.failures[0], incident.id);
      const [pinned] = failures(root);
      assert.equal(pinned.id, incident.id);
      assert.equal(pinned.count, 2);
      assert.equal(pinned.status, 'new');
      assert.equal(failures(root).length, 1);
      assert.deepEqual(JSON.parse(readFileSync(bodyCaptainsPath(root), 'utf8')), again);
      // Unchanged evidence stays quiet — no repeated alarm.
      tick();
      assert.equal(failures(root).length, 1);
      assert.equal(failures(root)[0]!.count, 2);
      // A harvest clears the observed fault; the intake still requires its own proof to close.
      batch.state = 'harvested';
      writeLedger();
      const healthy = tick();
      assert.deepEqual(healthy.find(r => r.kind === 'capsule')!.failures, []);
      assert.equal(failures(root).length, 1);
      assert.equal(failures(root)[0]!.status, 'new');
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
