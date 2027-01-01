import assert from 'node:assert/strict';
import { runUnionDocument } from '../../../kit/union-spec/document.js';
import { togetherCardFromResult } from '../../../../apps/pwa/src/lib/together-card.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64313-PROOF',
  title: 'Stopped work preserves answers alongside the credit stop and card round',
  async run(ctx) {
    try {
      const document = JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'repair-proof' }, spec: {
        goal: 'Do both', bodies: { a: { needs: { verbs: ['make'] } } },
        topology: { pattern: 'sequential', stages: [{ name: 'first', body: 'a' }, { name: 'second', body: 'a' }] }, failure: { retry: 0 },
      } });
      for (const cause of ['person', 'credit'] as const) {
        const controller = new AbortController();
        let calls = 0;
        const progress: unknown[] = [];
        const running = runUnionDocument(document, { now: Date.now, signal: controller.signal, record() {},
          creditNotice: async () => 'No credit remains.', onSoFar(words) { progress.push(words); },
          async launch() {
            if (++calls === 1) return { ok: true, output: 'First answer' };
            if (cause === 'credit') throw new Error('insufficient credits');
            controller.abort(); return new Promise(() => {});
          },
        });
        const result = await Promise.race([running, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Stopped run did not return')), 250))]); // 출처: #64313 unresponsive member stop proof
        assert.equal(result.record.endReason, 'cancelled');
        assert.equal(calls, 2);
        assert.deepEqual(result.record.soFar, [{ member: 'first', text: 'First answer' }]);
        assert.deepEqual(progress, [[{ member: 'first', text: 'First answer' }]]);
        assert.ok(result.final?.answer.includes('First answer'));
        if (cause === 'credit') {
          assert.equal(result.record.stoppedBy, 'road-ended');
          assert.equal(result.record.creditNotice, 'No credit remains.');
          assert.ok(result.final?.answer.includes('No credit remains.'));
        } else {
          assert.deepEqual(result.final?.open, ['The run was cancelled before completion.']);
        }
      }
      assert.deepEqual(togetherCardFromResult('work_together', { together: { answer: 'Stopped', open: 'Not checked', members: [], stopped: true, round: 3 } }),
        { answer: 'Stopped', open: 'Not checked', members: [], running: false, stopped: true, round: 3 });
      ctx.recorder.event('repair-64313', { person: 'cancelled', credit: 'road-ended', card: 'stopped-with-round' });
      return { ok: true as const };
    } catch (error) { return simWorldFailure(`Repair 64313: ${String(error)}`, 'Stopped work and credit handling must both survive.'); }
  },
}];
