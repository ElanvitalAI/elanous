// kit/hand-stuck/detect — STUCK-HAND-DETECTION (0.4.2 P0):
// Connects existing doors without duplication:
//   - els seat-status (idle vs blocked separation + remote panel probe with explicit unknown + reason on failure)
//   - fed-observe / throughput-controller stuck-hand aggregation (count · waiting owner · max wait age in minutes)
//   - msg-store + hand-raise-ladder + cos-door (immediate <10m decision card to owner · separate >=30m ladder escalation ·
//     important decision cards never folded into passive digest or dropped by voice cap)
//   - guardian fuel (accountEntries · judgeFuel) + kit/incident (raise · resolve) for remote-hand codex fuel exhaustion → GUARDIAN.
//
// 세 얼굴: 관측 = StuckHandsSummary ⊕ RemotePaneStatus (unknown + unknownReason) ⊕ GUARDIAN incident key
//   / 판단 근거 = graphs/policies/hand-stuck.yaml detection.* + guardian-agent/fuel.ts + kit/mail-door/cos-door.ts
//   / 수복과 인계 = immediate deduped owner decision card (<10m) · 30m unanswered ladder escalation · GUARDIAN fuel incident.
import { parsePaneSeatStatus } from '../../els/seat-status.js';
import { accountEntries, judgeFuel, type UsageSnapshot } from '../../guardian-agent/fuel.js';
import { MINUTE_MS } from '../kpi/index.js';
import { raise as raiseIncident, resolve as resolveIncident, type IncidentIo } from '../incident/index.js';
import { cosDoorVerdict, readCosDoorPolicy, type CosDoorPolicy, type CosDoorVerdict } from '../mail-door/cos-door.js';
import { classifyStewardMail, readStewardMailPolicy, type StewardMailPolicy } from '../mail-route/steward-mail.js';
import { appendOnce, HAND_CEO, HAND_CEO_COPY_TO, type FederationLadder } from '../../msg/hand-raise-ladder.js';
import { copyAddressFor } from '../mail-door/readers.js';
import type { MsgStore } from '../../msg/msg-store.js';
import type { HandStuckPolicy } from './index.js';

const up = (s: string | null | undefined): string => (s ?? '').trim().toUpperCase();

// ── ① els idle vs blocked + remote panel query (failure → unknown + reason) ───────────────────────────────────────────

export type NormalizedElsState = 'idle' | 'blocked' | 'working' | 'stalled' | 'exited' | 'unknown';

export interface ElsPaneSnapshot {
  readonly seat: string;
  readonly host?: string;
  readonly reach?: 'local' | 'remote' | string;
  readonly status?: { readonly state?: string; readonly since?: number; readonly reason?: string; readonly detail?: string; readonly source?: string };
  readonly waitingOn?: string | null;
  readonly unknownReason?: string;
}

export interface RemotePaneStatus {
  readonly seat: string;
  readonly host: string;
  readonly reach: 'local' | 'remote';
  readonly state: NormalizedElsState;
  readonly rawState: string | null;
  readonly reason?: string;
  readonly detail?: string;
  readonly waitingOn?: string | null;
  readonly since?: number;
  readonly ageMin: number | null;
  /** Present whenever state === 'unknown' (remote query error · malformed payload · missing status). */
  readonly unknownReason?: string;
}

export interface RemoteHostPanelInput {
  readonly host: string;
  readonly expectedSeats?: readonly string[];
}

export interface RemotePanelProbeResult {
  readonly ok: boolean;
  readonly panes?: readonly ElsPaneSnapshot[];
  readonly error?: string;
}

export type RemotePanelProbe = (host: string) => Promise<RemotePanelProbeResult> | RemotePanelProbeResult;

/** Normalize a raw els pane status while strictly separating `idle` from `blocked` and surfacing `unknown` + reason. */
export function classifyElsPaneState(pane: ElsPaneSnapshot, nowMs: number): RemotePaneStatus {
  const seat = up(pane.seat) || '?';
  const host = pane.host?.trim() || 'local';
  const reach: 'local' | 'remote' = pane.reach === 'remote' || (pane.host && pane.host !== 'local') ? 'remote' : 'local';
  if (pane.unknownReason) {
    return { seat, host, reach, state: 'unknown', rawState: null, ageMin: null, unknownReason: pane.unknownReason };
  }
  const raw = pane.status?.state ? up(pane.status.state) : null;
  const parsed = pane.status ? parsePaneSeatStatus(pane.status) : undefined;
  const effectiveRaw = parsed?.state ?? raw;
  const since = parsed?.since ?? (typeof pane.status?.since === 'number' && Number.isFinite(pane.status.since) ? pane.status.since : undefined);
  const ageMin = since !== undefined ? Math.max(0, Math.round((nowMs - since) / MINUTE_MS)) : null;
  const reason = parsed?.reason ?? pane.status?.reason;
  const detail = parsed?.detail ?? pane.status?.detail;
  const waitingOn = pane.waitingOn ? up(pane.waitingOn) : undefined;

  if (!effectiveRaw) {
    return { seat, host, reach, state: 'unknown', rawState: null, ageMin: null, unknownReason: 'missing-els-status' };
  }
  if (effectiveRaw === 'IDLE') {
    return { seat, host, reach, state: 'idle', rawState: effectiveRaw, ...(since !== undefined ? { since } : {}), ageMin };
  }
  if (effectiveRaw === 'BLOCKED' || effectiveRaw === 'WAITING_APPROVAL' || effectiveRaw === 'WAITING_REPLY') {
    return {
      seat, host, reach, state: 'blocked', rawState: effectiveRaw,
      ...(reason ? { reason } : {}), ...(detail ? { detail } : {}), ...(waitingOn ? { waitingOn } : {}),
      ...(since !== undefined ? { since } : {}), ageMin,
    };
  }
  if (effectiveRaw === 'WORKING') {
    return { seat, host, reach, state: 'working', rawState: effectiveRaw, ...(since !== undefined ? { since } : {}), ageMin };
  }
  if (effectiveRaw === 'STALLED') {
    return { seat, host, reach, state: 'stalled', rawState: effectiveRaw, ...(since !== undefined ? { since } : {}), ageMin };
  }
  if (effectiveRaw === 'EXITED') {
    return { seat, host, reach, state: 'exited', rawState: effectiveRaw, ...(since !== undefined ? { since } : {}), ageMin };
  }
  return {
    seat, host, reach, state: 'unknown', rawState: effectiveRaw,
    ...(since !== undefined ? { since } : {}), ageMin,
    unknownReason: `unrecognized-els-state:${effectiveRaw}`,
  };
}

/** Query remote host panels via an injectable probe door; any query failure becomes explicit `unknown` + reason (never `idle`). */
export async function queryRemotePanels(
  targets: readonly RemoteHostPanelInput[],
  probe: RemotePanelProbe,
  nowMs: number,
): Promise<{ readonly panes: readonly RemotePaneStatus[]; readonly unmeasured: readonly string[] }> {
  const panes: RemotePaneStatus[] = [];
  const unmeasured: string[] = [];
  for (const t of targets) {
    let res: RemotePanelProbeResult;
    try {
      res = await probe(t.host);
    } catch (e) {
      res = { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
    if (!res.ok || !Array.isArray(res.panes)) {
      const why = (res.error ?? 'remote-panel-query-failed').replace(/\s+/gu, ' ').trim();
      unmeasured.push(`remote-panel(${t.host}:${why})`);
      const seats = t.expectedSeats && t.expectedSeats.length > 0 ? t.expectedSeats : [`@${t.host}`];
      for (const s of seats) {
        panes.push({
          seat: up(s),
          host: t.host,
          reach: 'remote',
          state: 'unknown',
          rawState: null,
          ageMin: null,
          unknownReason: why,
        });
      }
      continue;
    }
    for (const p of res.panes) {
      panes.push(classifyElsPaneState({ ...p, host: p.host ?? t.host, reach: 'remote' }, nowMs));
    }
  }
  return { panes, unmeasured };
}

// ── ② Stuck-hand aggregation (count · waiting owner · max wait age · dedup) ───────────────────────────────────────────

export interface StuckHandEventIn {
  readonly seat: string;
  readonly waitingOn: string;
  readonly ageMin: number;
  readonly reason: string;
  readonly cell?: string;
  readonly msgId?: number;
  readonly host?: string;
}

export interface StuckOwnerSummary {
  readonly owner: string;
  readonly count: number;
  readonly maxWaitMin: number;
  readonly hands: readonly string[];
  readonly cells: readonly string[];
  readonly sampleReason: string;
}

export interface StuckHandsSummary {
  readonly total: number;
  readonly maxWaitMin: number;
  readonly byOwner: readonly StuckOwnerSummary[];
  readonly entries: readonly StuckHandEventIn[];
  readonly duplicatesDropped: number;
  readonly line: string;
}

export interface StuckSummarySources {
  readonly blocks?: ReadonlyArray<{ readonly by: string; readonly on: string | null; readonly cell: string; readonly reason: string; readonly at: string }> | null;
  readonly handsRaised?: ReadonlyArray<{ readonly id: number; readonly from: string; readonly to: string; readonly blockedSeat: string; readonly reason: string; readonly waitedMs: number }> | null;
  readonly blockedHands?: readonly StuckHandEventIn[] | null;
  readonly remotePanes?: readonly RemotePaneStatus[] | null;
  readonly nowMs: number;
  readonly recentWindowMin?: number;
}

/** Deduplicate and aggregate stuck hands by waiting owner with exact max wait age (normal · unmeasured · duplicate safe). */
export function summarizeStuckHands(src: StuckSummarySources): StuckHandsSummary {
  const windowMin = src.recentWindowMin ?? 60;
  const raw: StuckHandEventIn[] = [];
  for (const b of src.blocks ?? []) {
    const t = Date.parse(b.at);
    if (!Number.isFinite(t)) continue;
    const age = Math.max(0, Math.round((src.nowMs - t) / MINUTE_MS));
    if (age > windowMin) continue;
    raw.push({ seat: up(b.by), waitingOn: up(b.on) || '?', ageMin: age, reason: b.reason, cell: b.cell });
  }
  for (const h of src.handsRaised ?? []) {
    raw.push({
      seat: up(h.blockedSeat || h.from),
      waitingOn: up(h.to) || '?',
      ageMin: Math.max(0, Math.round(h.waitedMs / MINUTE_MS)),
      reason: h.reason,
      msgId: h.id,
    });
  }
  for (const x of src.blockedHands ?? []) {
    raw.push({
      seat: up(x.seat),
      waitingOn: up(x.waitingOn) || '?',
      ageMin: Math.max(0, Math.round(x.ageMin)),
      reason: x.reason,
      ...(x.cell ? { cell: x.cell } : {}),
      ...(x.msgId !== undefined ? { msgId: x.msgId } : {}),
      ...(x.host ? { host: x.host } : {}),
    });
  }
  for (const p of src.remotePanes ?? []) {
    if (p.state !== 'blocked' || !p.waitingOn) continue;
    raw.push({
      seat: up(p.seat),
      waitingOn: up(p.waitingOn),
      ageMin: p.ageMin ?? 0,
      reason: p.detail ?? p.reason ?? 'BLOCKED',
      host: p.host,
    });
  }

  // Deduplicate by seat (if the same seat reports multiple duplicate events, keep the one with the longest wait / richer metadata)
  const bySeat = new Map<string, StuckHandEventIn>();
  let duplicatesDropped = 0;
  for (const item of raw) {
    if (!item.seat) continue;
    const prev = bySeat.get(item.seat);
    if (!prev) {
      bySeat.set(item.seat, item);
      continue;
    }
    duplicatesDropped += 1;
    const merged: StuckHandEventIn = {
      seat: item.seat,
      waitingOn: prev.waitingOn !== '?' ? prev.waitingOn : item.waitingOn,
      ageMin: Math.max(prev.ageMin, item.ageMin),
      reason: prev.reason || item.reason,
      ...(prev.cell || item.cell ? { cell: prev.cell ?? item.cell } : {}),
      ...(prev.msgId !== undefined || item.msgId !== undefined ? { msgId: prev.msgId ?? item.msgId } : {}),
      ...(prev.host || item.host ? { host: prev.host ?? item.host } : {}),
    };
    bySeat.set(item.seat, merged);
  }

  const entries = [...bySeat.values()].sort((a, b) => b.ageMin - a.ageMin || a.seat.localeCompare(b.seat));
  const grouped = new Map<string, StuckHandEventIn[]>();
  for (const e of entries) {
    const list = grouped.get(e.waitingOn) ?? [];
    list.push(e);
    grouped.set(e.waitingOn, list);
  }
  const byOwner: StuckOwnerSummary[] = [...grouped.entries()]
    .map(([owner, list]) => ({
      owner,
      count: list.length,
      maxWaitMin: Math.max(...list.map(x => x.ageMin)),
      hands: list.map(x => x.seat).sort(),
      cells: [...new Set(list.map(x => x.cell).filter((c): c is string => Boolean(c)))].sort(),
      sampleReason: list[0]!.reason,
    }))
    .sort((a, b) => b.count - a.count || b.maxWaitMin - a.maxWaitMin || a.owner.localeCompare(b.owner));

  const total = entries.length;
  const maxWaitMin = total > 0 ? Math.max(...entries.map(e => e.ageMin)) : 0;
  const line = total === 0
    ? '막힌 손 0'
    : `막힌 손 ${total} · ${byOwner.map(g => `대기 주인 ${g.owner} ${g.count} (최장 대기 ${g.maxWaitMin}m: ${g.hands.slice(0, 5).join(',')}${g.hands.length > 5 ? ',…' : ''})`).join(' · ')}`;
  return { total, maxWaitMin, byOwner, entries, duplicatesDropped, line };
}

// ── ③ Immediate (<10m) Owner Decision Card + Separate (>=30m) Escalation + Voice-Cap/Digest Bypass ───────────────────

export interface DecisionCardEmission {
  readonly kind: 'owner-decision-card' | 'unanswered-escalation';
  readonly key: string;
  readonly to: string;
  readonly from: string;
  readonly count: number;
  readonly maxWaitMin: number;
  readonly hands: readonly string[];
  readonly msgId: number;
  readonly deduped: boolean;
  readonly body: string;
  readonly routerVerdict: 'wake-now' | 'digest' | 'record-only';
  readonly cosDoor: CosDoorVerdict;
  readonly digestFolded: boolean;
  readonly voiceCapBypassed: boolean;
}

export interface StuckDispatchResult {
  readonly decisionCards: readonly DecisionCardEmission[];
  readonly escalations: readonly DecisionCardEmission[];
}

export function evaluateStuckDecisionAndEscalation(opts: {
  summary: StuckHandsSummary;
  store: MsgStore;
  ladder: FederationLadder;
  policy: HandStuckPolicy;
  nowMs: number;
  sender?: string;
  routerPolicy?: StewardMailPolicy;
  cosPolicy?: CosDoorPolicy | null;
}): StuckDispatchResult {
  const from = up(opts.sender ?? opts.policy.decision.sender);
  const routerPolicy = opts.routerPolicy ?? readStewardMailPolicy();
  const cosPolicy = opts.cosPolicy !== undefined ? opts.cosPolicy : readCosDoorPolicy();
  const createdAt = new Date(opts.nowMs).toISOString();
  const decisionCards: DecisionCardEmission[] = [];
  const escalations: DecisionCardEmission[] = [];

  const postImportantCard = (
    kind: 'owner-decision-card' | 'unanswered-escalation',
    key: string,
    to: string,
    group: StuckOwnerSummary,
    body: string,
    extraRefs: readonly string[],
  ): DecisionCardEmission => {
    const refs = [key, 'importance:decision', 'bypass-voice-cap', `owner:${group.owner}`, ...group.hands.map(h => `seat:${h}`), ...extraRefs];
    const written = appendOnce(opts.store, key, () => ({
      from,
      to,
      body,
      kind: 'request',
      intent: 'decision',
      refs,
    }));
    const msg = written.mail;
    const r = classifyStewardMail(
      { id: msg.id, from, to, createdAt, kind: 'request', intent: 'decision', refs, body },
      {},
      routerPolicy,
    );
    const door: CosDoorVerdict = cosPolicy
      ? cosDoorVerdict(cosPolicy, { from, to, refs }, r, 0)
      : { action: 'pass', why: 'no cos policy' };
    const parkedInDigest = typeof (msg as { digested?: number }).digested === 'number' || msg.id === 0;
    const digestFolded = parkedInDigest || r.verdict === 'digest' || r.verdict === 'record-only' || door.action === 'agenda';
    // Important decision cards (kind=request + intent=decision + importance:decision) bypass passive voice caps & digest folding.
    const voiceCapBypassed = !digestFolded && refs.includes('bypass-voice-cap');
    return {
      kind,
      key,
      to,
      from,
      count: group.count,
      maxWaitMin: group.maxWaitMin,
      hands: group.hands,
      msgId: msg.id,
      deduped: !written.fresh,
      body,
      routerVerdict: r.verdict,
      cosDoor: door,
      digestFolded,
      voiceCapBypassed,
    };
  };

  const cardHandsMin = opts.policy.detection?.cardHandsMin ?? opts.policy.decision.reviewHandsMin;
  const escalateUnansweredMin = opts.policy.detection?.escalateUnansweredMin;
  for (const group of opts.summary.byOwner) {
    if (!group.owner || group.owner === '?') continue;
    // (A) Immediate owner decision card (<10m observation, independent of 30m escalation)
    if (group.count >= cardHandsMin) {
      const key = `stuck-decision:${group.owner}:${group.hands.join(',')}`;
      const body = `[막힌 손 결정 카드] 막힌 손 ${group.count} · 대기 주인 ${group.owner} · 최장 대기 ${group.maxWaitMin}m (${group.hands.join(', ')}) — 사유: ${group.sampleReason}. 지금 결정하거나 만료/철회를 명시하세요.`;
      decisionCards.push(postImportantCard('owner-decision-card', key, group.owner, group, body, ['stuck-hand-decision']));
    }

    // (B) Separate >= 30m unanswered escalation up one ladder rung
    if (escalateUnansweredMin !== undefined && group.maxWaitMin >= escalateUnansweredMin) {
      const nextOwner = opts.ladder.parentOf(group.owner);
      const target = nextOwner === HAND_CEO ? copyAddressFor(HAND_CEO_COPY_TO, group.owner) : nextOwner;   // MAIL-READER-REGISTRY-ONE
      const escKey = `stuck-escalate:${group.owner}:${target}:${group.hands.join(',')}`;
      const body = `[✋ 30분 무응답 승격] 대기 주인 ${group.owner} 무응답 ${group.maxWaitMin}m (≥${escalateUnansweredMin}m) · 막힌 손 ${group.count} (${group.hands.join(', ')}) → 상위 ${nextOwner} 승격. 사유: ${group.sampleReason}`;
      escalations.push(postImportantCard('unanswered-escalation', escKey, target, group, body, [`hand-escalated-from:${group.owner}`, `escalated-to:${nextOwner}`]));
    }
  }

  return { decisionCards, escalations };
}

// ── ④ Remote hand codex fuel exhaustion → GUARDIAN incident ───────────────────────────────────────────────────────────

export const REMOTE_CODEX_FUEL_INCIDENT_KEY = 'remote-hand-codex-fuel-exhausted';

export interface CodexFuelIncidentSyncResult {
  readonly status: 'normal' | 'exhausted' | 'unmeasured';
  readonly reason: string;
  readonly incidentKey: string;
  readonly owner: 'GUARDIAN';
  readonly incidentOutcome: 'opened' | 'merged' | 'resolved' | 'none';
  readonly exhaustedAccounts: readonly string[];
  readonly usableAccounts: readonly string[];
  readonly affectedHands: readonly string[];
}

/** Connect all-codex fuel exhaustion on remote hands to ONE GUARDIAN incident via src/guardian-agent/fuel.ts + kit/incident. */
export function syncRemoteCodexFuelExhaustedIncident(opts: {
  usage: UsageSnapshot | null;
  remoteHands: readonly { readonly seat: string; readonly host: string; readonly provider?: string }[];
  io: IncidentIo;
  now: Date;
  by?: string;
}): CodexFuelIncidentSyncResult {
  const by = opts.by ?? 'STUCK-HAND-DETECTION';
  const codexRemoteHands = opts.remoteHands.filter(h => !h.provider || h.provider.toLowerCase().includes('codex'));
  const affectedHands = codexRemoteHands.map(h => `${up(h.seat)}@${h.host}`).sort();

  if (!opts.usage) {
    return {
      status: 'unmeasured',
      reason: 'llm-usage-snapshot-unavailable',
      incidentKey: REMOTE_CODEX_FUEL_INCIDENT_KEY,
      owner: 'GUARDIAN',
      incidentOutcome: 'none',
      exhaustedAccounts: [],
      usableAccounts: [],
      affectedHands,
    };
  }

  const rows = accountEntries(opts.usage, opts.now.getTime()).filter(e => String(e.facts.provider).toLowerCase() === 'codex');
  const measured = rows.filter(e => e.status !== 'unknown');
  if (measured.length === 0) {
    return {
      status: 'unmeasured',
      reason: rows.length === 0 ? 'no-codex-accounts-in-usage' : 'all-codex-accounts-unknown',
      incidentKey: REMOTE_CODEX_FUEL_INCIDENT_KEY,
      owner: 'GUARDIAN',
      incidentOutcome: 'none',
      exhaustedAccounts: [],
      usableAccounts: [],
      affectedHands,
    };
  }

  const verdict = judgeFuel(rows);
  const exhaustedAccounts = verdict.exhausted;
  const usableAccounts = measured.filter(e => e.status !== 'exhausted').map(e => e.id);
  const allExhausted = usableAccounts.length === 0 && exhaustedAccounts.length > 0;

  if (allExhausted && affectedHands.length > 0) {
    const detail = `원격 손 codex 연료 전부 소진 (${exhaustedAccounts.join(', ')}) · 영향 원격 손 ${affectedHands.length} (${affectedHands.join(', ')}) · ${verdict.value}`;
    const r = raiseIncident(opts.io, {
      key: REMOTE_CODEX_FUEL_INCIDENT_KEY,
      owner: 'GUARDIAN',
      by,
      severity: 'P0',
      detail,
    }, opts.now);
    const outcome = r.outcome === 'opened' ? 'opened' : r.outcome === 'merged' ? 'merged' : 'none';
    return {
      status: 'exhausted',
      reason: `all-${exhaustedAccounts.length}-codex-accounts-exhausted`,
      incidentKey: REMOTE_CODEX_FUEL_INCIDENT_KEY,
      owner: 'GUARDIAN',
      incidentOutcome: outcome,
      exhaustedAccounts,
      usableAccounts,
      affectedHands,
    };
  }

  const resolved = resolveIncident(opts.io, REMOTE_CODEX_FUEL_INCIDENT_KEY, {
    by,
    why: usableAccounts.length > 0 ? `codex 계정 복구 (${usableAccounts.join(', ')})` : '영향 원격 손 0',
  }, opts.now);
  return {
    status: 'normal',
    reason: usableAccounts.length > 0 ? `usable:${usableAccounts.join(',')}` : 'no-remote-codex-hands',
    incidentKey: REMOTE_CODEX_FUEL_INCIDENT_KEY,
    owner: 'GUARDIAN',
    incidentOutcome: resolved ? 'resolved' : 'none',
    exhaustedAccounts,
    usableAccounts,
    affectedHands,
  };
}
