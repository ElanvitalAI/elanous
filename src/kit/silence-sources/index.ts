/**
 * SILENCE-WATCH-SOURCES (0.4.7 · P1) — Shared observation source adapters for silence-watch.
 *
 * Unifies the four canonical silence observation sources behind one typed kit (allowed by
 * PLUGIN-FIRST-RATCHET under src/kit/**; replaces the retired src/supervision/silence-watch.ts
 * and absorbs standalone HQ silence scripts):
 *   1. mail          — overdue unanswered requests past per-sender SLA + passive notices
 *   2. seats         — reader-less / dormant recipients + dead loop:* supervisor heartbeats
 *   3. release-phase — active release phase stalled past silence_min without advance or hold
 *   4. main-red      — main branch red past silence_min without active repair claim or fix PR
 */
import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export type SilenceSourceKind = 'mail' | 'seats' | 'release-phase' | 'main-red';

export interface AbsorbedHqScript {
  readonly id: string;
  readonly source: 'mail' | 'seats' | 'release_phase' | 'main_red';
  readonly replacement: string;
  readonly status: 'absorbed';
}

export interface SilenceSourcesPolicy {
  readonly version: number;
  readonly sources: {
    readonly mail: { readonly slaMin: number; readonly slaMinOp: number; readonly lookbackH: number; readonly owner: string };
    readonly seats: { readonly readerWindowH: number; readonly stalledSupervisorSlaMin: number; readonly owner: string };
    readonly releasePhase: { readonly silenceMin: number; readonly owner: string; readonly escalateTo: string };
    readonly mainRed: { readonly silenceMin: number; readonly owner: string; readonly escalateTo: string };
    readonly unreadProofs: { readonly silenceMin: number; readonly moreThan: number; readonly owner: string; readonly escalateTo: string };
  };
  readonly absorbedHqScripts: readonly AbsorbedHqScript[];
}

export interface MailSilenceObservation {
  readonly source: 'mail';
  readonly overdueCount: number;
  readonly noticeCount: number;
  readonly oldestAgeMin: number;
  readonly byRecipient: Readonly<Record<string, number>>;
}

export interface SeatSilenceObservation {
  readonly source: 'seats';
  readonly dormantRecipients: readonly string[];
  readonly stalledSupervisors: ReadonlyArray<{ readonly name: string; readonly ageMin: number }>;
}

export interface ReleasePhaseState {
  readonly version: string;
  readonly phase: string;
  readonly enteredAt: string;
  readonly lastProgressAt?: string;
  readonly holdReason?: string | null;
  readonly ownerSeat?: string;
}

export interface ReleasePhaseSilence {
  readonly source: 'release-phase';
  readonly version: string;
  readonly phase: string;
  readonly ageMin: number;
  readonly silent: boolean;
  readonly held: boolean;
  readonly ownerSeat: string;
  readonly summary: string;
}

export interface MainRedState {
  /** `verify` = a repair merged and nobody has measured main since. */
  readonly status: 'green' | 'red' | 'verify';
  readonly mergedAt?: string;
  readonly head: string;
  readonly redSince?: string;
  readonly failingChecks?: readonly string[];
  readonly claimedBy?: string | null;
  readonly fixPr?: number | null;
}

export interface MainRedSilence {
  readonly source: 'main-red';
  readonly status: 'green' | 'red' | 'stale';
  readonly head: string;
  readonly ageMin: number;
  readonly silent: boolean;
  readonly claimed: boolean;
  readonly failingChecks: readonly string[];
  readonly ownerSeat: string;
  readonly summary: string;
  /** Set when a person must hear it: one letter per key. */
  readonly alert?: { readonly key: string; readonly to: string };
}

export interface SilenceSourceAlert {
  readonly id: string;
  readonly source: SilenceSourceKind;
  readonly ageMin: number;
  readonly ownerSeat: string;
  readonly summary: string;
}

export interface SilenceSourcesAdapters {
  readonly mail?: (now: Date) => MailSilenceObservation | null;
  readonly seats?: (now: Date) => SeatSilenceObservation | null;
  readonly releasePhase?: (now: Date) => ReleasePhaseSilence | null;
  readonly mainRed?: (now: Date) => MainRedSilence | null;
}

export interface SilenceSourcesSnapshot {
  readonly at: string;
  readonly mail: MailSilenceObservation | null;
  readonly seats: SeatSilenceObservation | null;
  readonly releasePhase: ReleasePhaseSilence | null;
  readonly mainRed: MainRedSilence | null;
  readonly alerts: readonly SilenceSourceAlert[];
  readonly failedSources: readonly SilenceSourceKind[];
}

export interface AbsorbedScriptsAudit {
  readonly absorbedIds: readonly string[];
  readonly stillActive: readonly string[];
  readonly clean: boolean;
}

const repoRoot = resolve(import.meta.dir, '../../..');
const defaultPolicyPath = join(repoRoot, 'graphs', 'policies', 'silence-watch-sources.yaml');
const validScriptSources = new Set(['mail', 'seats', 'release_phase', 'main_red']);
const msPerMinute = 60_000;

let cachedPolicy: SilenceSourcesPolicy | null = null;

function requirePositive(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(`silence-watch-sources policy: ${label} must be a positive number`);
  }
  return value;
}

function requireNonEmpty(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`silence-watch-sources policy: ${label} must be a non-empty string`);
  }
  return value.trim();
}

/** Load and validate graphs/policies/silence-watch-sources.yaml (fail-closed). */
export function loadSilenceSourcesPolicy(policyPath: string = defaultPolicyPath): SilenceSourcesPolicy {
  const raw = parseYaml(readFileSync(policyPath, 'utf8')) as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object') {
    throw new Error(`silence-watch-sources policy malformed: ${policyPath}`);
  }
  const version = requirePositive(raw.version, 'version');
  if (version !== 1) throw new Error(`silence-watch-sources policy: unsupported version ${version}`);

  const sources = raw.sources as Record<string, Record<string, unknown> | undefined> | undefined;
  if (!sources || !sources.mail || !sources.seats || !sources.release_phase || !sources.main_red || !sources.unread_proofs) {
    throw new Error('silence-watch-sources policy: missing required source sections (mail, seats, release_phase, main_red, unread_proofs)');
  }

  const rawScripts = raw.absorbed_hq_scripts;
  if (!Array.isArray(rawScripts) || rawScripts.length === 0) {
    throw new Error('silence-watch-sources policy: absorbed_hq_scripts must be a non-empty list');
  }
  const absorbedHqScripts: AbsorbedHqScript[] = rawScripts.map((entry, idx) => {
    const row = entry as Record<string, unknown>;
    const id = requireNonEmpty(row?.id, `absorbed_hq_scripts[${idx}].id`);
    const src = requireNonEmpty(row?.source, `absorbed_hq_scripts[${idx}].source`);
    if (!validScriptSources.has(src)) {
      throw new Error(`silence-watch-sources policy: invalid absorbed script source "${src}"`);
    }
    const replacement = requireNonEmpty(row?.replacement, `absorbed_hq_scripts[${idx}].replacement`);
    const status = requireNonEmpty(row?.status, `absorbed_hq_scripts[${idx}].status`);
    if (status !== 'absorbed') {
      throw new Error(`silence-watch-sources policy: absorbed script "${id}" must have status "absorbed"`);
    }
    return { id, source: src as AbsorbedHqScript['source'], replacement, status: 'absorbed' };
  });

  return {
    version,
    sources: {
      mail: {
        slaMin: requirePositive(sources.mail.sla_min, 'sources.mail.sla_min'),
        slaMinOp: requirePositive(sources.mail.sla_min_op, 'sources.mail.sla_min_op'),
        lookbackH: requirePositive(sources.mail.lookback_h, 'sources.mail.lookback_h'),
        owner: requireNonEmpty(sources.mail.owner, 'sources.mail.owner'),
      },
      seats: {
        readerWindowH: requirePositive(sources.seats.reader_window_h, 'sources.seats.reader_window_h'),
        stalledSupervisorSlaMin: requirePositive(sources.seats.stalled_supervisor_sla_min, 'sources.seats.stalled_supervisor_sla_min'),
        owner: requireNonEmpty(sources.seats.owner, 'sources.seats.owner'),
      },
      releasePhase: {
        silenceMin: requirePositive(sources.release_phase.silence_min, 'sources.release_phase.silence_min'),
        owner: requireNonEmpty(sources.release_phase.owner, 'sources.release_phase.owner'),
        escalateTo: requireNonEmpty(sources.release_phase.escalate_to, 'sources.release_phase.escalate_to'),
      },
      mainRed: {
        silenceMin: requirePositive(sources.main_red.silence_min, 'sources.main_red.silence_min'),
        owner: requireNonEmpty(sources.main_red.owner, 'sources.main_red.owner'),
        escalateTo: requireNonEmpty(sources.main_red.escalate_to, 'sources.main_red.escalate_to'),
      },
      unreadProofs: {
        silenceMin: requirePositive(sources.unread_proofs.silence_min, 'sources.unread_proofs.silence_min'),
        moreThan: requirePositive(sources.unread_proofs.more_than, 'sources.unread_proofs.more_than'),
        owner: requireNonEmpty(sources.unread_proofs.owner, 'sources.unread_proofs.owner'),
        escalateTo: requireNonEmpty(sources.unread_proofs.escalate_to, 'sources.unread_proofs.escalate_to'),
      },
    },
    absorbedHqScripts,
  };
}

export function defaultSilenceSourcesPolicy(): SilenceSourcesPolicy {
  cachedPolicy ??= loadSilenceSourcesPolicy();
  return cachedPolicy;
}

export const releasePhaseStatePath = (stateRoot: string): string => join(stateRoot, 'release-loop', 'phase-state.json');
export const mainRedStatePath = (stateRoot: string): string => join(stateRoot, 'land-rail', 'main-status.json');

/** Pure evaluator for release-phase silence (explicit hold is never counted as silence). */
export function evaluateReleasePhaseSilence(
  state: ReleasePhaseState | null,
  now: Date,
  policy: SilenceSourcesPolicy = defaultSilenceSourcesPolicy(),
): ReleasePhaseSilence | null {
  if (!state || !state.version?.trim() || !state.phase?.trim()) return null;
  const refIso = state.lastProgressAt?.trim() || state.enteredAt?.trim();
  const refMs = refIso ? Date.parse(refIso) : NaN;
  if (!Number.isFinite(refMs)) return null;
  const ageMin = Math.max(0, (now.getTime() - refMs) / msPerMinute);
  const held = Boolean(state.holdReason?.trim());
  const ownerSeat = state.ownerSeat?.trim() || policy.sources.releasePhase.escalateTo;
  const silent = !held && ageMin >= policy.sources.releasePhase.silenceMin;
  const summary = held
    ? `발행 ${state.version} 국면 ${state.phase} 보류 중(${state.holdReason!.trim()}) · ${Math.round(ageMin)}분`
    : silent
    ? `발행 ${state.version} 국면 ${state.phase} ${Math.round(ageMin)}분 무진행(SLA ${policy.sources.releasePhase.silenceMin}분 초과 · 담당 ${ownerSeat})`
    : `발행 ${state.version} 국면 ${state.phase} 정상(${Math.round(ageMin)}분)`;
  return {
    source: 'release-phase',
    version: state.version.trim(),
    phase: state.phase.trim(),
    ageMin,
    silent,
    held,
    ownerSeat,
    summary,
  };
}

/** Pure evaluator for main-branch red silence (claimed or active fix PR suppresses silent alert). */
export function evaluateMainRedSilence(
  state: MainRedState | null,
  now: Date,
  policy: SilenceSourcesPolicy = defaultSilenceSourcesPolicy(),
): MainRedSilence | null {
  if (!state || !['green', 'red', 'verify'].includes(state.status) || !state.head?.trim()) return null;
  const head = state.head.trim();
  const shortHead = head.slice(0, 12);
  const ownerSeat = state.claimedBy?.trim() || policy.sources.mainRed.escalateTo;
  const failingChecks = [...(state.failingChecks ?? [])].filter((c) => typeof c === 'string' && c.trim().length > 0);
  if (state.status === 'green') {
    return {
      source: 'main-red',
      status: 'green',
      head,
      ageMin: 0,
      silent: false,
      claimed: false,
      failingChecks: [],
      ownerSeat,
      summary: `main ${shortHead} 초록`,
    };
  }
  if (state.status === 'verify') {
    const ageMin = Math.max(0, (now.getTime() - Date.parse(state.mergedAt ?? '')) / msPerMinute);
    if (!Number.isFinite(ageMin)) return null;
    return { source: 'main-red', status: 'stale', head, ageMin, silent: ageMin >= policy.sources.mainRed.silenceMin, claimed: false, failingChecks, ownerSeat,
      summary: `main ${shortHead} 수리 #${state.fixPr} 합쳐짐 · 재확인 필요 · ${Math.round(ageMin)}분` };
  }
  const redMs = state.redSince ? Date.parse(state.redSince) : NaN;
  if (!Number.isFinite(redMs)) return null;
  const ageMin = Math.max(0, (now.getTime() - redMs) / msPerMinute);
  const claimed = Boolean(state.claimedBy?.trim() || (typeof state.fixPr === 'number' && state.fixPr > 0));
  const silent = !claimed && ageMin >= policy.sources.mainRed.silenceMin;
  const checkNote = failingChecks.length ? ` [${failingChecks.slice(0, 3).join(', ')}]` : '';
  const summary = claimed
    ? `main ${shortHead} 빨강 수리 진행 중(${state.claimedBy?.trim() || `PR #${state.fixPr}`}) · ${Math.round(ageMin)}분${checkNote}`
    : silent
    ? `main ${shortHead} 빨강 ${Math.round(ageMin)}분 방치(SLA ${policy.sources.mainRed.silenceMin}분 초과 · 수리 담당 없음${checkNote})`
    : `main ${shortHead} 빨강 ${Math.round(ageMin)}분(SLA ${policy.sources.mainRed.silenceMin}분 안${checkNote})`;
  return {
    source: 'main-red',
    status: 'red',
    head,
    ageMin,
    silent,
    claimed,
    failingChecks,
    ownerSeat,
    summary,
  };
}

/** Live state-root adapter: read <stateRoot>/release-loop/phase-state.json (fail-safe → null when absent/malformed). */
export function readReleasePhaseSilence(
  stateRoot: string,
  now: Date,
  policy: SilenceSourcesPolicy = defaultSilenceSourcesPolicy(),
): ReleasePhaseSilence | null {
  const path = releasePhaseStatePath(stateRoot);
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as ReleasePhaseState;
    return evaluateReleasePhaseSilence(parsed, now, policy);
  } catch {
    return null;
  }
}

/** Live state-root adapter: read <stateRoot>/land-rail/main-status.json (fail-safe → null when absent/malformed). */
export function readMainRedSilence(
  stateRoot: string,
  now: Date,
  policy: SilenceSourcesPolicy = defaultSilenceSourcesPolicy(),
): MainRedSilence | null {
  const path = mainRedStatePath(stateRoot);
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as MainRedState;
    return evaluateMainRedSilence(parsed, now, policy);
  } catch {
    return null;
  }
}

/** UNREAD-PROOFS-RAISE-AN-ALARM. S: a cell signs by its scene after a proof and two readings. C (12-30): the proofs went on, nobody read them for three hours, and
 *  every count that was watched looked busy. A: proven cells wait, and no reading came in for so long: one letter an hour. Unreadable = unknown, never quiet. */
export interface UnreadProofs { readonly waiting: number; readonly ageMin: number; readonly silent: boolean; readonly summary: string; readonly alert?: { readonly key: string; readonly to: string } }
const STORE_END_BYTES = 8 * 1024 * 1024; // not-policy: the newest proofs and readings of many hours
export function readUnreadProofs(stateRoot: string, now: Date, policy: SilenceSourcesPolicy = defaultSilenceSourcesPolicy()): UnreadProofs | null {
  const { silenceMin, moreThan, escalateTo } = policy.sources.unreadProofs;
  let book: { unread?: { n: number; since: number }; followUps?: Record<string, { why: string; since: number }> }, end = '';
  try { book = JSON.parse(readFileSync(join(stateRoot, 'loop-agents/grid/green-verify.json'), 'utf8')) as typeof book; } catch { return null; }
  // Good readings whose follow-up cell the board refuses sign nothing either (12-27 to 12-30: all of them were lost that way, and nobody heard of it).
  const refused = Object.entries(book.followUps ?? {}).sort(([, a], [, b]) => a.since - b.since), hour = Math.floor(now.getTime() / (60 * msPerMinute)), old = refused[0] ? (now.getTime() - refused[0][1].since) / msPerMinute : 0;
  if (refused.length && old >= silenceMin) return { waiting: refused.length, ageMin: old, silent: true, summary: `${refused.length} good readings wait for a follow-up cell for ${Math.round(old)} minutes, first ${refused[0]![0]}: ${refused[0]![1].why}`, alert: { key: `follow-ups-refused:${hour}`, to: escalateTo } };
  if (!book.unread) return { waiting: 0, ageMin: 0, silent: false, summary: 'no proven cell waits for a reading' };
  try {
    const fd = openSync(join(stateRoot, 'undo-records/cell-proofs.jsonl'), 'r');
    try { const size = fstatSync(fd).size, bytes = Buffer.alloc(Math.min(size, STORE_END_BYTES)); end = bytes.toString('utf8', 0, readSync(fd, bytes, 0, bytes.length, size - bytes.length)); } finally { closeSync(fd); }
  } catch { /* no store yet: the wait counts from its first cell */ }
  // The time a conversation is seen first: an old reading written once more is no reading (12-29: two old ones came again every few minutes, all day).
  const seen = new Set<string>(); let last = 0;
  for (const l of end.split('\n')) if (l.includes('"kind":"reading"')) try {
    const r = JSON.parse(l) as { at: string; readers: { conversation: string }[] }, key = r.readers.map(o => o.conversation).join(); if (!seen.has(key)) { seen.add(key); last = Date.parse(r.at) || last; }
  } catch { /* the cut first line */ }
  const ageMin = Math.max(0, (now.getTime() - Math.max(last, book.unread.since)) / msPerMinute), silent = book.unread.n > moreThan && ageMin >= silenceMin;
  return { waiting: book.unread.n, ageMin, silent, summary: `${book.unread.n} proven cells wait for a reading, the last one came ${Math.round(ageMin)} minutes ago${silent ? ': nobody reads. See green-command.yaml#readers' : ''}`,
    ...(silent ? { alert: { key: `unread-proofs:${hour}`, to: escalateTo } } : {}) };
}

/** Run all 4 observation source adapters with per-adapter fault isolation and emit sorted alerts. */
export function collectSilenceSources(
  now: Date,
  adapters: SilenceSourcesAdapters,
  policy: SilenceSourcesPolicy = defaultSilenceSourcesPolicy(),
): SilenceSourcesSnapshot {
  const failedSources: SilenceSourceKind[] = [];
  const safe = <T>(kind: SilenceSourceKind, fn: ((n: Date) => T | null) | undefined): T | null => {
    if (!fn) return null;
    try {
      const value = fn(now);
      if (value === null) failedSources.push(kind);
      return value;
    } catch {
      failedSources.push(kind);
      return null;
    }
  };

  const mail = safe('mail', adapters.mail);
  const seats = safe('seats', adapters.seats);
  const releasePhase = safe('release-phase', adapters.releasePhase);
  const mainRed = safe('main-red', adapters.mainRed);

  const alerts: SilenceSourceAlert[] = [];
  if (mail && mail.overdueCount > 0) {
    alerts.push({
      id: 'silence:mail',
      source: 'mail',
      ageMin: mail.oldestAgeMin,
      ownerSeat: policy.sources.mail.owner,
      summary: `미결 요청 ${mail.overdueCount}통(가장 오래된 ${Math.round(mail.oldestAgeMin)}분)`,
    });
  }
  if (seats) {
    for (const addr of seats.dormantRecipients) {
      alerts.push({
        id: `silence:seat-dormant:${addr}`,
        source: 'seats',
        ageMin: policy.sources.seats.readerWindowH * 60,
        ownerSeat: policy.sources.seats.owner,
        summary: `잠든 수신처 ${addr} (읽는 몸 없음)`,
      });
    }
    for (const sup of seats.stalledSupervisors) {
      if (sup.ageMin >= policy.sources.seats.stalledSupervisorSlaMin) {
        alerts.push({
          id: `silence:supervisor:${sup.name}`,
          source: 'seats',
          ageMin: sup.ageMin,
          ownerSeat: policy.sources.seats.owner,
          summary: `감독자 ${sup.name} 정적 ${Math.round(sup.ageMin)}분`,
        });
      }
    }
  }
  if (releasePhase?.silent) {
    alerts.push({
      id: `silence:release-phase:${releasePhase.version}:${releasePhase.phase}`,
      source: 'release-phase',
      ageMin: releasePhase.ageMin,
      ownerSeat: releasePhase.ownerSeat,
      summary: releasePhase.summary,
    });
  }
  if (mainRed?.silent) {
    alerts.push({
      id: `silence:main-red:${mainRed.head.slice(0, 12)}`,
      source: 'main-red',
      ageMin: mainRed.ageMin,
      ownerSeat: mainRed.ownerSeat,
      summary: mainRed.summary,
    });
  }

  alerts.sort((a, b) => b.ageMin - a.ageMin || a.id.localeCompare(b.id));
  return { at: now.toISOString(), mail, seats, releasePhase, mainRed, alerts, failedSources };
}

/** Verify that no standalone HQ silence script already absorbed into silence-watch-sources remains active. */
export function auditAbsorbedSilenceScripts(
  activeScriptNames: readonly string[],
  policy: SilenceSourcesPolicy = defaultSilenceSourcesPolicy(),
): AbsorbedScriptsAudit {
  const absorbedIds = policy.absorbedHqScripts.map((s) => s.id);
  const normalizedActive = activeScriptNames.map((n) => n.trim().toLowerCase());
  const stillActive = absorbedIds.filter((id) =>
    normalizedActive.some((name) => name === id || name.includes(id)),
  );
  return { absorbedIds, stillActive, clean: stillActive.length === 0 };
}
