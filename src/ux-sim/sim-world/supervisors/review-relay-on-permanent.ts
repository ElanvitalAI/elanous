import { appendFileSync, chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { placedReviewBrain, RELAY_REVIEW_REFUSAL, reviewBrainRequest, REVIEW_BRAIN_ENV } from '../../../agent-substrate/review-brain-placement.js';
import { livePlacementDeps, loadReviewPlacementPolicy, placeSelfReview } from '../../../agent-substrate/review-placement.js';
import { writeRelayUrl } from '../../../llm/brain-relay/serve-facts.js';
import { STATIC_LEASE_RECORD_FORMAT, writeStaticLeaseRecord } from '../../../secret/static-lease.js';
import type { SimWorldScenario } from '../types.js';

/** 출처: 12-23 06:52 KST — the codex account with a fresh week was signed in on HQ only. Reviews on the permanent servers could not reach
 *  it («own login only»), so they kept spending the two accounts that were already ahead of their pace. */
export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'REVIEW-RELAY-ON-PERMANENT',
  title: 'A permanent server with a relay key reviews over the HQ relay up to its share, then with its own sign-in',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'review-relay'), bin = join(root, 'bin'), ps = join(root, 'ps.txt');
    mkdirSync(bin, { recursive: true });
    writeFileSync(ps, ''); writeFileSync(join(bin, 'ps'), `#!/bin/sh\ncat '${ps}'\n`); chmodSync(join(bin, 'ps'), 0o755);
    const prior = { ELANOUS_STATE_DIR: process.env.ELANOUS_STATE_DIR, ELANOUS_STATE_DIR_SOURCE: process.env.ELANOUS_STATE_DIR_SOURCE, PATH: process.env.PATH };
    Object.assign(process.env, { ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', PATH: `${bin}:${prior.PATH}` });
    try {
      writeRelayUrl('http://100.64.0.1:7841');
      writeStaticLeaseRecord(root, { format: STATIC_LEASE_RECORD_FORMAT, leaseId: 'sim-relay-1', kind: 'static', id: 'brain-relay', fingerprint8: '00000000', envName: 'ELANOUS_BRAIN_RELAY_TOKEN',
        cacheName: 'brain-relay', target: 'with-key', targetType: 'host', issuedAt: new Date(Date.now() - 60_000).toISOString(),
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(), ttlMs: 3_660_000 });
      const review = async (host: string, o: { relayRefuses?: boolean; other?: string; fromHq?: boolean } = {}) => {
        let ranked = 0;
        const pr = '51000', used: string[] = [];
        const { brain, refusal } = reviewBrainRequest(Number(pr), { model: 'terra' }, { NODE_ENV: 'test' });
        if (!brain) throw new Error(refusal ?? 'no terra review request');
        await placeSelfReview({ localHost: 'origin', reviewArgv: [pr, '--json'], prArgs: [pr], env: { NODE_ENV: 'test' }, policy: { ...loadReviewPlacementPolicy(), localSlots: {} },
          brain, remoteArgv: () => [pr, '--json'], takeResults: () => {} }, {
          relayFor: livePlacementDeps(root).relayFor,
          hosts: () => ({ localCap: 0, hosts: [host, ...(o.other ? [o.other] : [])].map(h => ({ host: h, cap: 8, load1: 1, ncpu: 16 })) }),
          // the ranking turns around after the first look
          place: ({ candidates }) => { const hosts = candidates.map(c => c.host); return ranked++ ? hosts.reverse() : hosts; },
          brainChoices: () => h => ({ ok: true, role: 'review', host: h, id: 'terra-third', provider: 'codex', model: 'model-a', billing: 'subscription' as never,
            account: 'third', why: 'signed in', skipped: [], failoverLeft: 0 }),
          ssh: (h, command) => {
            if (!command.includes(' self review ')) return { rc: 0 };
            const b = placedReviewBrain({ NODE_ENV: 'test', [REVIEW_BRAIN_ENV]: /ELANOUS_REVIEW_BRAIN='([^']+)'/u.exec(command)![1] })!;
            used.push(`${o.other ? `${h} ` : ''}${b.relay ? `hq:${b.relay.backend}` : b.account}`);
            // the review keeps running: its ssh process stays in the process table
            appendFileSync(ps, `ssh -T -o BatchMode=yes ${h} ${command.replaceAll('\n', ' ')}\n`);
            return b.relay && o.relayRefuses
              ? { rc: 75, stdout: Buffer.from(JSON.stringify([{ pr, reviewed: false, refusal: RELAY_REVIEW_REFUSAL, relayCode: 'saturated' }])) }
              : { rc: 0, stdout: Buffer.from(JSON.stringify([{ pr, reviewed: true, verdict: 'pass', mustFix: [] }])) };
          },
          localFiles: () => null, takeFiles: () => {}, overCapAllow: () => null, seedOutbox: () => null, isHq: () => o.fromHq !== false,
          mergeOutbox: async () => ({ appended: {}, jud: [] }), callId: () => 'relay-permanent', sleep: async () => false, log: () => {}, now: () => Date.now(),
        });
        return used;
      };
      const seen = { first: await review('with-key'), second: await review('with-key'), third: await review('with-key'), noKey: await review('without-key'),
        refused: [] as string[], besideSpots: [] as string[], notFromHq: [] as string[] };
      writeFileSync(ps, '');
      seen.refused = await review('with-key', { relayRefuses: true, other: 'without-key' });
      // two relayed reviews of a spot: they have a cap of their own
      const spot = JSON.stringify({ reviewer: 'terra', account: 'hq-relay', relay: { backend: 'codex', url: 'http://100.64.0.1:7841' } });
      writeFileSync(ps, `ssh -T -o BatchMode=yes spot-a ELANOUS_REVIEW_PLACED=1 ELANOUS_REVIEW_BRAIN='${spot}' elanous self review 1\n`.repeat(2));
      seen.besideSpots = await review('with-key');
      writeFileSync(ps, '');
      seen.notFromHq = await review('with-key', { fromHq: false });
      ctx.recorder.event('review.relay-permanent', seen);
      const want = { first: ['hq:codex'], second: ['hq:codex'], third: ['third'], noKey: ['third'],
        refused: ['with-key hq:codex', 'with-key third'], besideSpots: ['hq:codex'], notFromHq: ['third'] };
      return JSON.stringify(seen) === JSON.stringify(want) ? { ok: true } : { ok: false, diff: JSON.stringify({ seen, want }) };
    } finally {
      for (const [k, v] of Object.entries(prior)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  },
}];
