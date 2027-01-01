import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { nodeHarvest } from '../../../kit/fleet-conductor/graph-nodes.js';
import { rig } from '../fleet/spot-edge-conductor.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FAIL-STRUCT-F1B8E1E8780F6D74336D-12952-PROOF',
    title: 'Non-diagnostic reported reasons like ok do not group unrelated fleet failures',
    async run(ctx) {
      const root = ctx.universeRoot;
      const dir = join(root, 'loop-agents', 'fleet-conductor');
      const at = new Date('2026-12-28T08:00:00.000Z');
      const r = rig(dir, 'G', () => false, {
        readBatch: () => JSON.stringify({
          plan: { slots: { slots: 5 } },
          envelopes: [
            { id: 'G1', state: 'failed', reason: 'ok', body: 'subagent', summary: 'incomplete merge', reply: 'incomplete merge' },
            { id: 'G2', state: 'failed', reason: 'ok', body: 'subagent', summary: 'proof-only refusal', reply: 'proof-only refusal' },
            { id: 'G3', state: 'failed', reason: 'ok', body: 'subagent', summary: 'incomplete merge', reply: 'incomplete merge' },
            { id: 'G4', state: 'failed', reason: 'merge-conflict', body: 'subagent', summary: 'conflict alpha', reply: 'conflict alpha' },
            { id: 'G5', state: 'failed', reason: 'merge-conflict', body: 'subagent', summary: 'conflict beta', reply: 'conflict beta' },
          ],
        }),
      });
      const initial = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8'));
      const template = initial.goals.G;
      const ids = ['G1', 'G2', 'G3', 'G4', 'G5'];
      const goals = Object.fromEntries(ids.map(id => [id, { ...template, id, title: id, status: 'placed', batch: 'b1', host: r.hosts[0] }]));
      const batches = { b1: { id: 'b1', host: r.hosts[0], goals: ids, state: 'placed', at: at.toISOString(), executionPath: 'subagent' } };
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches, pregates: {} }));
      nodeHarvest(r.d(at), undefined, new Set(['b1']));

      const rows = failures(root);
      const okReasonGrouped = rows.some(row => row.signature?.startsWith('fleet:reason:["ok"'));
      const mergeCase = rows.find(row => row.signature === 'fleet:body:["incomplete merge","unclassified","subagent"]');
      const proofCase = rows.find(row => row.signature === 'fleet:body:["proof-only refusal","unclassified","subagent"]');
      const conflictCase = rows.find(row => row.signature === 'fleet:reason:["merge-conflict","unclassified","subagent"]');
      ctx.recorder.event('harvest-signatures', {
        okReasonGrouped,
        signatures: rows.map(row => ({ signature: row.signature, count: row.count })),
      });
      if (okReasonGrouped) {
        return simWorldFailure('Unrelated failed outcomes with reason "ok" were grouped under fleet:reason:["ok",...]');
      }
      if (!mergeCase || mergeCase.count !== 2 || !proofCase || proofCase.count !== 1) {
        return simWorldFailure(`Expected separate body-detail cases (merge=2, proof=1), got ${JSON.stringify(rows.map(row => ({ signature: row.signature, count: row.count })))}`);
      }
      if (!conflictCase || conflictCase.count !== 2) {
        return simWorldFailure(`Expected meaningful failure reason to retain fleet:reason grouping (count=2), got ${JSON.stringify(rows.map(row => ({ signature: row.signature, count: row.count })))}`);
      }
      return { ok: true };
    },
  },
];
