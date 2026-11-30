// kit/incident live ports — the shared incident ledger in the instance root, ladder mails through the caller's deduped mail
// port (or the msg store, `from` = the detector), the 대표 rung as one `elanous decisions raise` card (detached · the case row
// is the record). Every port fails soft: a broken policy file returns null (the caller keeps its pre-incident behavior and
// says so), a failed mail is retried by the next tick only if the clock climbs again (the case row keeps the step).
import type { IncidentIo, IncidentNotice } from './index.js';
import { loadIncidentPolicy } from './index.js';

/** The 대표 rung: one decision card (category scope · options resolve / reassign / other). */
export function spawnIncidentCard(n: IncidentNotice): void {
  const { spawn } = require('node:child_process') as typeof import('node:child_process');
  const args = ['decisions', 'raise', '--title', `Incident ${n.key}`.slice(0, 120), '--category', 'scope', '--s', n.body.slice(0, 600), '--c', `incident ${n.key} · ladder exhausted`,
    '--pending-question', `Why: every holder on the incident ladder let the clock run out\nWhat changes: a decision names who fixes it now\nDefault: it stays escalated`,
    '--option', 'reassign=Reassign:name a new owner', '--option', 'close=Close:the fault is accepted or gone', '--option', 'other=Another way:the CEO directs',
    '--skip-recommend', 'ladder exhausted', '--no-xcheck', 'incident ladder', '--agent', 'incident-kit'];
  try { const child = spawn('elanous', args, { stdio: 'ignore', detached: true }); child.on('error', () => { /* the case row is the record */ }); child.unref(); } catch { /* fail-soft */ }
}

/** Mail through the msg store from `from` (deduped by the notice key) — for callers without their own mail port. */
export function msgStoreMail(from: string): (key: string, to: string, body: string) => number | null {
  return (key, to, body) => {
    try {
      const m = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
      const { appendOnce } = require('../../msg/hand-raise-ladder.js') as typeof import('../../msg/hand-raise-ladder.js');
      const store = m.openMsgStore(m.defaultMsgStorePath());
      try {
        const w = appendOnce(store, key, () => ({ from, to, body, kind: 'request', intent: 'decision', refs: [key.slice(0, 200)] }));
        return w.fresh ? w.mail.id : null;
      } finally { try { (store as { close(): void }).close(); } catch { /* closed */ } }
    } catch { return null; }
  };
}

/** The live incident io: policy.yaml ⊕ the instance state root ⊕ mail / card ports. Null when the policy does not parse. */
export function liveIncidentIo(stateRoot: string, mail: (key: string, to: string, body: string) => unknown, opts: { domain?: string; card?: (n: IncidentNotice) => void } = {}): IncidentIo | null {
  const { policy } = loadIncidentPolicy();
  if (!policy) return null;
  return { stateRoot, policy, ...(opts.domain ? { domain: opts.domain } : {}),
    notify(n) { try { if (n.kind === 'card') (opts.card ?? spawnIncidentCard)(n); else mail(n.dedupeKey, n.to, n.body); } catch { /* fail-soft */ } },
    fanout(e) { liaisonBusFanout(stateRoot, e); } };
}

/** LIAISON-MAP (B): one context-bus line per subscriber of the incident's kind (graphs/policies/liaison-map.yaml events) — into
 *  the subscriber's L0 bus space (a loop's L0 · a coordinator's own) · deduped by key (incident ⊕ episode ⊕ state ⊕ subscriber). */
export function liaisonBusFanout(stateRoot: string, e: import('./index.js').IncidentFanout, deps: { post?: (to: string, line: { body: string; refs: readonly string[]; key: string }) => void } = {}): number {
  try {
    const { loadLiaisonMap, fanoutLines } = require('../liaison/index.js') as typeof import('../liaison/index.js');
    const map = loadLiaisonMap();
    if (!map) return 0;
    const lines = fanoutLines(map, e);
    if (!lines.length) return 0;
    let post = deps.post;
    if (!post) {
      const { busPost } = require('../../op-context-bus/bus.js') as typeof import('../../op-context-bus/bus.js');
      const { busL0Space } = require('../../op-context-bus/spaces.js') as typeof import('../../op-context-bus/spaces.js');
      const { loadOrgMap } = require('../../org/org-map.js') as typeof import('../../org/org-map.js');
      const org = loadOrgMap().org;
      post = (to, l) => { busPost(stateRoot, { type: 'status', from: 'LIAISON', body: l.body, refs: l.refs, key: l.key }, { space: busL0Space(to, org) }); };
    }
    for (const l of lines) { try { post(l.to, l); } catch { /* one subscriber's line fails alone */ } }
    return lines.length;
  } catch { return 0; }
}
