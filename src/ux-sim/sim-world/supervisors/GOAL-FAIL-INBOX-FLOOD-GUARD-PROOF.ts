import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { failures, recordFailure, submitFailure, FailureIntakeLimited } from '../../../kit/failure-inbox/index.js';
import { bodyCaptainsFailedPath, runBodyCaptains } from '../../../kit/immune/body-captains.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { buildWorkerCensus, loadCensusPolicy } from '../../../worker/census.js';
import { loadWorkerProfilePolicy } from '../../../worker/profile.js';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

// Real source -> real intake -> durable revisions. Process lifecycle edges: n/a (no processes launched).
// Literal expectations below are pinned to the synthetic event counts, not derived from implementation output.
const prefix = 'GOAL-FAIL-INBOX-FLOOD-GUARD-PROOF';
const variants = ['', '-RETIRED-EDGE', '-REPEAT-EDGE', '-RATE-EDGE'];
export const simWorldScenarios: readonly SimWorldScenario[] = variants.map(suffix => ({
  id: prefix + suffix, title: `Failure inbox flood guard ${suffix || '300-row backfill'}`,
  async run() {
    const root = mkdtempSync(join(tmpdir(), 'failure-flood-'));
    const now = Date.now();
    const tune = async (key: string, value: number) => {
      const result = await setOpsValue({ key: `failure-inbox.yaml#${key}`, value: String(value), by: 'OP', why: 'Synthetic flood proof' }, { stateRoot: root });
      assert.equal(result.ok, true);
    };
    try {
      if (!suffix) {
        await tune('batch_cap', 3);
        const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
        mkdirSync(dir, { recursive: true });
        const batches = Object.fromEntries(Array.from({ length: 300 }, (_, i) => {
          const id = `synthetic-${299 - i}`;
          return [id, { id, host: 'synthetic-host', goals: [], at: new Date(now - i * 1000).toISOString(), state: 'lost', executionPath: 'capsule' }];
        }));
        writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches, pregates: {} }));
        const tick = () => runBodyCaptains({ stateRoot: root, now: new Date(now), census: null });
        tick();
        // main (487ee86b59, FAILURE-INBOX-ONE-CELL-PER-CAUSE) folds batch:* refs with the same line into one row.
        assert.equal(failures(root).length, 2); // 1 summary + 1 folded cause row (count=3)
        assert.equal(failures(root).find(r => !r.summary)!.count, 3);
        assert.equal(failures(root).find(r => !r.summary)!.ref, 'batch:synthetic-0');
        assert.equal(JSON.parse(failures(root).find(r => r.summary)!.evidence!).deferred, 297);
        // each one was written down as it was handed over, not after the whole batch
        assert.equal(JSON.parse(readFileSync(bodyCaptainsFailedPath(root), 'utf8')).sent.length, 3);
        // Cut between the two files: the inbox counted the third record, the list of sent ones does not have it. It is not counted again.
        const cut = JSON.parse(readFileSync(bodyCaptainsFailedPath(root), 'utf8'));
        writeFileSync(bodyCaptainsFailedPath(root), JSON.stringify({ ...cut, sent: cut.sent.slice(0, 2) }));
        tick(); // restart-safe: no in-memory cursor; delivered evidence is in the inbox
        assert.equal(failures(root).find(r => !r.summary)!.count, 6);
        assert.equal(failures(root).filter(r => r.summary && r.closed !== undefined && !r.goalId).length, 1);
        // Every one of the 300 records is handed over once, and none waits behind the first ones.
        for (let i = 2; i < 100; i++) tick();
        const deferred = () => JSON.parse(failures(root).find(r => r.summary)!.evidence!).deferred;
        assert.equal(failures(root).find(r => !r.summary)!.count, 300);
        assert.equal(deferred(), 0);
        tick();
        const folded = failures(root).find(r => !r.summary)!;
        assert.equal(folded.count, 300);
        // The same cut while another incident carries this one: the new record is counted on the carrier, once.
        const carrier = recordFailure('A repair that covers the lost batches', { kind: 'loop', ref: 'loop:carrier', by: 'SIM' }, root, now);
        appendFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ ...folded, status: 'closed', closed: now, proof: `merged-into ${carrier}` }) + '\n');
        writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, pregates: {}, batches: { ...batches, late: { ...batches['synthetic-0']!, id: 'late' } } }));
        const carried = () => failures(root).find(r => r.id === carrier)!.count;
        tick();
        assert.equal(carried(), 2);
        const late = JSON.parse(readFileSync(bodyCaptainsFailedPath(root), 'utf8'));
        writeFileSync(bodyCaptainsFailedPath(root), JSON.stringify({ ...late, sent: late.sent.slice(0, -1) }));
        tick();
        assert.equal(carried(), 2);
      } else if (suffix === '-RETIRED-EDGE') {
        const census = buildWorkerCensus({ hands: [], discovery: null, policy: loadWorkerProfilePolicy(), census: loadCensusPolicy(), now,
          // main (3fbb1f0451) ignores terminal `failed` worker rows; only live `stalled` bodies need captain handoff.
          registry: ['retired', 'archived', 'host-off', 'active'].map(id => ({ id, kind: 'agent', host: id === 'host-off' ? 'synthetic-gone' : 'synthetic-live', owner: 'SIM', parent: null,
            actualState: 'stalled', updatedAt: new Date(now).toISOString(), capabilitiesJson: JSON.stringify({ fleet: { driver: 'hand' } }) })) });
        recordWorldEvents([
          { event: 'world-actor', at: new Date(now).toISOString(), by: 'OP', actor: { id: 'worker:retired', kind: 'pane', mode: 'owner', declaredState: 'off', meta: { workPreserved: true } } },
          { event: 'world-actor', at: new Date(now).toISOString(), by: 'OP', actor: { id: 'worker:archived', kind: 'pane', mode: 'owner', declaredState: 'off' } },
          { event: 'world-actor', at: new Date(now).toISOString(), by: 'OP', actor: { id: 'host:synthetic-gone', kind: 'host', host: 'synthetic-gone', mode: 'owner', meta: { registryState: 'retired' } } },
        ], resourceLedgerPath(root));
        runBodyCaptains({ stateRoot: root, now: new Date(now), census });
        assert.deepEqual(failures(root).map(r => r.ref), ['worker:active']);
      } else if (suffix === '-REPEAT-EDGE') {
        await tune('submitter_cap', 1);
        for (let i = 0; i < 5; i++) await submitFailure(`Changed diagnostic ${i}`, { kind: 'loop', ref: 'synthetic-subject', by: 'SIM' }, root, now + i);
        assert.equal(failures(root).length, 1);
        assert.equal(failures(root)[0]!.count, 5);
        // Two causes named by the same reporter about the same subject stay two rows.
        await tune('submitter_cap', 9);
        for (const signature of ['disk-full', 'link-down', 'disk-full']) await submitFailure('Named cause', { kind: 'loop', ref: 'named-subject', by: 'SIM2', signature }, root, now);
        assert.deepEqual(failures(root).filter(r => r.ref === 'named-subject').map(r => [r.signature, r.count]), [['disk-full', 2], ['link-down', 1]]);
        // A different PR head must never disappear into a subject fold.
        for (const head of ['a', 'b']) await submitFailure('PR failed', { kind: 'pr', ref: '#42', head, by: head }, root, now);
        assert.equal(failures(root).filter(r => r.kind === 'pr').length, 2);
        await submitFailure('New episode', { kind: 'loop', ref: 'synthetic-subject', by: 'SIM' }, root, now + 3600005);
        assert.equal(failures(root).filter(r => r.ref === 'synthetic-subject').length, 2);
      } else {
        await tune('submitter_cap', 2); await tune('kind_cap', 3); await tune('intake_window_ms', 1000);
        const send = (ref: string, by: string, kind: 'loop' | 'other' = 'loop', at = now) => submitFailure('Failed', { ref, by, kind }, root, at);
        await send('a', 'one'); await send('b', 'one');
        await assert.rejects(send('c', 'one', 'other'), FailureIntakeLimited); // submitter across kinds
        await send('d', 'two');
        await assert.rejects(send('e', 'three'), FailureIntakeLimited); // kind across submitters
        assert.equal(failures(root).length, 3);
        await send('c', 'one', 'other', now + 1000);
        assert.equal(failures(root).length, 4); // boundary releases capacity
      }
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}));
