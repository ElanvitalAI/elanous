// HQ-STANDBY-READINESS-GRAPH — the «대기 본부» readiness judgement ⊕ mirror-lag alert ⊕ weekly planned switch drill, as pure
// functions over injected observations. Was seat-state OP/tools/hq-survival-backup.sh `ready` · `lag_alert` · `drill` (shell).
//
// S: the standby HQ readiness (mirror lag · integrity · lint · credentials · promote tool · last drill) lived in an operator shell
//    run by cron — its six-part judgement, the 30-minute lag alert with a 60-minute re-alert, and the weekly drill were invisible
//    to the graph trigger registry, and the situation board's «대기 본부» row (liaison-map situation_board hq_standby) had no feed.
// A: one pure module (this file) — judgeReadiness · lagAlertDecision · runReadinessTick · runDrill — with every ledger read, ssh
//    probe, mail, incident and drill execution behind the HqReadinessIo / HqDrillIo seams (live: standby-readiness-live.ts).
//    Thresholds come from graphs/policies/hq-standby.yaml `readiness:` (HqReadinessPolicy) — none in this file.
//    Graphs: graphs/triggers/hq-standby.yaml (tick) · graphs/triggers/hq-standby-drill.yaml (Sun 05:30) → src/loops/trigger-nodes.ts.
import type { HqReadinessPolicy } from './standby-policy.js';

/** The incident the readiness line raises (graphs/policies/liaison-map.yaml events hq-standby-not-ready · owner from the policy). */
export const HQ_STANDBY_INCIDENT_KEY = 'hq-standby-not-ready';
/** The detector name on the incident row and the ledger lines. */
export const HQ_STANDBY_DETECTOR = 'hq-standby';

/** The six readiness parts, in the line's order (the names the line prints when red). */
export type HqReadinessPart = '지연' | '무결성' | 'lint' | '자격' | '도구' | '연습';

/** What the tick observed (every field may be unknown — unknown is red, never green). */
export interface HqReadinessObservation {
  /** The standby peer's name (config/env) · null = no standby declared. */
  readonly peer: string | null;
  /** Mirror lag in whole minutes · null = unknown («?»). */
  readonly lagMin: number | null;
  /** The newest t1 ledger `mirror=… dbs=N/M lint=…` fragment · null = none. */
  readonly mirror: string | null;
  /** The remote probe line «agy=yes claude=no codex=until:<epoch ms>|✓|promote --partial» · null = probe failed. Per brain: does it work
   *  while HQ is gone? (The older «agy✓ claude✗» reads as yes and no.) */
  readonly remoteProbe: string | null;
  /** The last OK drill (DRILL.tsv) in epoch ms · null = none. */
  readonly lastDrillOkMs: number | null;
  readonly nowMs: number;
}

export interface HqStandbySelection {
  readonly peer: string | null;
  readonly mirrorAppliedSec: number | null;
  readonly remoteProbe: string | null;
  readonly rejected: readonly { readonly peer: string; readonly reason: string }[];
  readonly summary: string;
}

/** Select the first usable standby; the overload retains the original remote/mirror probe seam. */
export function selectStandby(peers: readonly string[], probeRemote: (peer: string) => string | null, probeMirrorAppliedSec: (peer: string) => number | null): HqStandbySelection;
export function selectStandby(candidates: readonly string[], probe: (peer: string) => StandbyMirrorProbe): StandbySelection;
export function selectStandby(
  candidates: readonly string[],
  probeOrRemote: ((peer: string) => StandbyMirrorProbe) | ((peer: string) => string | null),
  probeMirrorAppliedSec?: (peer: string) => number | null,
): HqStandbySelection | StandbySelection {
  if (probeMirrorAppliedSec) {
    const rejected: Array<{ peer: string; reason: string }> = [];
    for (const peer of candidates) {
      const remote = (probeOrRemote as (peer: string) => string | null)(peer);
      if (remote === null) { rejected.push({ peer, reason: 'no response' }); continue; }
      const applied = probeMirrorAppliedSec(peer);
      if (applied === null) { rejected.push({ peer, reason: 'no applied mirror' }); continue; }
      const parts = rejected.map(r => `${r.peer} (rejected: ${r.reason})`);
      parts.push(`${peer} (selected: applied mirror)`);
      return { peer, mirrorAppliedSec: applied, remoteProbe: remote, rejected, summary: parts.join('; ') };
    }
    const parts = rejected.map(r => `${r.peer} (rejected: ${r.reason})`);
    return { peer: null, mirrorAppliedSec: null, remoteProbe: null, rejected, summary: parts.length ? parts.join('; ') : 'none (rejected: no standby declared)' };
  }
  const rejected: StandbyCandidateRejection[] = [];
  for (const peer of candidates) {
    const res = (probeOrRemote as (peer: string) => StandbyMirrorProbe)(peer);
    if (res.status === 'ok' && typeof res.appliedSec === 'number' && Number.isFinite(res.appliedSec) && res.appliedSec > 0) {
      return { selected: peer, appliedSec: res.appliedSec, rejected };
    }
    rejected.push({ peer, reason: res.status === 'no-answer' ? 'no-answer' : 'no-mirror' });
  }
  return { selected: null, appliedSec: null, rejected };
}

export interface HqReadiness {
  readonly peer: string | null;
  readonly line: string;
  readonly red: readonly HqReadinessPart[];
  readonly verdict: 'ready' | 'not-ready';
  /** «준비됨» · «안 됨(지연 연습)». */
  readonly verdictText: string;
  readonly lagMin: number | null;
  readonly drillDays: number | null;
}

const DAY_MS = 86_400_000; // not-policy: unit conversion (ms per day)

/** The newest t1 row's mirror fragment (LEDGER.tsv: ts · cmd · mode · result · seconds · bytes · files · dbs_ok · detail).
 *  A row that names no standby is this peer's only when the peer proves it: `mirrorStamp` (the run its applied mirror came from, read on the
 *  peer) is a row of this ledger, or newer than all of them because that run is not finished yet. */
export function lastMirrorFragment(ledgerText: string | null, peer?: string | null, mirrorStamp?: string | null): string | null {
  if (!ledgerText) return null;
  let last: string | null = null;
  const t1 = ledgerText.split('\n').map(row => row.split('\t')).filter(cols => cols[1] === 't1').map(cols => cols[0] ?? '');
  const ours = !!mirrorStamp && t1.length > 0 && (t1.includes(mirrorStamp) || t1.every(ts => ts < mirrorStamp));
  for (const row of ledgerText.split('\n')) {
    const cols = row.split('\t');
    if (cols[1] !== 't1' || !row.includes('mirror=')) continue;
    const words = row.split(/\s+/u);
    const standby = words.find(word => word.startsWith('standby='));
    // The older seven-column backup ledger's peer is a transport destination,
    // not proof of the standby. Only the nine-column ledger identifies its owner.
    const unnamed = cols.length >= 9 && !standby && !words.some(word => word.startsWith('peer='));
    if (peer !== undefined && !(peer && ours && unnamed) && (!peer || (standby ? standby !== `standby=${peer}` : cols.length < 9 || !cols.slice(8).join('\t').split(/\s+/u).includes(`peer=${peer}`)))) continue;
    const m = cols[3] === 'OK' ? /mirror=[A-Za-z]+ dbs=[0-9]+\/[0-9]+(?: lint=[^ \t]+)?/u.exec(row) : null;
    last = m ? m[0] : '';
  }
  return last === null ? null : last;
}

/** A ledger stamp `YYYYmmdd-HHMMSS` (local time) → epoch ms · null = malformed. */
export function parseLedgerStamp(ts: string): number | null {
  const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/u.exec(ts.trim());
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]));
  return Number.isFinite(d.getTime()) ? d.getTime() : null;
}

/** Epoch ms → the ledger stamp `YYYYmmdd-HHMMSS` (local time). */
export function ledgerStamp(ms: number): string {
  const d = new Date(ms);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** The last OK row of DRILL.tsv (ts · result · promote_s · return_s · detail) → epoch ms · null = none. */
export function lastOkDrillMs(drillText: string | null, peer?: string | null): number | null {
  if (!drillText) return null;
  let last: number | null = null;
  for (const row of drillText.split('\n')) {
    const cols = row.split('\t');
    if (cols[1] !== 'OK') continue;
    if (peer !== undefined && (!peer || !row.split(/\s+/u).includes(`standby=${peer}`))) continue;
    const ms = parseLedgerStamp(cols[0] ?? '');
    if (ms !== null) last = ms;
  }
  return last;
}

/** «agy=yes claude=no codex=until:1798…» → which brains work without HQ now, and the words for the line. */
export function brainsWithoutHq(cred: string, nowMs: number): { works: string[]; text: string } {
  const works: string[] = [], words: string[] = [];
  for (const m of cred.matchAll(/([a-z][a-z0-9-]*)(?:(✓|✗)|=(yes|no|until:(\d+)))/gu)) {
    const until = m[4] === undefined ? null : Number(m[4]);
    const yes = m[2] === '✓' || m[3] === 'yes' || (until !== null && until > nowMs);
    if (yes) works.push(m[1]!);
    const d = until === null ? null : new Date(until);
    words.push(`${m[1]} ${!yes ? '아니오' : d ? `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}시까지` : '예'}`);
  }
  return { works, text: words.join(' · ') };
}

/** The six-part judgement (hq-survival-backup.sh `ready`): any red part → not ready, naming the red parts in line order. */
export function judgeReadiness(o: HqReadinessObservation, policy: Pick<HqReadinessPolicy, 'lagWarnMin' | 'drillFreshDays'>): HqReadiness {
  const red: HqReadinessPart[] = [];
  if (o.lagMin === null || o.lagMin > policy.lagWarnMin) red.push('지연');
  const frag = o.mirror ?? '';
  const dbs = /dbs=([0-9]+)\/([0-9]+)/u.exec(frag);
  if (!dbs || dbs[1] !== dbs[2]) red.push('무결성');
  if (!frag.includes('mirror=applied')) red.push('lint');
  const lint = /lint=([^ ]+)/u.exec(frag)?.[1] ?? '';
  const probe = o.remoteProbe?.trim() ?? '';
  const fields = probe.split('|');
  const cred = fields[0] ?? '';
  const tool = fields[1] ?? '';
  const prom = fields[2] ?? '';
  // Red only when no brain is left to work with: one missing login is said in the line and is no reason to call the standby broken.
  const brains = brainsWithoutHq(cred, o.nowMs);
  if (!brains.works.length) red.push('자격');
  if (tool !== '✓') red.push('도구');
  const drillDays = o.lastDrillOkMs === null ? null : Math.floor((o.nowMs - o.lastDrillOkMs) / DAY_MS);
  if (drillDays === null || drillDays > policy.drillFreshDays) red.push('연습');
  const verdictText = red.length ? `안 됨(${red.join(' ')})` : '준비됨';
  const q = (s: string): string => (s ? s : '?');
  const line = `대기 본부 ${o.peer ?? '?'}: 거울 지연 ${o.lagMin === null ? '?' : o.lagMin}분 · 무결성 ${dbs ? `${dbs[1]}/${dbs[2]}` : '?'} · lint ${q(lint)}`
    + ` · 본부 없이 되는 두뇌 ${q(brains.text)} · 승격 도구 ${q(tool)}(${q(prom)}) · 마지막 연습 ${drillDays === null ? '없음' : `${drillDays}일 전`} → ${verdictText}`;
  return { peer: o.peer, line, red, verdict: red.length ? 'not-ready' : 'ready', verdictText, lagMin: o.lagMin, drillDays };
}

/** The lag alert's dedupe state (was STATE/lag.alerted · 0 = not alerted). */
export interface HqLagAlertState { readonly lagAlertedAtMs: number }
export type HqLagAlertAction = 'alert' | 'quiet' | 'recover' | 'none';

/** hq-survival-backup.sh `lag_alert`: over the threshold (or unknown) → alert at most once per lagRealertMin · back under → one
 *  recovery line (only after an alert) · otherwise nothing. */
export function lagAlertDecision(lagMin: number | null, state: HqLagAlertState, nowMs: number,
  policy: Pick<HqReadinessPolicy, 'lagWarnMin' | 'lagRealertMin'>): { action: HqLagAlertAction; state: HqLagAlertState } {
  const over = lagMin === null || lagMin > policy.lagWarnMin;
  if (over) {
    if (nowMs - state.lagAlertedAtMs >= policy.lagRealertMin * 60_000) return { action: 'alert', state: { lagAlertedAtMs: nowMs } };
    return { action: 'quiet', state };
  }
  if (state.lagAlertedAtMs !== 0) return { action: 'recover', state: { lagAlertedAtMs: 0 } };
  return { action: 'none', state };
}

/** What ready.json (and the situation board's hq_standby row) carries. */
export interface HqReadinessRecord {
  readonly at: string;
  readonly peer: string | null;
  readonly line: string;
  readonly verdict: 'ready' | 'not-ready';
  readonly red: readonly HqReadinessPart[];
  readonly lagMin: number | null;
}

export type HqIncidentOutcome = 'opened' | 'merged' | 'flooded' | 'refused' | 'resolved' | 'none';

/** The readiness tick's ports — the live io reads LEDGER.tsv / DRILL.tsv, ssh-probes the standby, mails and raises incidents. */
export interface HqReadinessIo {
  /** Selected standby for legacy single-peer callers. */
  readonly peer: string | null;
  /** Ordered standby candidates; when absent, `peer` is already selected by the caller. */
  readonly peers?: readonly string[];
  /** Remote `.mirror-applied` first field (epoch seconds) · null = unreadable. */
  probeMirrorAppliedSec(peer?: string): number | null;
  /** The run (ledger stamp) the peer's applied mirror came from, as the last look at its marker read it · null = not read. */
  mirrorStamp?(peer?: string): string | null;
  /** Remote credential/tool probe line · null = unreachable. */
  probeRemote(peer?: string): string | null;
  readLedger(): string | null;
  readDrillLedger(): string | null;
  readState(): HqLagAlertState;
  writeState(s: HqLagAlertState): void;
  writeReady(r: HqReadinessRecord): void;
  /** One LEDGER.tsv row (already tab-joined, no newline). */
  appendLedger(row: string): void;
  /** One owner mail (deduped by key). */
  mail(key: string, body: string): void;
  raiseIncident(detail: string): HqIncidentOutcome;
  resolveIncident(why: string): HqIncidentOutcome;
}

export interface HqReadinessTickResult {
  readonly readiness: HqReadiness;
  readonly record: HqReadinessRecord;
  readonly lag: HqLagAlertAction;
  readonly incident: HqIncidentOutcome;
}

const ledgerRow = (ts: string, mode: string, result: string, detail: string): string => [ts, 'ready', mode, result, '0', '-', '-', '-', detail].join('\t');

/** One readiness tick: observe → judge → lag alert (deduped) → ready.json ⊕ ledger → incident raise (any red) / resolve (all green). */
export function runReadinessTick(io: HqReadinessIo, policy: HqReadinessPolicy, now: Date): HqReadinessTickResult {
  const nowMs = now.getTime();
  const ts = ledgerStamp(nowMs);
  const peers = io.peers?.length ? io.peers : (io.peer ? [io.peer] : []);
  const selection = io.peers?.length
    ? selectStandby(peers, peer => io.probeRemote(peer), peer => io.probeMirrorAppliedSec(peer))
    : { peer: io.peer, mirrorAppliedSec: io.probeMirrorAppliedSec(io.peer ?? undefined), remoteProbe: io.probeRemote(io.peer ?? undefined), rejected: [], summary: io.peer ?? 'none (rejected: no standby declared)' };
  const applied = selection.mirrorAppliedSec;
  const lagMin = applied === null ? null : Math.max(0, Math.floor((nowMs / 1000 - applied) / 60));
  const peer = io.peer ?? '?';
  const readiness = judgeReadiness({ peer: io.peer, lagMin, mirror: lastMirrorFragment(io.readLedger(), io.peer, io.mirrorStamp?.(io.peer ?? undefined)), remoteProbe: io.probeRemote(),
    lastDrillOkMs: lastOkDrillMs(io.readDrillLedger(), io.peer), nowMs }, policy);
  const prior = io.readState();
  const lag = lagAlertDecision(lagMin, prior, nowMs, policy);
  const lagText = lagMin === null ? '?' : String(lagMin);
  if (lag.action === 'alert' || lag.action === 'quiet') io.appendLedger(ledgerRow(ts, 'lag', 'WARN', `${peer} mirror lag=${lagText}m (warn>${policy.lagWarnMin}m)`));
  if (lag.action === 'alert') io.mail(`hq-standby:lag:${ts}`, `[hq-backup ❌] ready lag · ${peer} 거울 지연 ${lagText}분(문턱 ${policy.lagWarnMin}분) · 원인 먼저: 원장 마지막 mirror= 줄`);
  if (lag.action === 'recover') io.mail(`hq-standby:lag-recover:${ts}`, `[hq-backup ✅] ${peer} 거울 지연 회복 ${lagText}분`);
  if (lag.state !== prior) io.writeState(lag.state);
  const record: HqReadinessRecord = { at: now.toISOString(), peer: selection.peer, line: readiness.line, verdict: readiness.verdict, red: readiness.red, lagMin };
  io.writeReady(record);
  let incident: HqIncidentOutcome;
  if (readiness.red.length) {
    io.appendLedger(ledgerRow(ts, 'ready', 'FAIL', `red=${readiness.red.join(' ')}`));
    incident = io.raiseIncident(`대기 본부 ${peer} 안 됨: ${readiness.red.join(' ')} · ${readiness.line}`);
  } else {
    io.appendLedger(ledgerRow(ts, 'ready', 'OK', `lag=${lagText}m`));
    incident = io.resolveIncident('준비도 전부 초록');
  }
  return { readiness, record, lag: lag.action, incident };
}

/** The situation board's hq_standby row («대기 본부» · liaison-map situation_board) — the READY record, as situation.json carries it. */
export interface HqStandbyRow { readonly at: string; readonly line: string; readonly verdict: 'ready' | 'not-ready'; readonly red: readonly string[] }
export function hqStandbyRow(r: HqReadinessRecord | null): HqStandbyRow | null {
  return r ? { at: r.at, line: r.line, verdict: r.verdict, red: [...r.red] } : null;
}
/** The full line (OP WORLD · loop voice) · '' = no row. */
export const hqStandbyLine = (row: HqStandbyRow | null | undefined): string => (row ? row.line : '');
/** The byte-stable form (loop-agent prompt tail · no minutes): «대기 본부 준비됨» · «대기 본부 안 됨(지연 연습)». */
export const hqStandbyStableLine = (row: HqStandbyRow | null | undefined): string =>
  (row ? `대기 본부 ${row.verdict === 'ready' ? '준비됨' : `안 됨(${row.red.join(' ')})`}` : '');

// ── weekly planned switch drill (hq-survival-backup.sh `drill`) ───────────────────────────────────────────────────

export type StandbyRejectReason = 'no-answer' | 'no-mirror';

export interface StandbyCandidateRejection {
  readonly peer: string;
  readonly reason: StandbyRejectReason;
}

export interface StandbyMirrorProbe {
  readonly status: 'ok' | StandbyRejectReason;
  readonly appliedSec?: number;
}

export interface StandbySelection {
  readonly selected: string | null;
  readonly appliedSec: number | null;
  readonly rejected: readonly StandbyCandidateRejection[];
}

/** The drill's ports: promote = run the switch sim in a test universe on the standby (ssh) · back = the return leg. */
export interface HqDrillIo {
  /** Selected standby for legacy single-peer callers. */
  readonly peer: string | null;
  /** Optional remote probes retained for legacy live-drill callers. */
  probeMirrorAppliedSec?(peer?: string): number | null;
  probeRemote?(peer?: string): string | null;
  /** Optional multi-standby selection (when omitted, `peer` is used directly). */
  selectStandby?(): StandbySelection;
  readonly selectionDetail?: string;
  /** Legacy selection observations retained for the minute drill's recheck receipt. */
  readonly selectionChecks?: readonly string[];
  /** Run the switch simulation on the standby; its stdout ⊕ stderr. Never runs in tests (seam). */
  promote(peer?: string | null): string;
  /** The return leg: back up the universe's mail ledger, count its `[HQ-SIM]` rows here, release the lease, remove the universe.
   *  A text = why there is no count (the drill row carries it). */
  back(universe: string, peer?: string | null): number | string | null;
  /** Monotonic-ish clock in ms (promote/return timing). */
  clockMs(): number;
  appendDrill(row: string): void;
  appendLedger(row: string): void;
  mail(key: string, body: string): void;
}

export interface HqDrillParsed {
  readonly universe: string | null;
  readonly write: string | null;
  readonly leaseLines: number;
  readonly checklist: string | null;
  readonly mirrorAge: string | null;
}

/** The switch sim's output → the fields the drill verdict reads (same patterns as the shell). */
export function parseDrillOutput(out: string, peer: string | null): HqDrillParsed {
  // One line of the sim carries several «name=value» fields («universe=/tmp/hqsim-XXXX mirror_age=8m»): a value ends at the blank.
  const universe = /(?:^|\s)universe=(\S+)/u.exec(out)?.[1] ?? null;
  const w = /3 msg post\+readback *rc=([0-9]*) found=([0-9]*)/u.exec(out);
  const leaseLines = peer ? out.split('\n').filter(l => l.includes(`holder ${peer}`)).length : 0;
  const checklist = /4 checklist status *(.*)/u.exec(out)?.[1] ?? null;
  const mirrorAge = /mirror_age=([0-9?]*)m/u.exec(out)?.[1] ?? null;
  return { universe, write: w ? `${w[1]} ${w[2]}` : null, leaseLines, checklist: checklist || null, mirrorAge };
}

export interface HqDrillResult {
  readonly result: 'OK' | 'FAIL';
  readonly row: string;
  readonly promoteS: number;
  readonly returnS: number;
  readonly parsed: HqDrillParsed;
  readonly returnRows: number;
  readonly selectedPeer?: string | null;
  readonly rejected?: readonly StandbyCandidateRejection[];
}

/** One planned switch drill: select standby with mirror (when wired) → promote (sim) → parse → return leg → DRILL.tsv row ⊕ ledger row ⊕ a mail on FAIL. */
export function runDrill(io: HqDrillIo, now: Date): HqDrillResult {
  const ts = ledgerStamp(now.getTime());
  const selection = io.selectStandby ? io.selectStandby() : null;
  const targetPeer = selection ? selection.selected : io.peer;
  if (!targetPeer) {
    const rejected = selection?.rejected ?? [];
    const reasons = rejected.length
      ? rejected.map(r => `${r.peer}:${r.reason}`).join(',')
      : 'none';
    const detail = `no_usable_standby candidates=${reasons}${io.selectionDetail ? ` candidates=${io.selectionDetail}` : ''}`;
    const row = [ts, 'FAIL', '0', '0', detail].join('\t');
    io.appendDrill(row);
    io.appendLedger([ts, 'drill', 'drill-switch', 'FAIL', '0', '-', '-', '-', detail].join('\t'));
    io.mail(`hq-standby:drill:${ts}`, `[hq-backup ❌] drill drill-switch · 계획 전환 연습 실패 · ${detail}`);
    return {
      result: 'FAIL',
      row,
      promoteS: 0,
      returnS: 0,
      parsed: { universe: null, write: null, leaseLines: 0, checklist: null, mirrorAge: null },
      returnRows: 0,
      selectedPeer: null,
      rejected,
    };
  }
  const p0 = io.clockMs();
  const out = io.promote(targetPeer);
  const p1 = io.clockMs();
  const parsed = parseDrillOutput(out, targetPeer);
  const back = parsed.universe ? io.back(parsed.universe, targetPeer) : 'not started: the takeover named no test world';
  const returnRows = typeof back === 'number' ? back : 0;
  // 12-31: eight drills whose way back never started said only «return=0s».
  const wayBack = typeof back === 'string' ? back : back === null ? 'no count came back' : back < 1 ? 'the mail written there is not in the copy' : null;
  const p2 = io.clockMs();
  const ok = !!targetPeer && parsed.write === '0 1' && parsed.leaseLines >= 1 && returnRows >= 1 && !!parsed.checklist;
  const result = ok ? 'OK' : 'FAIL';
  const promoteS = Math.round((p1 - p0) / 1000); const returnS = Math.round((p2 - p1) / 1000);
  const baseDetail = `mirror_age=${parsed.mirrorAge ?? '?'}m write=${parsed.write ?? '?'} lease=${parsed.leaseLines} return_rows=${returnRows} checklist=${parsed.checklist ?? '?'}${wayBack ? ` way_back=«${wayBack}»` : ''}`;
  const prefix = selection
    ? [`standby=${targetPeer}`, ...(selection.rejected.length ? [`skipped=${selection.rejected.map(r => `${r.peer}:${r.reason}`).join(',')}`] : [])].join(' ') + ' '
    : '';
  const row = [ts, result, String(promoteS), String(returnS), `${prefix}${baseDetail}${io.selectionDetail ? ` candidates=${io.selectionDetail}` : ''}`].join('\t');
  io.appendDrill(row);
  io.appendLedger([ts, 'drill', 'drill-switch', result, '0', '-', '-', '-', `promote=${promoteS}s return=${returnS}s${wayBack ? ` way_back=«${wayBack}»` : ''}`].join('\t'));
  if (!ok) io.mail(`hq-standby:drill:${ts}`, `[hq-backup ❌] drill drill-switch · 계획 전환 연습 실패 · ${wayBack ? `복귀: ${wayBack} · ` : ''}DRILL.tsv 마지막 줄`);
  return {
    result,
    row,
    promoteS,
    returnS,
    parsed,
    returnRows,
    ...(selection ? { selectedPeer: targetPeer, rejected: selection.rejected } : {}),
  };
}
