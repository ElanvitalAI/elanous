// kit/incident live ports — the shared incident ledger in the instance root, ladder mails through the caller's deduped mail
// port (or the msg store, `from` = the detector) and the 대표 rung through `elanous decisions raise`.
// Failed delivery leaves the pending notice in the case ledger for the next tick.
import type { IncidentIo, IncidentMailKind, IncidentNotice } from './index.js';
import { loadLiaisonMap } from '../liaison/index.js';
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
function sendIncidentCard(n: IncidentNotice, stateRoot: string, timeout: number): boolean {
  const { spawnSync } = require('node:child_process') as typeof import('node:child_process');
  const args = ['--config-dir', stateRoot, 'decisions', 'raise', '--title', `사건 ${n.key} 조치 결정`.slice(0, 120), '--category', 'scope', '--s', n.body.slice(0, 600), '--c', `사건 ${n.key}의 모든 조치 기한이 지났습니다.`,
    '--pending-question', `근거: 조치 기한 안에 사건이 해결되지 않았습니다.\n무엇이 바뀌나: 새 담당자를 정하거나 사건을 종결합니다.\n기본값 시 결과: 사건은 상향된 상태로 남습니다.`,
    '--option', 'a=재배정:새 담당자에게 조치를 맡깁니다', '--option', 'b=종결:원인 해소 또는 현 상태 수용을 기록합니다', '--option', 'c=별도 지시:대표가 다음 조치를 정합니다',
    '--skip-recommend', '단계별 기한 만료만 확인되어 조치 방향은 대표 판단이 필요합니다.', '--no-xcheck', '사건 원장의 기한 만료로 자동 상향했습니다.', '--agent', 'incident-kit', '--once-ref', n.dedupeKey, '--json'];
  const result = spawnSync('elanous', args, { timeout, killSignal: 'SIGKILL', encoding: 'utf8' });
  // A fenced CLI can exit successfully without accepting a card.
  if (result.status !== 0) return false;
  const response = JSON.parse(result.stdout) as { id?: string; messageId?: number };
  return Boolean(response.id || response.messageId);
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
type IncidentMail = ((key: string, to: string, body: string, meta?: IncidentMailMeta) => unknown) & { from?: string };
export function msgStoreMail(from: string): ((...args: Parameters<IncidentMail>) => number | null) & { accept: IncidentMail; from: string } {
  const post = (acceptExisting: boolean, ...[key, to, body, meta]: Parameters<IncidentMail>): number | null => {
    try {
      const m = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
      const store = m.openMsgStore(m.defaultMsgStorePath());
      try {
        const res = postIncidentMail(store, { from, key, to, body, ...(meta ? { meta } : {}) });
        return res.fresh || acceptExisting ? res.id : null;
      } finally { try { (store as { close(): void }).close(); } catch { /* closed */ } }
    } catch { return null; }
  };
  return Object.assign(post.bind(null, false), { accept: post.bind(null, true), from });
}

export function deliverOpIncidentNotice(
  stateRoot: string,
  n: IncidentNotice,
  opts: { intakeSender?: string; intake?: boolean; preserveRecipient?: boolean; now?: Date } = {},
): { to: string; body: string; row: import('../cos-capacity/index.js').IntakeRow | null } {
  const now = opts.now ?? new Date();
  const health = n.to === 'OP' && n.role === 'owner' ? recordFedHealthObserve(stateRoot, n.key, n.body, n.dedupeKey, now) : null;
  // the intake still records the row, but a health incident's OP line is never rerouted away from OP (review core
  // health-intake-reroute): the joint ledger owns its owner (GUARDIAN prescribes) and the COS door passes it to the Director
  const keepIncidentOwner = n.key.startsWith('readback:') || (!n.key.startsWith('unmapped') && !opts.intakeSender);
  const row = n.to === 'OP' && n.role === 'owner' && opts.intake !== false ? recordIntake(stateRoot, {
    id: n.dedupeKey, at: now.getTime(), source: 'incident', sender: opts.intakeSender ?? 'INCIDENT',
    kind: n.key, incident_key: n.key, body: n.body, actionRequired: n.actionRequired,
    ...(keepIncidentOwner ? { incidentOwner: n.to } : {}),
    ...(n.key.startsWith('readback:bounce:') ? { owner: 'OP' } : {}),
  }) : null;
  // An incident notice is never dropped by the intake (#43721): the ledger row only chooses the recipient. A fold
  // (same incident re-detected inside the dedupe window) still reaches the owner, citing the earlier row; an
  // unregistered owner (including a stale intake decision) keeps the original recipient instead of an unread placeholder inbox.
  const to = opts.preserveRecipient ? n.to : incidentMailRecipient(n.to, row, health !== null);
  const related = row?.decision === 'fold' && row.related ? ` (related: ${row.related})` : '';
  const body = to === n.to ? n.body : `Forwarded from OP${related}: ${n.body}`;
  return { to, body, row };
}

function ringIncidentBell(stateRoot: string, seat: string): boolean {
  const { defaultMsgStorePath } = require('../../msg/msg-path.js') as typeof import('../../msg/msg-path.js');
  const { ringSeatBell } = require('../../msg/seat-bell.js') as typeof import('../../msg/seat-bell.js');
  return ringSeatBell(defaultMsgStorePath(stateRoot), seat.trim().toUpperCase(), 0);
}

/** The live incident io: policy.yaml ⊕ the instance state root ⊕ mail / card ports. Null when the policy does not parse. */
export function liveIncidentIo(
  stateRoot: string,
  mail: IncidentMail & { accept?: IncidentMail },
  opts: { domain?: string; card?: IncidentIo['notify']; bell?: IncidentIo['notify']; intakeSender?: string; intake?: boolean; preserveRecipient?: boolean; now?: () => Date } = {},
): IncidentIo | null {
  const { policy } = loadIncidentPolicy();
  if (!policy) return null;
  return { stateRoot, policy, ...(opts.domain ? { domain: opts.domain } : {}),
    notify(n) {
      try {
        if (n.kind === 'card') {
          const accepted = opts.card ? opts.card(n) : sendIncidentCard(n, stateRoot, policy.cardTimeoutMs ?? policy.lockWaitMs);
          if (accepted === false) return false;
        } else if (n.kind === 'bell') {
          const accepted = opts.bell ? opts.bell(n) : ringIncidentBell(stateRoot, n.to);
          if (accepted === false) return false;
        } else {
          // FED-HEALTH-JOINT-LEDGER: a health incident bound for OP is one observe row of the OP⊕GUARDIAN joint ledger (GUARDIAN's
          // sweep prescribes it) — its mail below carries `incident:<key>`, which the COS door never folds (cos-door health_exempt)
          const { to, body } = deliverOpIncidentNotice(stateRoot, n, {
            intakeSender: opts.intakeSender ?? mail.from,
            intake: opts.intake,
            preserveRecipient: opts.preserveRecipient,
            now: opts.now?.() ?? new Date(),
          });
          const accepted = (mail.accept ?? mail)(n.dedupeKey, to, body, {
            mailKind: n.mailKind,
            actionRequired: n.actionRequired,
            ...(n.deadlineAt ? { deadlineAt: n.deadlineAt } : {}),
            threadRef: n.threadRef,
            incidentKey: n.key,
          });
          if (accepted === false || accepted === null) return false;
        }
      } catch { return false; }
    },
    fanout(e) { liaisonBusFanout(stateRoot, e); },
    // INCIDENT-CASE-RESOLVE-VERB: every live tick sweeps closed causes before it climbs (policy.auto_resolve · absent = off)
    ...(policy.crownNeeds ? { crownDecides: i => policy.crownNeeds!.test(`${i.key} ${i.meta.detail}`) } : {}),
    ...(policy.autoResolve ? { facts: liveAutoResolveFacts(stateRoot, { now: opts.now }) } : {}) };
}

/** Who gets an incident notice: the intake row may reroute it to its owner, except a federation health incident (joint ledger row
 *  written) — that line always stays with the original recipient (OP · review core health-intake-reroute). */
export function incidentMailRecipient(to: string, row: { decision?: string; reason?: string; owner?: string | null } | null, health: boolean): string {
  const owner = !health && row && row.decision !== 'op' && row.owner && row.owner !== to ? row.owner : null;
  return owner && loadLiaisonMap()?.actors.has(owner) ? owner : to;
}

/** FED-HEALTH-JOINT-LEDGER: an OP-bound incident whose key is a health class → one observe row (idempotent per incident key ·
 *  fail-soft: a ledger fault never blocks the notice). Returns the row id or null (not health / fault). */
export function recordFedHealthObserve(stateRoot: string, key: string, body: string, dedupeKey: string, now = new Date()): string | null {
  try {
    const fh = require('../fed-health-ledger/index.js') as typeof import('../fed-health-ledger/index.js');
    const policy = fh.readFedHealthPolicy();
    if (!policy || !fh.classifyFedHealth(policy, key)) return null;
    // one row per incident key per dedupe bucket (a re-detected incident inside dedupe_min is the same row)
    const bucketMs = Math.max(policy.dedupeMs, 60_000);
    const bucket = new Date(Math.floor(now.getTime() / bucketMs) * bucketMs).toISOString().slice(0, 16);
    return fh.appendFedHealthRow(stateRoot, policy, { kind: 'observe', from: 'INCIDENT', to: 'OP', subject: key, body, refs: [dedupeKey.slice(0, 200)], id: `fh:observe:${key}:${bucket}`.slice(0, 300) }, now).row.id;
  } catch { return null; }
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
export function liveAutoResolveFacts(stateRoot: string, io: { now?: () => Date } = {}): import('./auto-resolve.js').AutoResolveFacts {
  const now = (): number => (io.now?.() ?? new Date()).getTime();
  const agentFile = (agent: string, file: string): unknown => {
    const { agentHome } = require('../../loop-agent/memory.js') as typeof import('../../loop-agent/memory.js');
    const { readFileSync } = require('node:fs') as typeof import('node:fs');
    const { join } = require('node:path') as typeof import('node:path');
    return JSON.parse(readFileSync(join(agentHome(stateRoot, agent), file), 'utf8'));
  };
  let open: { at: number; prs: ReadonlySet<number> } | null | undefined;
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
    // only a list fetched inside the last hour and after the fault was last seen, and never one that skipped this PR
    prClosed(pr, seenAt) {
      try {
        if (open === undefined) {
          const { readOpenPrSnapshotFile } = require('../gh-governor/open-pr-snapshot.js') as typeof import('../gh-governor/open-pr-snapshot.js');
          const { liveGhTargetDeps, resolveGhTarget } = require('../../steward/space/sources.js') as typeof import('../../steward/space/sources.js');
          const slug = resolveGhTarget(undefined, liveGhTargetDeps()).args[1] ?? null;
          const f = readOpenPrSnapshotFile(stateRoot, { slug });
          open = f ? { at: f.fetchedAt, prs: new Set([...f.prs.map(p => p.number), ...(f.skipped ?? []).map(p => p.number)]) } : null;
        }
        return !open || !open.prs.size || open.at <= seenAt || now() - open.at > 3_600_000 ? null : !open.prs.has(pr);
      } catch { return null; }
    },
    loopTicked(agent, seenAt) {
      try {
        const at = Date.parse((agentFile(agent, 'last-tick.json') as { at?: string }).at ?? '');
        return Number.isFinite(at) ? at > seenAt : null;
      } catch { return null; }
    },
    // Silence is evidence only from a detector that looked: a ledgered tick is one that finished and measured (kpiHistory · v not null).
    quietFor({ seenAt, by }, hours, minTicks, maxGapHours) {
      const from = now() - hours * 3_600_000;
      if (seenAt > from) return false;
      if (!by.length) return null;
      try {
        for (const detector of by) {
          const ticks = ((agentFile(detector.toLowerCase().replace(/^loop:/u, ''), 'state.json') as { kpiHistory?: { at: string; v: number | null }[] }).kpiHistory ?? [])
            .filter(t => t.v !== null).map(t => Date.parse(t.at)).filter(t => t > seenAt).sort((a, b) => a - b);
          if (ticks.length < minTicks || now() - ticks.at(-1)! > 3_600_000) return null;
          // It must have looked all through the window: the silence of a detector that was away for most of it says nothing.
          const seen = [from, ...ticks.filter(t => t > from), now()];
          if (seen.some((t, i) => i > 0 && t - seen[i - 1]! > maxGapHours * 3_600_000)) return null;
        }
        return true;
      } catch { return null; }
    },
    // explicit retirement only (world ledger registryState retired · declared off): an absent or unreadable row is not «gone»
    hostGone(host) { return retiredHosts().has(host.toLowerCase()) ? true : null; },
    // A contract contradiction is about every owned pipeline row, not the separate primary KPI.
    stageRowsOk(agent, seenAt): boolean | null {
      try {
        const { liveOwnerContract } = require('../pipeline-check/owner-contract.js') as typeof import('../pipeline-check/owner-contract.js');
        const time = now();
        const contract = liveOwnerContract(stateRoot, agent.toUpperCase(), new Date(time));
        const measured = Date.parse(contract?.at ?? '');
        if (!contract?.rows.length || !(measured > seenAt && measured <= time)) return null;
        if (contract.rows.some(row => row.breached === null)) return null;
        return contract.rows.every(row => row.breached === false);
      } catch { return null; }
    },
    // `kpiOk` keeps its last value while the KPI cannot be read, and a stopped loop keeps it forever: only a measurement made since counts.
    kpiOk(agent, seenAt) {
      try {
        const { existsSync } = require('node:fs') as typeof import('node:fs');
        const { agentHome } = require('../../loop-agent/memory.js') as typeof import('../../loop-agent/memory.js');
        const { join } = require('node:path') as typeof import('node:path');
        if (existsSync(join(agentHome(stateRoot, agent), 'elan-incident-readings.json'))) {
          const snapshot = agentFile(agent, 'elan-incident-readings.json') as { at?: unknown; maxAgeMin?: unknown; rows?: unknown } | null;
          if (!snapshot || typeof snapshot.at !== 'string' || !(Date.parse(snapshot.at) > seenAt) || typeof snapshot.maxAgeMin !== 'number' || !Number.isFinite(snapshot.maxAgeMin) || snapshot.maxAgeMin <= 0 || now() < Date.parse(snapshot.at) || now() - Date.parse(snapshot.at) > snapshot.maxAgeMin * 60_000 || !Array.isArray(snapshot.rows) || !snapshot.rows.length) return null;
          const rows = snapshot.rows as Array<{ dir?: unknown; target?: unknown; reading?: { kind?: unknown; value?: unknown }; observedAt?: unknown }>;
          if (rows.some(r => !r || (r.dir !== 'at_most' && r.dir !== 'at_least') || typeof r.target !== 'number' || !Number.isFinite(r.target) || r.reading?.kind !== 'value' || typeof r.reading.value !== 'number' || !Number.isFinite(r.reading.value) || typeof r.observedAt !== 'string' || !(Date.parse(r.observedAt) > seenAt) || Date.parse(r.observedAt) > now() || now() - Date.parse(r.observedAt) > (snapshot.maxAgeMin as number) * 60_000)) return null;
          return rows.every(r => r.dir === 'at_most' ? (r.reading!.value as number) <= (r.target as number) : (r.reading!.value as number) >= (r.target as number));
        }
        // Resident Elans need an all-row snapshot; a primary KPI alone cannot prove recovery.
        if (existsSync(join(agentHome(stateRoot, agent), 'elan-state.json'))) return null;
        const st = agentFile(agent, 'state.json') as { kpiOk?: unknown; kpiHistory?: { at: string; v: number | null }[] };
        const last = st.kpiHistory?.at(-1);
        if (!last || last.v === null || !(Date.parse(last.at) > seenAt)) return null;
        return typeof st.kpiOk === 'boolean' ? st.kpiOk : null;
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
