// kit/incident live ports — the shared incident ledger in the instance root, ladder mails through the caller's deduped mail
// port (or the msg store, `from` = the detector), the 대표 rung as one `elanous decisions raise` card (detached · the case row
// is the record). Every port fails soft: a broken policy file returns null (the caller keeps its pre-incident behavior and
// says so), a failed mail is retried by the next tick only if the clock climbs again (the case row keeps the step).
import type { IncidentIo, IncidentMailKind, IncidentNotice } from './index.js';
import { recordIntake } from '../cos-capacity/live.js';
import { loadIncidentPolicy } from './index.js';

export interface IncidentMailMeta {
  readonly mailKind?: IncidentMailKind;
  readonly actionRequired?: boolean;
  readonly deadlineAt?: string;
  readonly threadRef?: string;
  readonly incidentKey?: string;
  /** OP-TURN-KPI-FIRST — ledger priority (≥ 1 = the recipient's first-class `incident` lane) · absent = none (the old default). */
  readonly priority?: number;
}

/** Extract a stable per-incident thread key (`incident:<key>`) from a dedupeKey (`incident:<key>:<iso>:<step>`) or raw key. */
export function incidentThreadRef(key: string, prefix = 'incident:'): string {
  const m = /^incident:(.+):\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z:\d+$/u.exec(key);
  if (m?.[1]) return `${prefix}${m[1]}`.slice(0, 200);
  if (key.startsWith(prefix)) return key.slice(0, 200);
  return `${prefix}${key}`.slice(0, 200);
}

/** Find the earliest root message id for an incident thread (`correlation_id = threadRef`) so re-notifications group into one thread. */
export function findIncidentThreadRoot(
  store: { readonly db?: { query(sql: string): { get(...args: unknown[]): unknown } } },
  correlationId: string,
): number | null {
  if (!correlationId || !store.db) return null;
  try {
    const root = store.db.query('SELECT id FROM msg_messages WHERE correlation_id = ? AND reply_to IS NULL ORDER BY id ASC LIMIT 1').get(correlationId) as { id?: number } | null;
    if (typeof root?.id === 'number' && root.id > 0) return root.id;
    const anyRow = store.db.query('SELECT id FROM msg_messages WHERE correlation_id = ? ORDER BY id ASC LIMIT 1').get(correlationId) as { id?: number } | null;
    return typeof anyRow?.id === 'number' && anyRow.id > 0 ? anyRow.id : null;
  } catch {
    return null;
  }
}

/** The 대표 rung: one decision card (category scope · options resolve / reassign / other). */
export function spawnIncidentCard(n: IncidentNotice): void {
  const { spawn } = require('node:child_process') as typeof import('node:child_process');
  const args = ['decisions', 'raise', '--title', `Incident ${n.key}`.slice(0, 120), '--category', 'scope', '--s', n.body.slice(0, 600), '--c', `incident ${n.key} · ladder exhausted`,
    '--pending-question', `Why: every holder on the incident ladder let the clock run out\nWhat changes: a decision names who fixes it now\nDefault: it stays escalated`,
    '--option', 'reassign=Reassign:name a new owner', '--option', 'close=Close:the fault is accepted or gone', '--option', 'other=Another way:the CEO directs',
    '--skip-recommend', 'ladder exhausted', '--no-xcheck', 'incident ladder', '--agent', 'incident-kit'];
  try { const child = spawn('elanous', args, { stdio: 'ignore', detached: true }); child.on('error', () => { /* the case row is the record */ }); child.unref(); } catch { /* fail-soft */ }
}

/** Write one deduped incident mail onto an open MsgStore: `event` by default, `request` + deadline only when actionRequired,
 *  and chained onto the earliest root message of the same incident thread (`replyTo` + `correlationId`). */
export function postIncidentMail(
  store: import('../../msg/msg-store.js').MsgStore,
  input: { readonly from: string; readonly key: string; readonly to: string; readonly body: string; readonly meta?: IncidentMailMeta },
): { readonly id: number; readonly fresh: boolean; readonly kind: IncidentMailKind; readonly threadRef: string; readonly replyTo: number | null } {
  const { appendOnce } = require('../../msg/hand-raise-ladder.js') as typeof import('../../msg/hand-raise-ladder.js');
  const mailKind: IncidentMailKind = input.meta?.mailKind ?? (input.meta?.actionRequired ? 'request' : 'event');
  const isReq = mailKind === 'request';
  const threadRef = (input.meta?.threadRef ?? incidentThreadRef(input.meta?.incidentKey ?? input.key)).slice(0, 200);
  const replyTo = findIncidentThreadRoot(store, threadRef);
  const refs = [...new Set([input.key.slice(0, 200), threadRef])];
  const w = appendOnce(store, input.key, () => ({
    from: input.from,
    to: input.to,
    body: input.body,
    kind: mailKind,
    intent: isReq ? 'request' : 'info',
    needsAck: isReq,
    ...(typeof input.meta?.priority === 'number' ? { priority: input.meta.priority } : {}),
    ...(isReq && input.meta?.deadlineAt ? { deadlineAt: input.meta.deadlineAt } : {}),
    correlationId: threadRef,
    ...(replyTo !== null ? { replyTo } : {}),
    refs,
  }));
  return { id: w.mail.id, fresh: w.fresh, kind: mailKind, threadRef, replyTo };
}

/** Mail through the msg store from `from` (deduped by the notice key) — defaults to informational `event` (auto-consumed on
 *  delivery); uses `request` + deadline only when `meta.actionRequired` / `meta.mailKind === 'request'`. Re-notifications for
 *  the same incident share one thread (`correlationId` + `replyTo` root). */
export function msgStoreMail(from: string): (key: string, to: string, body: string, meta?: IncidentMailMeta) => number | null {
  return (key, to, body, meta) => {
    try {
      const m = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
      const store = m.openMsgStore(m.defaultMsgStorePath());
      try {
        const res = postIncidentMail(store, { from, key, to, body, ...(meta ? { meta } : {}) });
        return res.fresh ? res.id : null;
      } finally { try { (store as { close(): void }).close(); } catch { /* closed */ } }
    } catch { return null; }
  };
}

/** The live incident io: policy.yaml ⊕ the instance state root ⊕ mail / card ports. Null when the policy does not parse. */
export function liveIncidentIo(
  stateRoot: string,
  mail: (key: string, to: string, body: string, meta?: IncidentMailMeta) => unknown,
  opts: { domain?: string; card?: (n: IncidentNotice) => void; intakeSender?: string; intake?: boolean } = {},
): IncidentIo | null {
  const { policy } = loadIncidentPolicy();
  if (!policy) return null;
  return { stateRoot, policy, ...(opts.domain ? { domain: opts.domain } : {}),
    notify(n) {
      try {
        if (n.kind === 'card') (opts.card ?? spawnIncidentCard)(n);
        else {
          const row = n.to === 'OP' && n.role === 'owner' && opts.intake !== false ? recordIntake(stateRoot, {
            id: n.dedupeKey, at: Date.now(), source: 'incident', sender: opts.intakeSender ?? 'INCIDENT',
            kind: n.key, incident_key: n.key, body: n.body,
          }) : null;
          // An incident notice is never dropped by the intake (#43721): the ledger row only chooses the recipient. A fold
          // (same incident re-detected inside the dedupe window) still reaches the owner, citing the earlier row; an
          // ownerless row (no real liaison actor) keeps the original recipient instead of an unread placeholder inbox.
          const owner = row && row.decision !== 'op' && row.reason !== 'ownerless' && row.owner && row.owner !== n.to ? row.owner : null;
          const to = owner ?? n.to;
          const related = row?.decision === 'fold' && row.related ? ` (related: ${row.related})` : '';
          mail(n.dedupeKey, to, to === n.to ? n.body : `Forwarded from OP${related}: ${n.body}`, {
            mailKind: n.mailKind,
            actionRequired: n.actionRequired,
            ...(n.deadlineAt ? { deadlineAt: n.deadlineAt } : {}),
            threadRef: n.threadRef,
            incidentKey: n.key,
          });
        }
      } catch { /* fail-soft */ }
    },
    fanout(e) { liaisonBusFanout(stateRoot, e); },
    // INCIDENT-CASE-RESOLVE-VERB: every live tick sweeps closed causes before it climbs (policy.auto_resolve · absent = off)
    ...(policy.autoResolve ? { facts: liveAutoResolveFacts(stateRoot) } : {}) };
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

/** INCIDENT-CASE-RESOLVE-VERB — the live fact readers of the auto-resolve sweep (kit/incident/auto-resolve). Each reader is read
 *  once per io (memo) and every failure is «unknown» (null), never «gone»: an unreadable registry must not close incidents. */
export function liveAutoResolveFacts(stateRoot: string): import('./auto-resolve.js').AutoResolveFacts {
  let retired: ReadonlySet<string> | undefined;
  const retiredHosts = (): ReadonlySet<string> => {
    if (retired !== undefined) return retired;
    try {
      const { readRetiredPlacementHosts } = require('../../resource-ledger/host-registry.js') as typeof import('../../resource-ledger/host-registry.js');
      retired = new Set([...readRetiredPlacementHosts(stateRoot, new Date())].map(h => h.toLowerCase()));
    } catch { retired = new Set(); }
    return retired;
  };
  let rbs: import('./index.js').Readback[] | null | undefined;
  const readbacks = (): import('./index.js').Readback[] | null => {
    if (rbs !== undefined) return rbs;
    try { rbs = (require('./index.js') as typeof import('./index.js')).readReadbacks(stateRoot); } catch { rbs = null; }
    return rbs;
  };
  return {
    // explicit retirement only (world ledger registryState retired · declared off): an absent or unreadable row is not «gone»
    hostGone(host) { return retiredHosts().has(host.toLowerCase()) ? true : null; },
    kpiOk(agent) {
      try {
        const { agentHome } = require('../../loop-agent/memory.js') as typeof import('../../loop-agent/memory.js');
        const { existsSync, readFileSync } = require('node:fs') as typeof import('node:fs');
        const { join } = require('node:path') as typeof import('node:path');
        const p = join(agentHome(stateRoot, agent), 'state.json');
        if (!existsSync(p)) return null;
        const st = JSON.parse(readFileSync(p, 'utf8')) as { kpiOk?: unknown };
        return st.kpiOk === true ? true : st.kpiOk === false ? false : null;
      } catch { return null; }
    },
    readbackMet(id) {
      const all = readbacks(); if (!all) return null;
      const orig = all.find(r => r.id === id);
      if (!orig) return null;
      const since = Date.parse(orig.issuedAt);
      return all.some(r => r.state === 'met' && r.action === orig.action && r.target === orig.target && Date.parse(r.issuedAt) >= since);
    },
  };
}
