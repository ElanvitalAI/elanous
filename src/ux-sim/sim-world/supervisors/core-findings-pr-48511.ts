// CORE-FINDINGS-PR-48511 — A failed or empty outbox fetch is not success and is not deleted
// Drives placeSelfReview (the shipped placement door) against a fake ssh device. The remote review
// has already posted its verdict; only the outbox fetch fails or comes back empty.
import { strict as assert } from 'node:assert';
import { EX_TEMPFAIL, loadReviewPlacementPolicy, placeSelfReview, type PlacementHost, type PlacementRunDeps } from '../../../agent-substrate/review-placement.js';
import type { SimWorldScenario } from '../types.js';

const HOST = 'minim5';
const PR = '48511';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CORE-FINDINGS-PR-48511',
  title: 'A failed or empty outbox fetch is not success and is not deleted',
  async run(ctx) {
    const hosts: PlacementHost[] = [{ host: HOST, cap: 8, load1: 1, ncpu: 10 }];
    const policy = { ...loadReviewPlacementPolicy(), localSlots: {}, waitMaxMin: 0 };
    async function place(fetch: 'empty' | 'failed' | 'ok') {
      const calls: string[] = [];
      const events: string[] = [];
      let merged = 0;
      const deps: PlacementRunDeps = {
        hosts: () => ({ localCap: 0, hosts }),
        place: ({ candidates }) => candidates.map(c => c.host),
        ssh: (_host, command) => {
          calls.push(command);
          const outbox = command.includes('review-outbox') && command.includes('tar -cf -');
          if (outbox && fetch === 'failed') return { rc: 1, stdout: Buffer.alloc(0) };
          if (outbox && fetch === 'empty') return { rc: 0, stdout: Buffer.alloc(0) };
          if (outbox) return { rc: 0, stdout: Buffer.from('outbox-bytes') };
          return { rc: 0, stdout: Buffer.alloc(0) };
        },
        localFiles: () => null, takeFiles: () => {}, overCapAllow: () => null, seedOutbox: () => null,
        mergeOutbox: async () => { merged += 1; return { appended: { 'stage-ledger/review.jsonl': 1 }, jud: [] }; },
        callId: () => 'c-48511', sleep: async () => false, now: () => 0,
        log: (event) => { events.push(event); },
      };
      const code = await placeSelfReview({
        localHost: 'mshq', reviewArgv: [PR, '--json'], prArgs: [PR], env: process.env, policy,
      }, deps);
      return { code, calls, events, merged };
    }
    const empty = await place('empty');
    assert.equal(empty.code, EX_TEMPFAIL, 'empty outbox fetch must not be success');
    assert.equal(empty.merged, 0, 'empty outbox fetch must not merge');
    assert.equal(empty.calls.some(c => c.startsWith('rm -rf ')), false, 'empty outbox fetch must not delete the outbox');
    assert.ok(empty.events.includes('outbox-retained'), empty.events.join(','));
    const failed = await place('failed');
    assert.equal(failed.code, EX_TEMPFAIL, 'failed outbox fetch must not be success');
    assert.equal(failed.merged, 0, 'failed outbox fetch must not merge');
    assert.equal(failed.calls.some(c => c.startsWith('rm -rf ')), false, 'failed outbox fetch must not delete the outbox');
    assert.ok(failed.events.includes('outbox-retained'), failed.events.join(','));
    const ok = await place('ok');
    assert.equal(ok.code, 0, 'a fetched outbox still completes');
    assert.equal(ok.merged, 1, 'a fetched outbox is merged');
    const fetchAt = ok.calls.findIndex(c => c.includes('review-outbox') && c.includes('tar -cf -'));
    const deleteAt = ok.calls.findIndex(c => c.startsWith('rm -rf '));
    assert.ok(fetchAt >= 0 && deleteAt > fetchAt, 'delete happens only after the fetch');
    ctx.recorder.event('review.outbox.fetch', { empty: empty.code, failed: failed.code, ok: ok.code });
    return { ok: true };
  },
}];
