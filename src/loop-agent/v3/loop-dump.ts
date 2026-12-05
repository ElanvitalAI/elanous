// LOOP-DUMP (대표 12-01 17:0x «조율자들의 활동을 한 번에 알 수 있는, 주요 루프 에이전트 포함해서 덤프 기능 만들어주세요. 특히 루프 에이전트
// 활동 덤프가 기능이 많이 떨어지는 것 같습니다. 탭 수준의 디버깅 정보가 나오도록 해주세요.»)
//
// S: `els dump` saves every pane's screen; a loop agent's pane is `eln loop view <agent>` — one screen of status · KPI · recent
//    cases. «What did it observe, what did it decide on which ref, which action ran (rights check · exec rc), and what is it stuck
//    on right now» was spread over six ledgers nobody reads together.
// C: every fact is already in a first-class ledger — the agent home (journal/<day>.jsonl · cases.jsonl · last-tick.json ·
//    state.json · speak.jsonl) · the trigger registry (graph-trigger-registry.db · fires) · the rights exec ledger
//    (agent-rights/exec.jsonl) · the msg store · incidents (kit/incident) · `elanous logs`. The coordinators are declared, never
//    listed in code: every agent.yaml (readAgents) ⊕ the liaison-map actors (kind loop · or a seat that supervises someone).
// Q: one read-only dump, per agent one tab-level debug page, one index with a «why is it not moving» line per row?
// A: this module — `readAgentFacts` (file IO · fail-open per source into «모름») → `buildAgentDump` (pure: timeline · inbox ·
//    KPI trend · voice · triggers) → `diagnoseBlocker` (pure: the one blocker line) → `renderAgentMd` / `renderIndexMd` (pure).
//    The numbers (stall suspicion · windows · rows · masks) are graphs/policies/loop-dump.yaml. CLI = loop-dump-cli.ts.
//
// 세 얼굴: 관측 = `eln loop dump` → ~/.elanous/loop-dumps/<at>/{index.md,index.json,<id>.md,<id>.json} / 판단 근거 = diagnoseBlocker
//   (level · lint · trigger fire status · liveness vs cadence · last-tick refused/failed/deferred · voice budget · unread age) /
//   수복과 인계 = the blocker line names the trigger · the refused action · the L0 seat; the dump itself writes nothing else.
import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import type { Job } from '../../kit/gate-desk/index.js';
import type { LoopLiveness } from './loop-view.js';

// ── policy (graphs/policies/loop-dump.yaml) ──────────────────────────────────────────────────────────────────────────

/** The unreadable-source name loop-dump-cli pushes when the trigger registry cannot be opened. */
export const REGISTRY_SOURCE = '트리거 레지스트리';
export interface LoopDumpPolicy {
  readonly sinceDefaultMin: number; readonly timelineRows: number; readonly mailRows: number; readonly fireRows: number; readonly childJobRows: number; readonly tailBytes: number;
  readonly stallSuspectMin: number; readonly unreadOldMin: number; readonly voiceWindowMin: number; readonly excerptChars: number;
  readonly logRows: number; readonly logsTimeoutSec: number; readonly remoteTimeoutSec: number;
  readonly mask: readonly string[];
  /** argv of the dump on a remote host (`--hosts`) — its installed CLI. */
  readonly remoteCommand: readonly string[];
}
const FIELDS: ReadonlyArray<readonly [Exclude<keyof LoopDumpPolicy, 'mask' | 'remoteCommand'>, string]> = [
  ['sinceDefaultMin', 'since_default_min'], ['timelineRows', 'timeline_rows'], ['mailRows', 'mail_rows'], ['fireRows', 'fire_rows'], ['childJobRows', 'child_job_rows'], ['tailBytes', 'tail_bytes'],
  ['stallSuspectMin', 'stall_suspect_min'], ['unreadOldMin', 'unread_old_min'], ['voiceWindowMin', 'voice_window_min'], ['excerptChars', 'excerpt_chars'],
  ['logRows', 'log_rows'], ['logsTimeoutSec', 'logs_timeout_sec'], ['remoteTimeoutSec', 'remote_timeout_sec'],
];

/** Parse the pack; a missing / non-positive number throws naming the field (no silent default). */
export function parseLoopDumpPolicy(text: string): LoopDumpPolicy {
  const raw = parse(text) as { version?: unknown; dump?: Record<string, unknown>; mask?: unknown } | null;
  if (!raw || typeof raw !== 'object' || raw.version !== 1) throw new Error('loop-dump policy: version must be 1');
  const d = raw.dump ?? {};
  const out: Record<string, unknown> = {};
  for (const [key, field] of FIELDS) {
    const n = d[field];
    if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) throw new Error(`loop-dump policy: dump.${field} must be a positive number`);
    out[key] = n;
  }
  const mask = Array.isArray(raw.mask) ? raw.mask.filter((m): m is string => typeof m === 'string' && m.length > 0) : [];
  for (const m of mask) { try { new RegExp(m, 'iu'); } catch { throw new Error(`loop-dump policy: mask «${m}» is not a valid pattern`); } }
  out.mask = mask;
  const rc = typeof d.remote_command === 'string' ? d.remote_command.trim().split(/\s+/u).filter(Boolean) : [];
  if (!rc.length) throw new Error('loop-dump policy: dump.remote_command must be a command line');
  out.remoteCommand = rc;
  return out as unknown as LoopDumpPolicy;
}
export const loopDumpPolicyPath = (root = resolve(import.meta.dir, '../../..')): string => join(root, 'graphs', 'policies', 'loop-dump.yaml');
export function loadLoopDumpPolicy(path = loopDumpPolicyPath()): LoopDumpPolicy {
  if (!existsSync(path)) throw new Error(`loop-dump policy missing: ${path}`);
  return parseLoopDumpPolicy(readFileSync(path, 'utf8'));
}

/** Mask every secret pattern (policy ⊕ extra) in one text. Pure. */
export function maskText(text: string, patterns: readonly string[]): string {
  let out = text;
  for (const m of patterns) { try { out = out.replace(new RegExp(m, 'giu'), '«masked»'); } catch { /* the policy parser refuses a bad pattern */ } }
  return out;
}

/** Mask every string inside a JSON-shaped value (keys kept) — the JSON stays valid whatever the patterns match. Pure. */
export function maskDeep(v: unknown, patterns: readonly string[]): unknown {
  if (typeof v === 'string') return maskText(v, patterns);
  if (Array.isArray(v)) return v.map(x => maskDeep(x, patterns));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, maskDeep(x, patterns)]));
  return v;
}

/** «30m» · «2h» · «1d» · a bare number = minutes · an ISO time (minutes before `now`). null = unreadable. Pure. */
export function parseSinceMin(v: string | undefined, now: Date): number | null {
  if (!v) return null;
  const m = /^(\d+(?:\.\d+)?)\s*([smhd]?)$/u.exec(v.trim());
  if (m) {
    const n = Number(m[1]); const unit = m[2] || 'm';
    const min = unit === 's' ? n / 60 : unit === 'h' ? n * 60 : unit === 'd' ? n * 1440 : n;
    return min > 0 ? min : null;
  }
  const t = Date.parse(v);
  return Number.isFinite(t) && t < now.getTime() ? (now.getTime() - t) / 60_000 : null;
}

// ── raw facts (what the ledgers say · every field may be «모름» = null) ─────────────────────────────────────────────────

export interface JournalRow { readonly at: string; readonly status: string; readonly action: string; readonly target?: string; readonly what?: string; readonly why?: string; readonly evidence?: readonly string[]; readonly source?: string; readonly by?: string }
export interface CaseRow { readonly at: string; readonly kind: string; readonly subject: string; readonly why: string; readonly refs?: readonly string[]; readonly decidedBy?: string; readonly extra?: Record<string, unknown> }
export interface ExecRow { readonly at: string; readonly agent: string; readonly by?: string; readonly profile?: string; readonly unit?: string; readonly argv: readonly string[]; readonly rc: number | null; readonly ms?: number; readonly why?: string; readonly out?: string; readonly ref?: string }
export interface TriggerFact { readonly graphId: string; readonly stage: string; readonly lastStatus: string | null; readonly lastAt: string | null; readonly lastWindow: string | null; readonly schedule: string }
export interface FireFact { readonly graphId: string; readonly window: string; readonly status: string; readonly attempt: number; readonly dispatchedAt: string | null; readonly nextRetryAt: string | null; readonly error: string | null }
export interface LastTick {
  readonly at: string | null; readonly acted: readonly string[]; readonly refused: readonly string[]; readonly failed: readonly string[]; readonly deferred: readonly string[];
  readonly kpiLine: string | null; readonly kpiOk: boolean | null;
  readonly budget?: { readonly limitSec: number; readonly usedSec: number; readonly deferredRuns: number } | null;
  readonly desk?: { readonly submitted: number; readonly done: number; readonly stale: number; readonly resubmitted: number; readonly failed: number } | null;
}
export interface ChildRunFact {
  readonly key: string; readonly kind: string; readonly by: string; readonly cell: string | null; readonly head: string | null; readonly host: string | null;
  readonly status: string; readonly attempt: number; readonly queuedAt: string; readonly startedAt: string | null; readonly endedAt: string | null; readonly updatedAt: string;
  readonly rc: number | null; readonly why: string | null; readonly receiptPath: string | null;
}
export interface ChildRunRow {
  readonly launchKey: string; readonly kind: string; readonly cell: string | null; readonly head: string | null; readonly host: string | null;
  readonly status: string; readonly attempt: number; readonly ageMin: number | null; readonly queuedAt: string; readonly startedAt: string | null; readonly endedAt: string | null;
  readonly rc: number | null; readonly why: string | null; readonly receiptPath: string | null;
}
export function childRunFactFromJob(
  job: Pick<Job, 'key' | 'kind' | 'by' | 'params' | 'status' | 'attempt' | 'queuedAt' | 'startedAt' | 'endedAt' | 'updatedAt' | 'host' | 'result'>,
): ChildRunFact {
  return {
    key: job.key, kind: job.kind, by: job.by,
    cell: job.params.cell ?? job.params.scene ?? null,
    head: job.params.head ?? job.params.build ?? null,
    host: job.host ?? null,
    status: job.status, attempt: job.attempt,
    queuedAt: job.queuedAt, startedAt: job.startedAt ?? null, endedAt: job.endedAt ?? null, updatedAt: job.updatedAt,
    rc: job.result?.rc ?? null, why: job.result?.why ?? null, receiptPath: job.result?.receiptPath ?? null,
  };
}
export interface MailRowFact { readonly id: number; readonly at: string; readonly peer: string; readonly kind: string | null; readonly body: string }
/** `unread` = what the agent owes an answer (a loop agent: its own-inbox door's pending mail · a seat: the ledger's unacked) ·
 *  `ledgerUnread` = the msg ledger's unacked count (the `els ls` number — a loop agent folds instead of acking, so it only grows). */
export interface MailFact { readonly unread: number; readonly oldestUnreadAt: string | null; readonly unreadRows: readonly MailRowFact[]; readonly sent: readonly MailRowFact[]; readonly ledgerUnread?: number | null }
export interface IncidentFact { readonly key: string; readonly state: string; readonly severity: string; readonly holder: string; readonly owner: string; readonly since: string; readonly detail: string }
export interface SpeakRow { readonly at: string; readonly channel?: string; readonly text?: string; readonly refused?: string; readonly message?: string }
export interface LogRow { readonly at: string; readonly level: string; readonly category: string; readonly event: string; readonly text: string }

export interface AgentFacts {
  readonly id: string; readonly address: string; readonly name: string; readonly host: string;
  readonly space: string; readonly l0: string; readonly rank: string | null;
  readonly level: string; readonly levelBy: string; readonly liveness: LoopLiveness;
  readonly lastTickAt: string | null; readonly cadenceMin: number; readonly staleAfterMin: number;
  /** agent.yaml lint refusal (first error) · null = fine. */
  readonly refused: string | null;
  /** turnsPerHour = agent.yaml budget.llm_turns_per_hour (the v3 judge's gate) · voicePerHourMax = voice.per_hour_max (a metric, never a gate). */
  readonly llm: { readonly voiceModel: string | null; readonly turnsPerHour: number | null; readonly voicePerHourMax: number | null };
  /** v3/state.json llmTurns (epoch ms) — the judge LLM turns the budget counts. */
  readonly judgeTurnsMs: readonly number[] | null;
  readonly rightsProfile: string | null;
  readonly kpis: ReadonlyArray<{ readonly line: string; readonly ok: boolean | null }>;
  readonly kpiHistory: ReadonlyArray<{ readonly at: string; readonly v: number | null }> | null;
  readonly triggers: readonly TriggerFact[];
  readonly fires: readonly FireFact[];
  readonly journal: readonly JournalRow[] | null;
  readonly cases: readonly CaseRow[] | null;
  readonly exec: readonly ExecRow[] | null;
  readonly lastTick: LastTick | null;
  readonly childRuns?: readonly ChildRunFact[] | null;
  /** JUDGE-SCALE-OUT-WIRE: the scale-out dispatcher's one line (last-scale.json · capsules · hosts · queue age) · absent = no scale: */
  readonly scale?: string | null;
  readonly voiceTurnsMs: readonly number[] | null;
  readonly speak: readonly SpeakRow[] | null;
  readonly mail: MailFact | null;
  readonly incidents: readonly IncidentFact[] | null;
  readonly logs: readonly LogRow[] | null;
  /** Sources that could not be read (name: why) — shown, never hidden as a false 0. */
  readonly unreadable: readonly string[];
}

// ── the dump (pure over the facts) ───────────────────────────────────────────────────────────────────────────────────

export type BlockerCode = 'off' | 'broken' | 'retry-wait' | 'stalled' | 'denied' | 'budget' | 'failed' | 'deferred' | 'backlog' | 'idle-breach' | 'no-input' | 'ok';
export interface Blocker { readonly code: BlockerCode; readonly line: string }

export interface TimelineRow {
  readonly at: string;
  /** journal = an action row · case = a decision/voice case · exec = a rights-profile command · fire = a trigger fire. */
  readonly source: 'journal' | 'case' | 'exec' | 'fire';
  readonly status: string; readonly what: string; readonly why: string;
  readonly refs: readonly string[]; readonly rc: number | null; readonly error: string | null;
}

export interface AgentDump {
  readonly v: 1; readonly kind: 'loop'; readonly at: string; readonly sinceMin: number;
  readonly identity: {
    readonly id: string; readonly address: string; readonly name: string; readonly host: string; readonly space: string; readonly l0: string; readonly rank: string | null;
    readonly level: string; readonly levelBy: string; readonly liveness: LoopLiveness; readonly lastTickAt: string | null; readonly lastTickAgeMin: number | null;
    readonly cadenceMin: number; readonly staleAfterMin: number; readonly refused: string | null; readonly rightsProfile: string | null;
    readonly llm: { readonly voiceModel: string | null; readonly turnsPerHour: number | null; readonly modelsUsed: readonly string[] };
  };
  readonly triggers: ReadonlyArray<TriggerFact & { readonly fires: readonly FireFact[] }>;
  readonly timeline: readonly TimelineRow[];
  /** refused = the agent's own «거절» rows (journal · a judgement) · denied = an action the rights check refused (case refused:*). */
  readonly counts: { readonly acted: number; readonly refused: number; readonly denied: number; readonly failed: number; readonly deferred: number; readonly execs: number; readonly execFailed: number };
  readonly lastAction: { readonly at: string; readonly what: string; readonly ageMin: number } | null;
  readonly lastTick: LastTick | null;
  readonly childRuns: readonly ChildRunRow[] | null;
  readonly scale: string | null;
  readonly inbox: {
    readonly unread: number | null; readonly ledgerUnread: number | null; readonly oldestUnreadMin: number | null; readonly answered: number | null; readonly escalated: number | null;
    readonly unreadRows: readonly MailRowFact[]; readonly sent: readonly MailRowFact[]; readonly bus: readonly SpeakRow[];
  };
  readonly kpi: { readonly lines: ReadonlyArray<{ readonly line: string; readonly ok: boolean | null }>; readonly breached: boolean;
    readonly trend: { readonly first: number | null; readonly last: number | null; readonly n: number; readonly dir: '↑' | '↓' | '→' | '?' } };
  readonly incidents: readonly IncidentFact[] | null;
  readonly voice: { readonly turns: number | null; readonly windowMin: number; readonly perHourMax: number | null; readonly judgeTurns: number | null; readonly judgeBudgetPerHour: number | null; readonly failures: number | null; readonly tokens: null; readonly latency: null };
  readonly logs: readonly LogRow[] | null;
  readonly blocker: Blocker;
  readonly stallSuspect: string | null;
  readonly unreadable: readonly string[];
}

const ms = (iso: string | null | undefined): number => (iso ? Date.parse(iso) : NaN);
const ageMin = (iso: string | null | undefined, now: Date): number | null => { const t = ms(iso); return Number.isFinite(t) ? Math.max(0, Math.round((now.getTime() - t) / 60_000)) : null; };
const firstLine = (s: string | null | undefined, n: number): string => { const l = (s ?? '').split('\n').map(x => x.trim()).find(Boolean) ?? ''; return l.length > n ? `${l.slice(0, n - 1)}…` : l; };
const hhmm = (iso: string): string => { const d = new Date(iso); return Number.isFinite(d.getTime()) ? `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` : iso; };

/** One agent's dump from its facts (pure: no IO · `now` given). */
export function buildAgentDump(f: AgentFacts, now: Date, policy: LoopDumpPolicy, sinceMin: number): AgentDump {
  const from = now.getTime() - sinceMin * 60_000;
  const inWin = (iso: string | null | undefined): boolean => { const t = ms(iso); return Number.isFinite(t) && t >= from && t <= now.getTime() + 60_000; };
  const x = (s: string | null | undefined): string => firstLine(s, policy.excerptChars);
  const timeline: TimelineRow[] = [];
  for (const j of f.journal ?? []) if (inWin(j.at)) {
    timeline.push({ at: j.at, source: 'journal', status: j.status, what: `${j.action}${j.target ? ` ${j.target}` : ''}${j.what && j.what !== j.target ? ` — ${x(j.what)}` : ''}`,
      why: x(j.why), refs: [...(j.evidence ?? [])], rc: null, error: j.status === 'failed' ? x(j.what) : null });
  }
  const journaled = new Set((f.journal ?? []).flatMap(j => (j.evidence ?? []).filter(e => e.startsWith('case:'))));
  for (const c of f.cases ?? []) if (inWin(c.at) && !journaled.has(`case:${f.id}@${c.at}`)) {
    const acts = Array.isArray(c.extra?.actions) ? (c.extra!.actions as unknown[]).map(String) : [];
    const refusedAct = acts.find(a => a.startsWith('refused'));
    timeline.push({ at: c.at, source: 'case', status: refusedAct ? 'denied' : c.kind, what: `${c.kind} ${c.subject}${acts.length ? ` → ${acts.join(', ')}` : ''}`,
      why: x(c.why), refs: [...(c.refs ?? [])], rc: null, error: refusedAct ? `행동권 거부(${refusedAct})` : null });
  }
  for (const e of f.exec ?? []) if (inWin(e.at)) {
    timeline.push({ at: e.at, source: 'exec', status: e.rc === 0 ? 'ok' : e.rc === null ? 'timeout' : `rc=${e.rc}`, what: `run «${x(e.argv.join(' '))}»${e.profile ? ` (프로필 ${e.profile})` : ''}`,
      why: x(e.why), refs: e.ref ? [e.ref] : [], rc: e.rc, error: e.rc === 0 ? null : x(e.out) || null });
  }
  for (const r of f.fires) if (inWin(r.dispatchedAt ?? r.window)) {
    timeline.push({ at: r.dispatchedAt ?? r.window, source: 'fire', status: r.status, what: `trigger ${r.graphId} 창 ${r.window} 시도 ${r.attempt}`,
      why: r.nextRetryAt ? `다음 재시도 ${r.nextRetryAt}` : '', refs: [], rc: null, error: r.error ? x(r.error) : null });
  }
  timeline.sort((a, b) => ms(b.at) - ms(a.at));
  const winJournal = (f.journal ?? []).filter(j => inWin(j.at));
  const winExec = (f.exec ?? []).filter(e => inWin(e.at));
  const winCases = (f.cases ?? []).filter(c => inWin(c.at));
  const countStatus = (s: string): number => winJournal.filter(j => j.status === s).length;
  const caseRefused = winCases.filter(c => Array.isArray(c.extra?.actions) && (c.extra!.actions as unknown[]).some(a => String(a).startsWith('refused'))).length;
  const counts = { acted: countStatus('acted'), refused: countStatus('refused'), denied: caseRefused, failed: countStatus('failed'), deferred: countStatus('deferred'),
    execs: winExec.length, execFailed: winExec.filter(e => e.rc !== 0).length };
  const act = [...winJournal.filter(j => j.status === 'acted').map(j => ({ at: j.at, what: `${j.action}${j.target ? ` ${j.target}` : ''}` })),
    ...winExec.filter(e => e.rc === 0).map(e => ({ at: e.at, what: `run ${x(e.argv.slice(0, 3).join(' '))}` })),
    ...winCases.filter(c => c.kind === 'voice').map(c => ({ at: c.at, what: `voice ${c.subject}` }))].sort((a, b) => ms(b.at) - ms(a.at))[0];
  const lastAction = act ? { ...act, ageMin: ageMin(act.at, now) ?? 0 } : null;
  const models = [...new Set(winCases.map(c => c.extra?.model).filter((m): m is string => typeof m === 'string' && m.length > 0))];
  const voiceFrom = now.getTime() - policy.voiceWindowMin * 60_000;
  const voiceTurns = f.voiceTurnsMs ? f.voiceTurnsMs.filter(t => t >= voiceFrom && t <= now.getTime()).length : null;
  const judgeTurns = f.judgeTurnsMs ? f.judgeTurnsMs.filter(t => t >= voiceFrom && t <= now.getTime()).length : null;
  const voiceFailures = f.speak ? f.speak.filter(s => inWin(s.at) && !!s.refused).length : null;
  const hist = (f.kpiHistory ?? []).filter(h => inWin(h.at) && typeof h.v === 'number');
  const first = hist.length ? hist[0]!.v : null; const last = hist.length ? hist[hist.length - 1]!.v : null;
  const dir = first === null || last === null ? '?' : last > first ? '↑' : last < first ? '↓' : '→';
  const breached = f.kpis.some(k => k.ok === false);
  const answered = f.cases ? winCases.filter(c => c.kind === 'voice' && c.extra?.escalated !== true).length : null;
  const escalated = f.cases ? winCases.filter(c => c.kind === 'voice' && c.extra?.escalated === true).length : null;
  const triggers = f.triggers.map(t => ({ ...t, fires: f.fires.filter(r => r.graphId === t.graphId).sort((a, b) => b.window.localeCompare(a.window)).slice(0, policy.fireRows) }));
  const childOrder = (status: string): number => (status === 'running' ? 0 : status === 'queued' ? 1 : 2);
  const childTs = (c: ChildRunFact): number => {
    const t = ms(c.updatedAt || c.endedAt || c.startedAt || c.queuedAt);
    return Number.isFinite(t) ? t : -Infinity;
  };
  const childRuns: readonly ChildRunRow[] | null = f.childRuns === null ? null
    : f.childRuns === undefined ? []
    : [...f.childRuns]
      .filter(c => c.status === 'running' || c.status === 'queued' || inWin(c.endedAt || c.updatedAt || c.startedAt || c.queuedAt))
      .sort((a, b) => {
        const oa = childOrder(a.status), ob = childOrder(b.status);
        if (oa !== ob) return oa - ob;
        const ta = childTs(a), tb = childTs(b);
        if (ta !== tb) return tb - ta;
        return a.key.localeCompare(b.key);
      })
      .slice(0, policy.childJobRows)
      .map(c => ({
        launchKey: c.key, kind: c.kind, cell: c.cell, head: c.head, host: c.host,
        status: c.status, attempt: c.attempt,
        ageMin: ageMin(c.startedAt || c.queuedAt, now),
        queuedAt: c.queuedAt, startedAt: c.startedAt, endedAt: c.endedAt,
        rc: c.rc, why: c.why, receiptPath: c.receiptPath,
      }));
  const base = {
    v: 1 as const, kind: 'loop' as const, at: now.toISOString(), sinceMin,
    identity: { id: f.id, address: f.address, name: f.name, host: f.host, space: f.space, l0: f.l0, rank: f.rank, level: f.level, levelBy: f.levelBy, liveness: f.liveness,
      lastTickAt: f.lastTickAt, lastTickAgeMin: ageMin(f.lastTickAt, now), cadenceMin: f.cadenceMin, staleAfterMin: f.staleAfterMin, refused: f.refused,
      rightsProfile: f.rightsProfile, llm: { voiceModel: f.llm.voiceModel, turnsPerHour: f.llm.turnsPerHour, modelsUsed: models } },
    triggers, timeline: timeline.slice(0, policy.timelineRows), counts, lastAction, lastTick: f.lastTick, scale: f.scale ?? null, childRuns,
    inbox: { unread: f.mail ? f.mail.unread : null, ledgerUnread: f.mail?.ledgerUnread ?? null, oldestUnreadMin: f.mail ? ageMin(f.mail.oldestUnreadAt, now) : null, answered, escalated,
      unreadRows: (f.mail?.unreadRows ?? []).slice(0, policy.mailRows), sent: (f.mail?.sent ?? []).slice(0, policy.mailRows),
      bus: (f.speak ?? []).filter(s => inWin(s.at)).slice(-policy.mailRows).reverse() },
    kpi: { lines: f.kpis, breached, trend: { first, last, n: hist.length, dir: dir as '↑' | '↓' | '→' | '?' } },
    incidents: f.incidents,
    voice: { turns: voiceTurns, windowMin: policy.voiceWindowMin, perHourMax: f.llm.voicePerHourMax, judgeTurns, judgeBudgetPerHour: f.llm.turnsPerHour, failures: voiceFailures, tokens: null, latency: null },
    logs: f.logs ? f.logs.slice(0, policy.logRows) : null,
    unreadable: f.unreadable,
  };
  const blocker = diagnoseBlocker(base, f.fires, now, policy);
  return { ...base, blocker, stallSuspect: stallSuspicion(base, blocker, policy) };
}

type DumpBase = Omit<AgentDump, 'blocker' | 'stallSuspect'>;

/** The one «why is it not moving» line — first match wins (pure). */
export function diagnoseBlocker(d: DumpBase, fires: readonly FireFact[], now: Date, policy: LoopDumpPolicy): Blocker {
  const id = d.identity;
  const x = (s: string | null | undefined): string => firstLine(s, policy.excerptChars);
  if (id.level === 'off') return { code: 'off', line: `꺼짐 — level off (${id.levelBy}) · 되살림 = eln loop promote ${id.id}` };
  if (id.refused) return { code: 'broken', line: `고장 — agent.yaml 거부: ${x(id.refused)}` };
  // the agent's own wake trigger (triggers[0]) speaks first — a supervised graph's fire is not this agent's tick
  const own = d.triggers[0] ? fires.filter(r => r.graphId === d.triggers[0]!.graphId) : [];
  const latest = [...(own.length ? own : fires)].sort((a, b) => b.window.localeCompare(a.window))[0];
  if (latest?.status === 'exception') return { code: 'broken', line: `고장 — 트리거 ${latest.graphId} exception(창 ${latest.window} · 시도 ${latest.attempt}): ${x(latest.error) || '오류 문구 없음'}` };
  if (latest?.status === 'retry-wait') {
    const left = latest.nextRetryAt ? Math.round((ms(latest.nextRetryAt) - now.getTime()) / 60_000) : null;
    const when = latest.nextRetryAt ? `${hhmm(latest.nextRetryAt)}(${left !== null && left < 0 ? `${-left}분 지남 — 재시도가 안 일어남` : `${left}분 뒤`})` : '모름';
    // the reason is the newest error of this trigger's fires (a fresh retry-wait row carries none yet)
    const why = latest.error ?? [...(own.length ? own : fires)].sort((a, b) => b.window.localeCompare(a.window)).find(r => r.error)?.error ?? null;
    return { code: 'retry-wait', line: `재시도 대기 — 트리거 ${latest.graphId} 창 ${latest.window.slice(11, 16)}Z 시도 ${latest.attempt} · 다음 ${when} · 이유 ${x(why) || '모름'}` };
  }
  // CORE-ELAN-DUTY-SLA-RECOVERY (12-05 dump 23:44Z): a registry the dump could not read is «등록 여부 모름», never «등록된 트리거 없음»
  // (GUARDIAN was registered and firing; the read-only open failed and the line sent people looking for a missing trigger).
  const noTrigger = d.unreadable.includes(REGISTRY_SOURCE) ? ' · 트리거 레지스트리 못 읽음(등록 여부 모름)' : ' · 등록된 트리거 없음';
  if (id.liveness === 'stalled') {
    const t = d.triggers[0];
    const runFor = t && (t.lastStatus === 'running' || t.lastStatus === 'dispatched') ? ageMin(t.lastAt, now) : null;
    if (runFor !== null && runFor <= id.staleAfterMin) return { code: 'ok', line: `도는 중 — 트리거 ${t!.graphId} ${t!.lastStatus} ${runFor}분째 · 마지막 끝난 틱 ${id.lastTickAgeMin}분 전` };
    return { code: 'stalled', line: `멈춤 — 마지막 틱 ${id.lastTickAgeMin}분 전(기준 ${Math.round(id.staleAfterMin)}분)${t ? ` · 트리거 ${t.graphId} ${t.stage} 마지막 ${t.lastStatus ?? '없음'}${t.lastAt ? ` ${hhmm(t.lastAt)}` : ''}` : noTrigger} · L0 ${id.l0}` };
  }
  if (id.liveness === 'never') return { code: 'stalled', line: `한 번도 안 돎 — 틱 기록 없음${d.triggers.length ? ` · 트리거 ${d.triggers.map(t => `${t.graphId}(${t.stage})`).join(', ')}` : noTrigger}` };
  const lt = d.lastTick;
  // denied = the last tick refused something, or the newest action-shaped row (journal · case · exec) is a refusal
  const newest = d.timeline.find(r => r.source !== 'fire');
  const refusedNow = lt?.refused[0] ?? (newest?.status === 'denied' ? newest.error ?? newest.what : undefined);
  if (refusedNow) return { code: 'denied', line: `권한 거부 — ${x(refusedNow)}${d.counts.denied > 1 ? ` 외 ${d.counts.denied - 1}건(창 안)` : ''} · 행동권 프로필 ${id.rightsProfile ?? '없음'}` };
  const v = d.voice;
  if (v.judgeTurns !== null && v.judgeBudgetPerHour !== null && v.judgeBudgetPerHour > 0 && v.judgeTurns >= v.judgeBudgetPerHour) return { code: 'budget', line: `예산 — 판단 LLM 턴 ${v.judgeTurns}/${v.judgeBudgetPerHour}(최근 ${v.windowMin}분 · budget.llm_turns_per_hour) 소진 · 규칙만으로 돎 · 미답 ${d.inbox.unread ?? '?'}` };
  if (lt?.failed.length) return { code: 'failed', line: `실패 — ${x(lt.failed[0])}${lt.failed.length > 1 ? ` 외 ${lt.failed.length - 1}` : ''}` };
  if (d.lastAction === null || d.lastAction.ageMin > policy.stallSuspectMin) {
    if (d.inbox.unread && d.inbox.oldestUnreadMin !== null && d.inbox.oldestUnreadMin > policy.unreadOldMin) return { code: 'backlog', line: `미답 쌓임 — ${d.inbox.unread}통 · 가장 오래 ${d.inbox.oldestUnreadMin}분 · 창 안 행동 ${d.lastAction ? `마지막 ${d.lastAction.ageMin}분 전` : '0'}` };
    if (lt?.deferred.length) return { code: 'deferred', line: `보류 — ${x(lt.deferred[0])}` };
    if (d.kpi.breached) return { code: 'idle-breach', line: `KPI 위반인데 행동 ${d.lastAction ? `${d.lastAction.ageMin}분 없음` : '0(창 안)'} — ${x(d.kpi.lines.find(k => k.ok === false)?.line)}` };
    return { code: 'no-input', line: `입력 없음 — 창 안 행동 ${d.lastAction ? `마지막 ${d.lastAction.ageMin}분 전` : '0'} · 미답 ${d.inbox.unread ?? '?'} · KPI ${d.kpi.lines.length ? '충족' : '없음'}` };
  }
  if (lt?.deferred.length && !lt.acted.length) return { code: 'deferred', line: `보류 — ${x(lt.deferred[0])}` };
  return { code: 'ok', line: `정상 — 마지막 행동 ${d.lastAction.ageMin}분 전 · ${x(d.lastAction.what)}` };
}

/** «멈춤 의심» warning for the index (null = none). Pure. */
export function stallSuspicion(d: DumpBase, b: Blocker, policy: LoopDumpPolicy): string | null {
  if (b.code === 'stalled' || b.code === 'broken') return b.line.split(' — ')[0]!;
  if (d.kpi.breached && (d.lastAction === null || d.lastAction.ageMin > policy.stallSuspectMin)) return `KPI 위반 ⊕ 행동 ${d.lastAction ? `${d.lastAction.ageMin}분` : '창 안 0'}`;
  if (d.inbox.oldestUnreadMin !== null && (d.inbox.unread ?? 0) > 0 && d.inbox.oldestUnreadMin > policy.unreadOldMin) return `미답 ${d.inbox.oldestUnreadMin}분`;
  return null;
}

// ── coordinator seats (eln tab seats that supervise someone · liaison-map) ───────────────────────────────────────────

export interface SeatFacts { readonly address: string; readonly area: string; readonly slaMin: number; readonly down: readonly string[]; readonly host: string; readonly mail: MailFact | null; readonly incidents: readonly IncidentFact[] | null; readonly kpis: readonly string[] }
export interface SeatDump {
  readonly v: 1; readonly kind: 'seat'; readonly at: string; readonly address: string; readonly area: string; readonly host: string; readonly slaMin: number; readonly down: readonly string[];
  readonly unread: number | null; readonly oldestUnreadMin: number | null; readonly lastSentAt: string | null; readonly lastSentAgeMin: number | null;
  readonly unreadRows: readonly MailRowFact[]; readonly sent: readonly MailRowFact[]; readonly incidents: readonly IncidentFact[] | null; readonly kpis: readonly string[];
  readonly blocker: Blocker; readonly stallSuspect: string | null;
}
export function buildSeatDump(s: SeatFacts, now: Date, policy: LoopDumpPolicy): SeatDump {
  const oldest = s.mail ? ageMin(s.mail.oldestUnreadAt, now) : null;
  const lastSent = s.mail?.sent[0]?.at ?? null;
  const unread = s.mail ? s.mail.unread : null;
  const over = oldest !== null && (unread ?? 0) > 0 && oldest > s.slaMin;
  const blocker: Blocker = s.mail === null ? { code: 'no-input', line: '모름 — 우편 원장을 읽지 못함' }
    : over ? { code: 'backlog', line: `미답 쌓임 — ${unread}통 · 가장 오래 ${oldest}분(SLA ${s.slaMin}분) · 화면은 els dump` }
      : { code: 'ok', line: `정상 — 미답 ${unread ?? 0}${oldest !== null && unread ? ` · 가장 오래 ${oldest}분` : ''} · 마지막 보냄 ${lastSent ? `${ageMin(lastSent, now)}분 전` : '없음'}` };
  return { v: 1, kind: 'seat', at: now.toISOString(), address: s.address, area: s.area, host: s.host, slaMin: s.slaMin, down: s.down, unread, oldestUnreadMin: oldest,
    lastSentAt: lastSent, lastSentAgeMin: ageMin(lastSent, now), unreadRows: (s.mail?.unreadRows ?? []).slice(0, policy.mailRows), sent: (s.mail?.sent ?? []).slice(0, policy.mailRows),
    incidents: s.incidents, kpis: s.kpis, blocker, stallSuspect: over || (oldest !== null && (unread ?? 0) > 0 && oldest > policy.unreadOldMin) ? `미답 ${oldest}분` : null };
}

// ── rendering (pure) ─────────────────────────────────────────────────────────────────────────────────────────────────

const cell = (s: string): string => s.replace(/\|/gu, '¦').replace(/\n/gu, ' ');
const openInc = (l: readonly IncidentFact[] | null): readonly IncidentFact[] | null => (l ? l.filter(i => i.state !== 'resolved') : null);

export interface IndexRow {
  readonly kind: 'loop' | 'seat'; readonly id: string; readonly address: string; readonly host: string; readonly space: string; readonly state: string;
  readonly lastActionAgeMin: number | null; readonly unread: number | null; readonly oldestUnreadMin: number | null; readonly openIncidents: number | null;
  readonly kpi: string; readonly blocker: Blocker; readonly stallSuspect: string | null; readonly file: string | null;
  /** COORD-PROBE-30M: the homeostasis grade (건강 · 저하 · 아픔 · 죽음 · ?) — set by the dump runner from graphs/policies/coord-homeostasis.yaml */
  readonly grade?: string;
}
export const dumpFileStem = (id: string, host: string, localHost: string): string => (host === localHost ? id : `${host}--${id}`).replace(/[^A-Za-z0-9._-]+/gu, '_');

export function indexRows(loops: readonly AgentDump[], seats: readonly SeatDump[], localHost: string): IndexRow[] {
  const l = loops.map(d => ({ kind: 'loop' as const, id: d.identity.id, address: d.identity.address, host: d.identity.host, space: d.identity.space,
    state: `${d.identity.level}/${d.identity.liveness}`, lastActionAgeMin: d.lastAction?.ageMin ?? null, unread: d.inbox.unread, oldestUnreadMin: d.inbox.oldestUnreadMin,
    openIncidents: openInc(d.incidents)?.length ?? null, kpi: d.kpi.lines.length ? (d.kpi.breached ? '위반' : d.kpi.lines.some(k => k.ok === null) ? '모름' : '충족') : '—',
    blocker: d.blocker, stallSuspect: d.stallSuspect, file: `${dumpFileStem(d.identity.id, d.identity.host, localHost)}.md` }));
  const s = seats.map(d => ({ kind: 'seat' as const, id: d.address, address: d.address, host: d.host, space: '—', state: 'seat', lastActionAgeMin: d.lastSentAgeMin,
    unread: d.unread, oldestUnreadMin: d.oldestUnreadMin, openIncidents: openInc(d.incidents)?.length ?? null, kpi: d.kpis.length ? d.kpis.join(', ') : '—',
    blocker: d.blocker, stallSuspect: d.stallSuspect, file: `seat-${dumpFileStem(d.address, d.host, localHost)}.md` }));
  return [...s, ...l];
}

const n = (v: number | null): string => (v === null ? '?' : String(v));
export function renderIndexMd(rows: readonly IndexRow[], meta: { at: string; sinceMin: number; hosts: readonly string[]; hostErrors: readonly string[] }): string {
  const suspects = rows.filter(r => r.stallSuspect);
  const out = [`# 조율자·루프 에이전트 덤프 — ${meta.at}`, '',
    `- 창 ${Math.round(meta.sinceMin)}분 · 호스트 ${meta.hosts.join(', ')} · 루프 ${rows.filter(r => r.kind === 'loop').length} · 자리 ${rows.filter(r => r.kind === 'seat').length} · ⚠ 멈춤 의심 ${suspects.length}`,
    ...meta.hostErrors.map(e => `- ✕ 원격 ${e}`), ''];
  if (suspects.length) out.push('## ⚠ 멈춤 의심', '', ...suspects.map(r => `- **${r.address}**${r.host ? `@${r.host}` : ''} — ${r.stallSuspect} · ${r.blocker.line}`), '');
  out.push('## 한 표', '', '| ⚠ | 주소 | 종류 | 호스트 | 공간 | 상태 | 마지막 행동 | 미답(가장 오래) | 열린 사건 | KPI | 항상성 | 막힘 | 덤프 |', '|---|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const r of rows) {
    out.push(`| ${r.stallSuspect ? '⚠' : ''} | ${cell(r.address)} | ${r.kind} | ${cell(r.host)} | ${cell(r.space)} | ${cell(r.state)} | ${r.lastActionAgeMin === null ? '—' : `${r.lastActionAgeMin}분 전`} | ${n(r.unread)}${r.oldestUnreadMin !== null && r.unread ? `(${r.oldestUnreadMin}분)` : ''} | ${n(r.openIncidents)} | ${cell(r.kpi)} | ${r.grade ?? '—'} | ${cell(`[${r.blocker.code}] ${r.blocker.line}`)} | ${r.file ? `[${r.file}](${r.file})` : '—'} |`);
  }
  out.push('', '막힘 코드: off 꺼짐 · broken 고장 · retry-wait 재시도 대기 · stalled 멈춤 · denied 권한 거부 · budget 예산 · failed 실패 · deferred 보류 · backlog 미답 쌓임 · idle-breach KPI 위반·무행동 · no-input 입력 없음 · ok 정상', '');
  return out.join('\n');
}

const mailLine = (m: MailRowFact, x: (s: string) => string): string => `- #${m.id} ${m.at.slice(0, 16)} ${m.peer}${m.kind ? ` [${m.kind}]` : ''} — ${x(m.body)}`;

export function renderAgentMd(d: AgentDump, policy: LoopDumpPolicy): string {
  const i = d.identity; const x = (s: string | null | undefined): string => firstLine(s, policy.excerptChars);
  const o: string[] = [`# ${i.address} (${i.id}) · ${i.name}`, '', `> 막힘: **[${d.blocker.code}] ${d.blocker.line}**${d.stallSuspect ? ` · ⚠ 멈춤 의심(${d.stallSuspect})` : ''}`, '',
    '## 정체', '',
    `- 호스트 ${i.host} · 공간 ${i.space} · L0(감독) ${i.l0} · 등급 ${i.rank ?? '?'}`,
    `- level ${i.level} (${i.levelBy}) · 상태 ${i.liveness} · 마지막 틱 ${i.lastTickAt ?? '없음'}${i.lastTickAgeMin !== null ? ` (${i.lastTickAgeMin}분 전)` : ''} · 깨움 주기 ${Math.round(i.cadenceMin)}분 · 멈춤 기준 ${Math.round(i.staleAfterMin)}분`,
    `- 지능: 목소리 모델 ${i.llm.voiceModel ?? '기본(역할 LLM)'} · 실제 쓴 모델(창 안) ${i.llm.modelsUsed.join(', ') || '없음'} · 턴 예산 ${i.llm.turnsPerHour ?? '?'}/시간`,
    `- 행동권 프로필 ${i.rightsProfile ?? '없음(닫힌 행동 집합)'}${i.refused ? ` · ✕ agent.yaml 거부: ${x(i.refused)}` : ''}`,
    ...(d.unreadable.length ? [`- 모름(읽지 못한 원천): ${d.unreadable.join(' · ')}`] : []), '',
    '## 트리거', ''];
  if (!d.triggers.length) o.push(d.unreadable.includes(REGISTRY_SOURCE) ? '- 트리거 레지스트리 못 읽음(등록 여부 모름)' : '- 등록된 트리거 없음');
  for (const t of d.triggers) {
    o.push(`- **${t.graphId}** ${t.stage} · ${t.schedule} · 마지막 ${t.lastStatus ?? '없음'}${t.lastAt ? ` ${t.lastAt}` : ''} · 창 ${t.lastWindow ?? '—'}`);
    for (const r of t.fires) o.push(`  - ${r.window} ${r.status} 시도 ${r.attempt}${r.nextRetryAt ? ` · 다음 ${r.nextRetryAt}` : ''}${r.error ? ` · 오류 ${x(r.error)}` : ''}`);
  }
  const c = d.counts;
  o.push('', `## 활동 타임라인 (최근 ${Math.round(d.sinceMin)}분 · 새것 먼저 · 최대 ${policy.timelineRows}줄)`, '',
    `행동 ${c.acted} · 거절(판단) ${c.refused} · 권한 거부 ${c.denied} · 실패 ${c.failed} · 보류 ${c.deferred} · 실행 ${c.execs}(rc≠0 ${c.execFailed})`, '');
  if (d.lastTick) {
    const lt = d.lastTick;
    o.push(`마지막 틱 ${lt.at ?? '?'}: 행동 [${lt.acted.join(', ') || '—'}] · 거부 [${lt.refused.join(', ') || '—'}] · 실패 [${lt.failed.join(', ') || '—'}] · 보류 [${lt.deferred.map(s => x(s)).join(' / ') || '—'}]`);
    if (lt.budget) {
      const b = lt.budget;
      const dk = lt.desk;
      const deskPart = dk ? ` · 접수처 의뢰 ${dk.submitted} · 완료 ${dk.done} · 옛head ${dk.stale} · 재의뢰 ${dk.resubmitted} · 실패 ${dk.failed}` : '';
      o.push(`틱 예산: ${b.usedSec}/${b.limitSec}s · 미룸 ${b.deferredRuns}${deskPart}`);
    }
    o.push('');
  }
  if (d.scale) o.push(`스케일: ${x(d.scale)}`, '');
  if (!d.timeline.length) o.push('- (창 안 기록 없음)');
  for (const r of d.timeline) {
    o.push(`- ${r.at.slice(11, 19)}Z ${r.source} **${r.status}** ${x(r.what)}`);
    if (r.why) o.push(`  - 판단: ${x(r.why)}`);
    if (r.refs.length) o.push(`  - 근거: ${r.refs.slice(0, 6).join(' · ')}`);
    if (r.error) o.push(`  - 오류: ${x(r.error)}`);
  }
  o.push('', '## 자식 런', '');
  if (d.childRuns === null) {
    o.push('- 모름(게이트 접수처 원장 읽기 실패)');
  } else if (!d.childRuns.length) {
    o.push('- (자식 런 없음)');
  } else {
    o.push('| launchKey | 종류 | 칸 | head | 호스트 | 상태 | 시도 | 나이 | 비고 |', '|---|---|---|---|---|---|---|---|---|');
    for (const r of d.childRuns) {
      const noteParts: string[] = [];
      if (r.rc !== null) noteParts.push(`rc=${r.rc}`);
      if (r.why) noteParts.push(x(r.why));
      if (r.receiptPath) noteParts.push(x(r.receiptPath));
      const note = noteParts.length ? noteParts.join(' · ') : '—';
      o.push(`| ${cell(r.launchKey)} | ${cell(r.kind)} | ${cell(r.cell ?? '—')} | ${cell(r.head ? r.head.slice(0, 12) : '—')} | ${cell(r.host ?? '—')} | ${cell(r.status)} | ${r.attempt} | ${r.ageMin === null ? '—' : `${r.ageMin}분`} | ${cell(note)} |`);
    }
  }
  const ib = d.inbox;
  o.push('', '## 받은편지함', '', `- 미답(문이 답 빚짐) ${n(ib.unread)} · 원장 미확인(ack 안 됨) ${n(ib.ledgerUnread)} · 가장 오래 ${ib.oldestUnreadMin === null ? '—' : `${ib.oldestUnreadMin}분`} · 창 안 답함 ${n(ib.answered)} · 위임(L0 올림) ${n(ib.escalated)}`);
  if (ib.unreadRows.length) o.push('', '미답 최근:', ...ib.unreadRows.map(m => mailLine(m, x)));
  if (ib.sent.length) o.push('', '보낸 우편 최근:', ...ib.sent.map(m => mailLine(m, x)));
  if (ib.bus.length) o.push('', '버스·채널 글 최근:', ...ib.bus.map(s => `- ${s.at.slice(0, 16)} ${s.channel ?? '?'}${s.refused ? ` ✕ ${s.refused}: ${x(s.message)}` : ` — ${x(s.text)}`}`));
  const k = d.kpi;
  o.push('', '## KPI · 사건', '', ...(k.lines.length ? k.lines.map(l => `- ${l.ok === false ? '✕' : l.ok === true ? '✓' : '?'} ${l.line}`) : ['- KPI 선언 없음']),
    `- 추세(창 안 ${k.trend.n}점): ${n(k.trend.first)} → ${n(k.trend.last)} ${k.trend.dir}`);
  const inc = openInc(d.incidents);
  o.push(inc === null ? '- 사건: 모름(원장 읽기 실패)' : inc.length ? `- 열린 사건 ${inc.length}:` : '- 열린 사건 없음', ...(inc ?? []).map(e => `  - ${e.key} ${e.state} ${e.severity} · 쥔 이 ${e.holder} · ${e.since} · ${x(e.detail)}`));
  const v = d.voice;
  o.push('', '## 목소리(own-inbox) 턴 · 판단 LLM', '', `- 목소리: 최근 ${v.windowMin}분 턴 ${n(v.turns)} / voice.per_hour_max ${n(v.perHourMax)}(지표 · 문 아님) · 채널 거부·실패 ${n(v.failures)}`,
    `- 판단 LLM(v3): 최근 ${v.windowMin}분 턴 ${n(v.judgeTurns)} / budget.llm_turns_per_hour ${n(v.judgeBudgetPerHour)}(문)`, '- 토큰·지연: 원장에 기록 없음(모름)');
  o.push('', '## 로그 (warn↑)', '', ...(d.logs === null ? ['- 모름(조회 안 함 또는 실패)'] : d.logs.length ? d.logs.map(l => `- ${l.at.slice(0, 19)} ${l.level} ${l.category} ${l.event} — ${x(l.text)}`) : ['- 창 안 0건']), '');
  return maskText(o.join('\n'), policy.mask);
}

export function renderSeatMd(s: SeatDump, policy: LoopDumpPolicy): string {
  const x = (t: string): string => firstLine(t, policy.excerptChars);
  const inc = openInc(s.incidents);
  return [`# ${s.address} (자리 · 조율자)`, '', `> 막힘: **[${s.blocker.code}] ${s.blocker.line}**${s.stallSuspect ? ` · ⚠ ${s.stallSuspect}` : ''}`, '',
    `- 영역 ${s.area} · 호스트 ${s.host} · SLA ${s.slaMin}분 · 아래 ${s.down.join(', ') || '—'} · KPI ${s.kpis.join(', ') || '—'}`,
    `- 미답 ${n(s.unread)} · 가장 오래 ${s.oldestUnreadMin === null ? '—' : `${s.oldestUnreadMin}분`} · 마지막 보냄 ${s.lastSentAt ?? '없음'}`,
    `- 열린 사건 ${inc === null ? '모름' : inc.length}${inc?.length ? `: ${inc.map(e => e.key).join(', ')}` : ''}`, '- 화면(탭) = `els dump` 의 같은 자리 줄', '',
    ...(s.unreadRows.length ? ['미답 최근:', ...s.unreadRows.map(m => mailLine(m, x)), ''] : []),
    ...(s.sent.length ? ['보낸 우편 최근:', ...s.sent.map(m => mailLine(m, x)), ''] : [])].join('\n');
}

// ── ledger readers (file IO · fail-open) ─────────────────────────────────────────────────────────────────────────────

/** The last `bytes` of a file as JSONL rows (the first partial line dropped) · [] when absent · throws when unreadable. */
export function readJsonlTail<T>(path: string, bytes: number): T[] {
  if (!existsSync(path)) return [];
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size;
    const len = Math.min(size, bytes);
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    let text = buf.toString('utf8');
    if (len < size) text = text.slice(text.indexOf('\n') + 1);
    return text.split('\n').filter(Boolean).flatMap(l => { try { return [JSON.parse(l) as T]; } catch { return []; } });
  } finally { closeSync(fd); }
}

/** journal/<YYYY-MM-DD>.jsonl files covering [from, now] (local and UTC day names both — the writer's clock decides). */
export function journalFilesFor(dir: string, fromMs: number, nowMs: number): string[] {
  if (!existsSync(dir)) return [];
  const day = (t: number, utc: boolean): string => { const d = new Date(t); return utc ? d.toISOString().slice(0, 10) : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const lo = [day(fromMs, true), day(fromMs, false)].sort()[0]!; const hi = [day(nowMs, true), day(nowMs, false)].sort()[1]!;
  return readdirSync(dir).filter(f => /^\d{4}-\d{2}-\d{2}\.jsonl$/u.test(f) && f.slice(0, 10) >= lo && f.slice(0, 10) <= hi).sort().map(f => join(dir, f));
}

export const readJsonFile = (p: string): Record<string, unknown> | null => { try { const v = JSON.parse(readFileSync(p, 'utf8')) as unknown; return v && typeof v === 'object' ? v as Record<string, unknown> : null; } catch { return null; } };
const strList = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);

const nonNegNum = (obj: Record<string, unknown>, k: string): number | null =>
  typeof obj[k] === 'number' && Number.isFinite(obj[k]) && (obj[k] as number) >= 0 ? (obj[k] as number) : null;

/** last-tick.json → the tick's acted/refused/failed/deferred lists (+ optional budget/desk counters). Pure on the parsed object. */
export function lastTickOf(j: Record<string, unknown> | null): LastTick | null {
  if (!j) return null;
  let budget: NonNullable<LastTick['budget']> | undefined;
  if (j.budget && typeof j.budget === 'object' && !Array.isArray(j.budget)) {
    const b = j.budget as Record<string, unknown>;
    const usedSec = nonNegNum(b, 'usedSec'), limitSec = nonNegNum(b, 'limitSec'), deferredRuns = nonNegNum(b, 'deferredRuns');
    if (usedSec !== null && limitSec !== null && deferredRuns !== null) budget = { usedSec, limitSec, deferredRuns };
  }
  let desk: NonNullable<LastTick['desk']> | undefined;
  if (j.desk && typeof j.desk === 'object' && !Array.isArray(j.desk)) {
    const dk = j.desk as Record<string, unknown>;
    const submitted = nonNegNum(dk, 'submitted'), done = nonNegNum(dk, 'done'), stale = nonNegNum(dk, 'stale'), resubmitted = nonNegNum(dk, 'resubmitted'), failed = nonNegNum(dk, 'failed');
    if (submitted !== null && done !== null && stale !== null && resubmitted !== null && failed !== null) desk = { submitted, done, stale, resubmitted, failed };
  }
  return {
    at: typeof j.at === 'string' ? j.at : null,
    acted: strList(j.acted), refused: strList(j.refused), failed: strList(j.failed), deferred: strList(j.deferred),
    kpiLine: typeof j.kpiLine === 'string' ? j.kpiLine : null, kpiOk: typeof j.kpiOk === 'boolean' ? j.kpiOk : null,
    ...(budget ? { budget } : {}),
    ...(desk ? { desk } : {}),
  };
}
