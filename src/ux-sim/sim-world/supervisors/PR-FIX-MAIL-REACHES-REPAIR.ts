// PR-FIX-MAIL-REACHES-REPAIR (12-23): 960 mails of one day about pull requests of ended writers went to COS, and 60 open pull requests with
// open findings had no repair. Shipped policy, real incident ledger, real mail store.
import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadAuditPolicy } from '../../../kit/landing-audit/index.js';
import { toldWithoutRepair } from '../../../kit/landing-audit/told.js';
import { reconcileIncidents, resolveOwner, coordinatorOf, type Refusal } from '../../../land-graph/refusal-incident.js';
import { loadIncidentPolicy } from '../../../land-graph/lane-order.js';
import { defaultMsgStorePath, openMsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

const T0 = Date.parse('2026-12-23T01:00:00Z');
const HOUR = 3_600_000;
const head = (pr: number) => String(pr).padStart(40, 'a');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PR-FIX-MAIL-REACHES-REPAIR-1',
  title: 'C1 · a refused PR of an ended writer reaches the owner of repairs once a day, whatever the class · a hand still gets each of its own',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'state'); mkdirSync(root, { recursive: true });
    const policy = loadIncidentPolicy(); assert.ok(policy);
    const hand = ['HAND', '07'].join('-');
    const posts: string[] = [];
    const refusal = (pr: number, cls: string, headRef: string): Refusal => {
      const owner = resolveOwner({ headRef }, policy);
      return { pr, head: head(pr), cls, title: 't', fix: 'fix', owner, coordinator: coordinatorOf(owner.seat, policy) };
    };
    const all = [...['tsc', 'conflict', 'ratchet'].map(c => refusal(1, c, 'OP/some-fix')), ...['tsc', 'conflict'].map(c => refusal(2, c, 'hand-07/x'))];
    const tick = (h: number, refusals: Refusal[]) => {
      posts.length = 0;
      reconcileIncidents({ stateRoot: root, policy, now: new Date(T0 + h * HOUR), refusals, openPrs: new Map([1, 2].map(pr => [pr, head(pr)])),
        stillBlocked: new Set([1, 2]), post: to => { posts.push(to); } });
      return posts.slice().sort();
    };
    const opened = tick(0, all);
    assert.deepEqual(opened, [hand, hand, 'RUN-DOCTOR'], `the first tick: ${opened}`);
    assert.deepEqual(tick(0.1, all), [], 'the same refusals again');
    const later = [tick(3, all), tick(6, all), tick(9, all)].flat(); // the clock runs out step by step
    assert.ok(!later.includes('OP') && !later.includes('COS'), `the last step of the clock: ${later}`);
    assert.equal(later.filter(x => x === 'RUN-DOCTOR').length, 1, `the hand's PR reaches the repair owner once: ${later}`);
    assert.deepEqual(tick(24, [refusal(1, 'pregate-red', 'OP/some-fix')]).filter(x => x === 'RUN-DOCTOR'), ['RUN-DOCTOR'], 'the next day, a new cause');
    return { ok: true };
  },
}, {
  id: 'PR-FIX-MAIL-REACHES-REPAIR-2',
  title: 'E1 · the audit names the told PRs that are open and have no repair an hour later · a ledger it cannot read is «not measured»',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'state');
    const p = loadAuditPolicy().told; assert.ok(p);
    const now = Date.now() + 2 * HOUR; // the store stamps mails with the wall clock
    const open = new Set([1, 2, 3, 5]);
    assert.equal(toldWithoutRepair(root, now, p, open), null);
    mkdirSync(join(root, 'msg'), { recursive: true });
    const mail = openMsgStore(defaultMsgStorePath(root));
    try {
      const post = (from: string, to: string, body: string, correlationId?: string) => mail.post({ from, to, body, kind: 'request', intent: 'request', needsAck: true, ...(correlationId ? { correlationId } : {}) });
      post('LAND-GRAPH', 'RUN-DOCTOR', 'refused: tsc', 'pr-1-tsc');
      post('REVIEW-ROUNDS', 'RUN-DOCTOR', `review-must-open: PR #2 head ${head(2)} review FAIL must 1`);
      post('REVIEW-ROUNDS', 'RUN-DOCTOR', `review-must-open: PR #4 head ${head(4)} review FAIL must 1`); // merged since
      post('REVIEW-ROUNDS', 'COS', `review-must-open: PR #5 head ${head(5)} review FAIL must 1`); // told to another
    } finally { mail.close(); }
    assert.equal(toldWithoutRepair(root, now, p, open), null, 'no goal ledger');
    const goals = join(root, 'loop-agents/fleet-conductor/ledger.json'); mkdirSync(dirname(goals), { recursive: true });
    writeFileSync(goals, JSON.stringify({ goals: { a: { id: 'LAND-REPAIR-2' }, b: { id: 'LAND-REPAIR-9' } } }));
    assert.deepEqual(toldWithoutRepair(root, now, p, open), { told: 3, open: 2, repaired: 1, unanswered: [1] });
    assert.deepEqual(toldWithoutRepair(root, now - 1.5 * HOUR, p, open)?.unanswered, [], 'told half an hour ago');
    assert.equal(toldWithoutRepair(root, now, p, null), null, 'no list of open PRs');
    return { ok: true };
  },
}];
