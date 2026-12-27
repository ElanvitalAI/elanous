// kit/job-overrun — JOB-OVERRUN-REAPER (0.4.18 P1 · 대표 12-17 01:5x «특정 호스트 감시가 아닌 제너럴 솔루션» · 선행 #47013).
//
// S: 12-16 밤 sim 러너가 msb1·minih 에서 20분+ 폭주 — OP 가 호스트마다 감시를 걸고 정확한 PID 를 손으로 끊었다.
// C: 잡 종류마다 상한은 선언돼 있다(job-kinds.yaml · simkit · gate-remote-supervise) — 밖에서 재고 끊는 감독이 없었다.
// Q: 어느 호스트든, 잡이 기록한 프로세스 그룹만, 상한 × factor 를 넘겼을 때만 끊으려면?
// A: 잡이 시작하며 kit/reap 등록부에 kind ⊕ job ⊕ (cell) 행을 남긴다(live.ts registerJob). 이 순수 층이 호스트 스냅숏(ps ⊕ 등록부)을
//    판정한다 — running · overrun · no-cap(상한 미선언 빨강) · pid-reused(다른 프로세스 · 거부) · unmeasurable(불통 호스트) —
//    그리고 수거 결과에서 반복(같은 종류 N회)을 RUN-DOCTOR 판정 행으로 접는다(같은 칸 = BRD · 같은 몸 = GUARDIAN).
// 세 얼굴: 관측 = Finding[] ⊕ ledger 행 · 판단 근거 = graphs/policies/job-overrun-reaper.yaml ⊕ job-kinds.yaml ⊕ 호스트 원장 knob ·
//   수복과 인계 = groupKillScript(정확한 pgid · 접두어 재대조 · TERM → 유예 → KILL → 남은 수) ⊕ strikeVerdicts.
import { parse } from 'yaml';
import {
  DEFAULT_WIDE_ROOTS, extractSearchTargets, extractShellBody, isWideSearchTarget, splitShellSegments, unwrapCommandPrefix,
} from '../../shell-primitive/wide-search-trap.js';
import type { Proc, Registration } from '../reap/index.js';

export interface KindCapFrom { readonly file: string; readonly path: string; readonly unit: 'ms' | 'sec' | 'min' }
export interface KindCapDecl { readonly timeoutMin?: number; readonly from?: KindCapFrom }
export interface SearchWatchPolicy {
  readonly maxAgeSec: number;
  readonly maxAgeWithReceiverSec: number;
  readonly binaries: readonly string[];
  readonly hqRoots: readonly string[];
  readonly indexHint: string;
}
export interface OverrunPolicy {
  readonly actor: string;
  readonly hostTopic: string;
  readonly factorDefault: number;
  readonly termGraceSec: number;
  readonly pidAgeToleranceSec: number;
  readonly cmdPrefixChars: number;
  /** a job row older than this is not read (its job ended long ago; a live one would be past every cap × factor) */
  readonly rowHorizonH: number;
  /** one pass (observe → record) owns the pass state this long; a second observe inside it is «busy» (no interleaving) */
  readonly passLeaseMin: number;
  readonly strikes: { readonly count: number; readonly windowMin: number };
  readonly holdCellMin: number;
  readonly unmeasuredTtlMin: number;
  readonly owners: { readonly verdict: string; readonly cell: string; readonly body: string };
  readonly kinds: ReadonlyMap<string, KindCapDecl>;
  readonly searchWatch?: SearchWatchPolicy;
}

const pos = (v: unknown, name: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new Error(`job-overrun-reaper policy: ${name} must be a positive number`);
  return v;
};
const str = (v: unknown, name: string): string => {
  if (typeof v !== 'string' || !v.trim()) throw new Error(`job-overrun-reaper policy: ${name} must be a string`);
  return v;
};
const rec = (v: unknown, name: string): Record<string, unknown> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`job-overrun-reaper policy: ${name} must be a map`);
  return v as Record<string, unknown>;
};

/** Pure: parse the policy. `factorRange` = host-registry.yaml capacity_knobs.overrun_factor (the default must sit inside it). */
export function parseOverrunPolicy(text: string, factorRange?: { min: number; max: number }): OverrunPolicy {
  const d = rec(parse(text), 'root');
  const o = rec(d.overrun, 'overrun');
  const factorDefault = pos(o.factor_default, 'overrun.factor_default');
  if (factorRange && (factorDefault < factorRange.min || factorDefault > factorRange.max)) {
    throw new Error(`job-overrun-reaper policy: overrun.factor_default ${factorDefault} outside knob range [${factorRange.min}, ${factorRange.max}]`);
  }
  if (factorDefault < 1) throw new Error('job-overrun-reaper policy: overrun.factor_default below 1 would reap inside the declared cap');
  const kinds = new Map<string, KindCapDecl>();
  for (const [id, raw] of Object.entries(rec(d.kinds ?? {}, 'kinds'))) {
    const k = rec(raw, `kinds.${id}`);
    if (k.from !== undefined) {
      const f = rec(k.from, `kinds.${id}.from`);
      const unit = f.unit;
      if (unit !== 'ms' && unit !== 'sec' && unit !== 'min') throw new Error(`job-overrun-reaper policy: kinds.${id}.from.unit must be ms|sec|min`);
      kinds.set(id, { from: { file: str(f.file, `kinds.${id}.from.file`), path: str(f.path, `kinds.${id}.from.path`), unit } });
    } else kinds.set(id, { timeoutMin: pos(k.timeout_min, `kinds.${id}.timeout_min`) });
  }
  const s = rec(d.strikes, 'strikes');
  const owners = rec(d.owners, 'owners');
  const strList = (v: unknown, name: string): string[] => {
    if (!Array.isArray(v) || v.length === 0 || !v.every((x) => typeof x === 'string' && x.trim().length > 0)) {
      throw new Error(`job-overrun-reaper policy: ${name} must be a non-empty string list`);
    }
    return v.map((x) => x.trim());
  };
  let searchWatch: SearchWatchPolicy | undefined;
  if (d.search_watch !== undefined) {
    const sw = rec(d.search_watch, 'search_watch');
    searchWatch = {
      maxAgeSec: pos(sw.max_age_sec, 'search_watch.max_age_sec'),
      maxAgeWithReceiverSec: pos(sw.max_age_with_receiver_sec, 'search_watch.max_age_with_receiver_sec'),
      binaries: strList(sw.binaries, 'search_watch.binaries'),
      hqRoots: strList(sw.hq_roots, 'search_watch.hq_roots'),
      indexHint: str(sw.index_hint, 'search_watch.index_hint'),
    };
  }
  return {
    actor: str(d.actor, 'actor'),
    hostTopic: str(d.host_topic, 'host_topic'),
    factorDefault,
    termGraceSec: pos(o.term_grace_sec, 'overrun.term_grace_sec'),
    pidAgeToleranceSec: pos(o.pid_age_tolerance_sec, 'overrun.pid_age_tolerance_sec'),
    cmdPrefixChars: Math.floor(pos(o.cmd_prefix_chars, 'overrun.cmd_prefix_chars')),
    rowHorizonH: pos(o.row_horizon_h, 'overrun.row_horizon_h'),
    passLeaseMin: pos(rec(d.pass, 'pass').lease_min, 'pass.lease_min'),
    strikes: { count: Math.floor(pos(s.count, 'strikes.count')), windowMin: pos(s.window_min, 'strikes.window_min') },
    holdCellMin: pos(rec(d.hold, 'hold').cell_min, 'hold.cell_min'),
    unmeasuredTtlMin: pos(rec(d.unmeasured, 'unmeasured').ttl_min, 'unmeasured.ttl_min'),
    owners: { verdict: str(owners.verdict, 'owners.verdict'), cell: str(owners.cell, 'owners.cell'), body: str(owners.body, 'owners.body') },
    kinds,
    ...(searchWatch ? { searchWatch } : {}),
  };
}

/** Pure: a dotted path inside a parsed YAML document → minutes (`unit` of the source value) · null = absent / not a number. */
export function capFromDoc(doc: unknown, from: KindCapFrom): number | null {
  let cur: unknown = doc;
  for (const key of from.path.split('.')) {
    if (!cur || typeof cur !== 'object') return null;
    cur = (cur as Record<string, unknown>)[key];
  }
  if (typeof cur !== 'number' || !Number.isFinite(cur) || cur <= 0) return null;
  return from.unit === 'ms' ? cur / 60_000 : from.unit === 'sec' ? cur / 60 : cur;
}

export interface JobRegistration extends Registration { readonly kind: string; readonly job: string }
export const isJobRegistration = (r: Registration): r is JobRegistration => typeof r.kind === 'string' && typeof r.job === 'string';

export type HostSnapshot =
  | { readonly host: string; readonly reachable: true; readonly procs: readonly Proc[]; readonly registry: readonly Registration[] }
  | { readonly host: string; readonly reachable: false; readonly why: string };

interface JobRef { readonly host: string; readonly job: string; readonly kind: string; readonly cell?: string; readonly pid: number; readonly pgid: number }
export type Finding =
  | (JobRef & { readonly verdict: 'running'; readonly ageMin: number; readonly capMin: number; readonly limitMin: number })
  | (JobRef & { readonly verdict: 'overrun'; readonly ageMin: number; readonly capMin: number; readonly limitMin: number; readonly factor: number;
      readonly group: boolean; readonly cmd: string; readonly members: readonly number[]; readonly minAgeSec: number })
  | (JobRef & { readonly verdict: 'orphaned'; readonly why: string })
  | (JobRef & { readonly verdict: 'ungrouped'; readonly ageMin: number; readonly capMin: number; readonly limitMin: number; readonly why: string })
  | (JobRef & { readonly verdict: 'no-cap'; readonly ageMin: number })
  | (JobRef & { readonly verdict: 'pid-reused'; readonly why: string })
  | { readonly host: string; readonly verdict: 'search-overrun'; readonly pid: number; readonly pgid: number; readonly ageSec: number; readonly cmd: string; readonly minAgeSec: number; readonly hasReceiver?: boolean; readonly seat?: string; readonly why?: string }
  | { readonly host: string; readonly verdict: 'search-active'; readonly pid: number; readonly pgid: number; readonly ageSec: number; readonly cmd: string; readonly seat?: string; readonly why: string }
  | { readonly host: string; readonly verdict: 'unmeasurable'; readonly why: string };
export type OverrunFinding = Extract<Finding, { verdict: 'overrun' }>;
export type SearchOverrunFinding = Extract<Finding, { verdict: 'search-overrun' }>;

/** A killed process its parent has not waited for yet (ps shows «<defunct>») — no longer the job's work. */
export const isZombie = (p: Pick<Proc, 'command'>): boolean => /<defunct>/u.test(p.command);
const round1 = (n: number): number => Math.round(n * 10) / 10;

/**
 * Pure: judge every job row on every host. A finished job (leader and group gone) yields nothing. Identity before anything else:
 * a live process at the registered pid that is not the registered one (another command · another group · born after the row)
 * is «pid-reused» and never touched. A group whose leader died but whose members still hold the pgid is still the job (POSIX
 * does not hand out a pid while a group of that id lives). `self` = this process and its ancestors (never reaped).
 */
export function planOverruns(
  snaps: readonly HostSnapshot[], capMin: (kind: string) => number | null, factorFor: (host: string) => number,
  policy: Pick<OverrunPolicy, 'pidAgeToleranceSec' | 'cmdPrefixChars' | 'rowHorizonH'>, nowMs: number, self: ReadonlySet<number> = new Set(),
): Finding[] {
  const out: Finding[] = [];
  const tol = policy.pidAgeToleranceSec * 1000;
  for (const snap of snaps) {
    if (!snap.reachable) { out.push({ host: snap.host, verdict: 'unmeasurable', why: snap.why }); continue; }
    // the newest row per (job · pid) — a job re-registered after a restart is judged by its latest start
    const latest = new Map<string, JobRegistration>();
    for (const r of snap.registry) {
      if (!isJobRegistration(r) || !Number.isSafeInteger(r.pid) || r.pid <= 1) continue;
      const key = `${r.job}\u0000${r.pid}`;
      const prev = latest.get(key);
      if (!prev || Date.parse(prev.at) < Date.parse(r.at)) latest.set(key, r);
    }
    for (const r of latest.values()) {
      const ref: JobRef = { host: snap.host, job: r.job, kind: r.kind, ...(r.cell ? { cell: r.cell } : {}), pid: r.pid, pgid: r.pgid };
      const regAgeMs = nowMs - Date.parse(r.at);
      if (!Number.isFinite(regAgeMs) || regAgeMs < 0 || regAgeMs > policy.rowHorizonH * 3_600_000) continue;
      const group = r.pgid === r.pid;
      const leader = snap.procs.find((p) => p.pid === r.pid && !isZombie(p));
      if (!leader) {
        // r1 m1: without the registered leader nothing proves who owns the pgid now — members still holding it are reported
        // (a red row for RUN-DOCTOR / GUARDIAN), never signalled. Leader gone and nothing left = the job finished.
        const left = group ? snap.procs.filter((p) => p.pgid === r.pgid && p.pid > 1 && !isZombie(p)).length : 0;
        if (left > 0) out.push({ ...ref, verdict: 'orphaned', why: `leader ${r.pid} gone · ${left} process(es) still hold pgid ${r.pgid} — identity unprovable, not signalled` });
        continue;
      }
      {
        const prefix = r.cmd.slice(0, policy.cmdPrefixChars);
        const why = !leader.command.startsWith(prefix) ? `pid ${r.pid} now runs another command`
          : group && leader.pgid !== r.pgid ? `pid ${r.pid} now leads group ${leader.pgid} (registered ${r.pgid})`
          : leader.ageMs + tol < regAgeMs ? `pid ${r.pid} is ${Math.round(leader.ageMs / 1000)}s old — younger than its row (${Math.round(regAgeMs / 1000)}s)`
          : null;
        if (why) { out.push({ ...ref, verdict: 'pid-reused', why }); continue; }
      }
      // the job's process tree = its own process group (a fork inherits the pgid · no reparenting race). A job that did not lead
      // its own group has no exact tree (r1c m2: a ppid walk loses a child whose parent dies mid-signal) — it is measured and
      // reported «ungrouped» past its limit, never signalled.
      const members = (group ? snap.procs.filter((p) => p.pgid === r.pgid && p.pid > 1) : [leader]).filter((p) => !isZombie(p)).map((p) => p.pid);
      if (members.some((pid) => self.has(pid))) { out.push({ ...ref, verdict: 'pid-reused', why: 'group holds this reaper or its ancestor' }); continue; }
      const ageMin = round1(regAgeMs / 60_000);
      const cap = capMin(r.kind);
      if (cap === null) { out.push({ ...ref, verdict: 'no-cap', ageMin }); continue; }
      const factor = factorFor(snap.host);
      const limitMin = round1(cap * factor);
      const minAgeSec = Math.max(0, Math.floor((regAgeMs - tol) / 1000));
      if (regAgeMs > cap * factor * 60_000 && !group) out.push({ ...ref, verdict: 'ungrouped', ageMin, capMin: round1(cap), limitMin,
        why: `pid ${r.pid} does not lead its own process group — no exact tree to end · reported, not signalled` });
      else if (regAgeMs > cap * factor * 60_000) out.push({ ...ref, verdict: 'overrun', ageMin, capMin: round1(cap), limitMin, factor, group, cmd: r.cmd, members, minAgeSec });
      else out.push({ ...ref, verdict: 'running', ageMin, capMin: round1(cap), limitMin });
    }
  }
  return out;
}

const sq = (t: string): string => `'${t.replace(/'/gu, `'\\''`)}'`;

/**
 * Pure: the host shell that ends ONE job's process group. Identity first, on the host, right before any signal (r1 m1): the registered
 * leader must be alive, run the registered command (prefix), still lead the registered group and be at least `minAgeSec` old (born
 * before its row) — else REFUSED and nothing is signalled. Then `-pgid` only: TERM → grace → KILL → the members left (a child forked
 * during the grace inherits the pgid, so it is signalled and counted — r1c m2). A job that is not a group leader is refused here
 * (planOverruns never plans one). Never a pattern. Output lines: REFUSED <why> | TERM | KILL | LEFT=<n>.
 */
export function groupKillScript(f: Pick<OverrunFinding, 'pid' | 'pgid' | 'group' | 'cmd' | 'minAgeSec'>, graceSec: number, prefixChars: number): string {
  const p = Math.floor(f.pid); const g = Math.floor(f.pgid); const minAge = Math.max(0, Math.floor(f.minAgeSec));
  if (!f.group || g !== p) return 'echo "REFUSED not a group leader"';
  if (!(p > 1)) return 'echo "REFUSED bad pid"';
  // a zombie (state Z · killed, not yet waited by its parent) holds no CPU and cannot be signalled further — not «left»
  const count = `ps -axo pgid=,stat= | awk -v g=${g} '$1==g && $2 !~ /^Z/' | wc -l | tr -d ' '`;
  const signal = (sig: string) => `kill -${sig} -- -${g} 2>/dev/null || kill -${sig} -${g} 2>/dev/null`;
  return [
    `p=${p}; g=${g}; exp=${sq(f.cmd.slice(0, prefixChars))}`,
    'kill -0 "$p" 2>/dev/null || { echo "REFUSED leader gone"; exit 0; }',
    'st=$(ps -o stat= -p "$p" 2>/dev/null); case "$st" in Z*) echo "REFUSED leader gone"; exit 0;; esac',
    `c=$(ps -o command= -p "$p" 2>/dev/null | cut -c1-${prefixChars}); pg=$(ps -o pgid= -p "$p" 2>/dev/null | tr -d ' ')`,
    `et=$(ps -o etime= -p "$p" 2>/dev/null | awk -F'[-:]' '{n=NF; s=$n+$(n-1)*60; if(n>=3)s+=$(n-2)*3600; if(n>=4)s+=$(n-3)*86400; print s}')`,
    '[ "$c" = "$exp" ] || { echo "REFUSED command"; exit 0; }',
    '[ "$pg" = "$g" ] || { echo "REFUSED group"; exit 0; }',
    `[ -n "$et" ] && [ "$et" -ge ${minAge} ] || { echo "REFUSED younger than its row"; exit 0; }`,
    `${signal('TERM')}; echo TERM`,
    `sleep ${Math.max(0, graceSec)}`,
    `n=$(${count}); if [ "$n" -gt 0 ]; then ${signal('KILL')}; echo KILL; sleep 1; fi`,
    `n=$(${count}); echo "LEFT=$n"`,
  ].join('\n');
}

/** reaped = LEFT=0 and re-measured empty · unverified = the reaper could not re-measure (host gone · unreachable) — a failure, never a strike. */
export type KillResult = 'reaped' | 'refused' | 'gone' | 'kill-failed' | 'unverified';
export interface KillOutcome { readonly result: KillResult; readonly term: boolean; readonly kill: boolean; readonly left: number | null; readonly why?: string }
/** Pure: the kill script's output → outcome. No output (ssh died) = kill-failed · LEFT>0 = kill-failed. */
export function parseKillOutput(out: string): KillOutcome {
  const refused = /^REFUSED (.*)$/mu.exec(out);
  if (refused) return { result: 'refused', term: false, kill: false, left: null, why: refused[1]!.trim() };
  if (/^GONE$/mu.test(out)) return { result: 'gone', term: false, kill: false, left: 0 };
  const term = /^TERM$/mu.test(out); const kill = /^KILL$/mu.test(out);
  const m = /^LEFT=(\d+)$/mu.exec(out);
  const left = m ? Number(m[1]) : null;
  return { result: left === 0 ? 'reaped' : 'kill-failed', term, kill, left, ...(left === null ? { why: 'no LEFT line (transport lost)' } : {}) };
}

export interface LedgerRow {
  readonly at: string; readonly host: string; readonly verdict: Finding['verdict'] | KillResult;
  readonly job?: string; readonly kind?: string; readonly cell?: string; readonly pid?: number; readonly pgid?: number;
  readonly ageMin?: number; readonly capMin?: number; readonly limitMin?: number; readonly why?: string; readonly by: string;
}
export interface Verdict {
  readonly at: string; readonly signature: string; readonly kind: string; readonly route: string; readonly owner: string;
  readonly count: number; readonly cell?: string; readonly host?: string; readonly jobs: readonly string[]; readonly detail: string;
}

/**
 * Pure: reaped rows → RUN-DOCTOR verdicts. A kind reaped `strikes.count` times inside the window is one verdict. The route follows
 * RUN-DOCTOR's rnr: the last N share a cell → the cell's failure signature → BRD (and the desk holds that cell) · they share a host →
 * the body → GUARDIAN · else RUN-DOCTOR itself. A signature already judged inside the window is not judged again.
 */
export function strikeVerdicts(rows: readonly LedgerRow[], prior: readonly Verdict[], policy: Pick<OverrunPolicy, 'strikes' | 'owners'>, nowMs: number): Verdict[] {
  const since = nowMs - policy.strikes.windowMin * 60_000;
  const reaped = rows.filter((r) => r.verdict === 'reaped' && r.kind && Date.parse(r.at) >= since)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const byKind = new Map<string, LedgerRow[]>();
  for (const r of reaped) byKind.set(r.kind!, [...(byKind.get(r.kind!) ?? []), r]);
  const judged = new Set(prior.filter((v) => Date.parse(v.at) >= since).map((v) => v.signature));
  const out: Verdict[] = [];
  for (const [kind, list] of byKind) {
    if (list.length < policy.strikes.count) continue;
    const last = list.slice(-policy.strikes.count);
    const cell = last[0]!.cell && last.every((r) => r.cell === last[0]!.cell) ? last[0]!.cell : undefined;
    const host = !cell && last.every((r) => r.host === last[0]!.host) ? last[0]!.host : undefined;
    const route = cell ? policy.owners.cell : host ? policy.owners.body : policy.owners.verdict;
    const signature = `job-overrun:${kind}:${cell ? `cell:${cell}` : host ? `host:${host}` : 'kind'}`;
    if (judged.has(signature)) continue;
    judged.add(signature);
    const detail = `잡 종류 ${kind} 가 ${policy.strikes.windowMin}분 안에 ${list.length}회 상한 초과로 수거됨`
      + `${cell ? ` · 같은 칸 ${cell} (칸 보류 · ${policy.owners.cell})` : host ? ` · 같은 몸 ${host} (${policy.owners.body})` : ''}`
      + ` · 최근: ${last.map((r) => `${r.host}/${r.job} ${r.ageMin}m>${r.limitMin}m`).join(' · ')}`;
    out.push({ at: new Date(nowMs).toISOString(), signature, kind, route, owner: policy.owners.verdict, count: list.length,
      ...(cell ? { cell } : {}), ...(host ? { host } : {}), jobs: last.map((r) => r.job!), detail });
  }
  return out;
}

/** Pure: findings → the pass's counts (graph decision inputs). */
export function passCounts(findings: readonly Finding[]): {
  overruns: number; search_overruns: number; search_active: number; running: number; no_cap: number; refused: number; orphaned: number; ungrouped: number; unmeasured: number;
} {
  const n = (v: Finding['verdict']) => findings.filter((f) => f.verdict === v).length;
  return {
    overruns: n('overrun'),
    search_overruns: n('search-overrun'),
    search_active: n('search-active'),
    running: n('running'),
    no_cap: n('no-cap'),
    refused: n('pid-reused'),
    orphaned: n('orphaned'),
    ungrouped: n('ungrouped'),
    unmeasured: n('unmeasurable'),
  };
}

const SHELL_BINS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);

function isWideSegment(seg: readonly string[], sw: SearchWatchPolicy, depth: number, cwd?: string): boolean {
  const words = unwrapCommandPrefix(seg);
  const binToken = words[0];
  if (!binToken) return false;
  const body = extractShellBody(words);
  if (body !== undefined) return depth <= 4 && isHqWideSearch(body, sw, depth + 1, cwd);
  const bin = binToken.split('/').pop() ?? binToken;
  if (!sw.binaries.includes(bin)) return false;
  const { targets, implicitDot } = extractSearchTargets(bin, words.slice(1));
  const roots = [...sw.hqRoots, ...DEFAULT_WIDE_ROOTS];
  const candidates = implicitDot && cwd ? ['.'] : targets;
  return candidates.some((arg) => isWideSearchTarget(arg, cwd, roots));
}

/** Pure: true when `command` invokes a watched search binary across an HQ-wide, state, or home root (never a narrow subpath). */
export function isHqWideSearch(command: string, sw: SearchWatchPolicy, depth = 0, cwd?: string): boolean {
  if (depth > 4) return false;
  for (const seg of splitShellSegments(command)) {
    if (isWideSegment(seg, sw, depth, cwd)) return true;
  }
  return false;
}

function procBinName(command: string): string {
  const seg = splitShellSegments(command)[0];
  const first = seg?.[0] ?? '';
  return (first.split('/').pop() ?? first).replace(/^-/u, '');
}

/** `bash -s`, `sh -c …`: a shell that somebody fed. A shell that runs a script file, or one that a person sits at, is a launcher of its own (launchd starts such scripts with parent 1). */
function isFedShell(command: string): boolean {
  if (!SHELL_BINS.has(procBinName(command))) return false;
  for (const word of command.trim().split(/\s+/u).slice(1)) {
    if (!word.startsWith('-')) return false;
    if (/^-[^-]*[sc]/u.test(word)) return true;
  }
  return false;
}

/** Pure: true when the search's launcher is confirmed gone (ppid 1, or only orphaned fed shells such as `bash -s` above it).
 *  Terminal-attached commands (`tty` set) and processes whose launcher is unknown (`ppid > 1` not in `procByPid`, or invalid `ppid`) stay untouched. */
export function isSearchLauncherGone(p: Proc, procByPid: ReadonlyMap<number, Proc>): boolean {
  if (p.tty && p.tty !== '?' && p.tty !== '??' && p.tty !== '-') return false;
  let cur: Proc = p;
  for (let depth = 0; depth < 16; depth++) {
    if (!Number.isSafeInteger(cur.ppid) || cur.ppid <= 0) return false;
    if (cur.ppid === 1) return true;
    const parent = procByPid.get(cur.ppid);
    if (!parent) return false;
    if (!isFedShell(parent.command)) return false;
    cur = parent;
  }
  return false;
}

/** Pure: resolve the seat that launched a search command when visible in path/env/args. */
export function extractSearchSeat(command: string): string | undefined {
  const pathMatch = /\/(?:seats|seat-state)\/([A-Za-z0-9_-]+)(?:\/|\s|$)/u.exec(command)
    ?? /ELANOUS_SEAT=([A-Za-z0-9_-]+)/u.exec(command)
    ?? /\b(HAND-\d+)\b/u.exec(command);
  return pathMatch ? pathMatch[1]!.toUpperCase() : undefined;
}

/**
 * Pure: inspect every reachable host's process table for HQ-wide searches older than `sw.maxAgeSec`.
 * - If an output receiver is active → `search-active` (notify, never kill).
 * - Else if launcher is gone (directly or via orphaned shell such as `bash -s`) → `search-overrun` (reap ONLY that single PID).
 */
export function planSearchWatches(
  snaps: readonly HostSnapshot[],
  sw: SearchWatchPolicy,
  self: ReadonlySet<number> = new Set(),
  hasReceiver: (host: string, pid: number, procs: readonly Proc[]) => boolean = () => false,
): Finding[] {
  const out: Finding[] = [];
  const capMs = sw.maxAgeSec * 1000;
  const receiverCapMs = sw.maxAgeWithReceiverSec * 1000;
  for (const snap of snaps) {
    if (!snap.reachable) continue;
    const procByPid = new Map(snap.procs.map((p) => [p.pid, p] as const));
    for (const p of snap.procs) {
      if (p.pid <= 1 || isZombie(p) || self.has(p.pid)) continue;
      if (!isHqWideSearch(p.command, sw, 0, p.cwd) || p.ageMs < capMs) continue;
      const seat = extractSearchSeat(p.command);
      const ageSec = Math.round(p.ageMs / 1000);
      const cmd = p.command.slice(0, 200);
      const receiver = hasReceiver(snap.host, p.pid, snap.procs);
      if (receiver && p.ageMs < receiverCapMs) {
        out.push({ host: snap.host, verdict: 'search-active', pid: p.pid, pgid: p.pgid, ageSec, cmd, ...(seat ? { seat } : {}), why: 'output receiver active — not killed' });
        continue;
      }
      if (isSearchLauncherGone(p, procByPid)) {
        const limitSec = receiver ? sw.maxAgeWithReceiverSec : sw.maxAgeSec;
        const why = receiver
          ? `active output receiver search exceeded ${limitSec}s (${ageSec}s)`
          : `orphaned root search without output receiver exceeded ${limitSec}s (${ageSec}s)`;
        out.push({
          host: snap.host, verdict: 'search-overrun', pid: p.pid, pgid: p.pgid, ageSec, cmd,
          minAgeSec: Math.max(0, Math.floor((p.ageMs - 5_000) / 1000)),
          hasReceiver: receiver, why, ...(seat ? { seat } : {}),
        });
      }
    }
  }
  return out;
}

/**
 * Pure: host shell script that ends ONE orphaned HQ-wide search PID (never `-pgid`, never `pkill`).
 * Re-verifies alive, non-zombie, command prefix, minAgeSec, and gone launcher (walking up orphaned shell wrappers such as `bash -s`) right before signalling.
 */
export function singlePidKillScript(f: Pick<SearchOverrunFinding, 'pid' | 'cmd' | 'minAgeSec'>, graceSec: number, prefixChars: number): string {
  const p = Math.floor(f.pid);
  const minAge = Math.max(0, Math.floor(f.minAgeSec));
  if (!(p > 1)) return 'echo "REFUSED bad pid"';
  const count = `ps -axo pid=,stat= | awk -v p=${p} '$1==p && $2 !~ /^Z/' | wc -l | tr -d ' '`;
  return [
    `p=${p}; exp=${sq(f.cmd.slice(0, prefixChars))}`,
    'kill -0 "$p" 2>/dev/null || { echo "GONE"; exit 0; }',
    'st=$(ps -o stat= -p "$p" 2>/dev/null); case "$st" in Z*) echo "GONE"; exit 0;; esac',
    `c=$(ps -o command= -p "$p" 2>/dev/null | cut -c1-${prefixChars})`,
    `et=$(ps -o etime= -p "$p" 2>/dev/null | awk -F'[-:]' '{n=NF; s=$n+$(n-1)*60; if(n>=3)s+=$(n-2)*3600; if(n>=4)s+=$(n-3)*86400; print s}')`,
    '[ "$c" = "$exp" ] || { echo "REFUSED command"; exit 0; }',
    `[ -n "$et" ] && [ "$et" -ge ${minAge} ] || { echo "REFUSED younger than watch cap"; exit 0; }`,
    'cur="$p"; depth=0',
    'while [ "$depth" -lt 16 ]; do',
    '  pp=$(ps -o ppid= -p "$cur" 2>/dev/null | tr -d \' \')',
    '  [ -n "$pp" ] || { echo "REFUSED unknown parent"; exit 0; }',
    '  [ "$pp" -eq 1 ] && break',
    '  pc=$(ps -o comm= -p "$pp" 2>/dev/null | awk -F/ \'{print $NF}\' | sed \'s/^-//\')',
    '  [ -n "$pc" ] || break',
    '  case "$pc" in sh|bash|zsh|dash|ksh) ;; *) echo "REFUSED parent alive"; exit 0 ;; esac',
    // Only a fed shell (`-s`, `-c`) can be left behind; one that runs a script file is at work.
    '  fed=; set -f; set -- $(ps -o args= -p "$pp" 2>/dev/null); set +f; [ "$#" -gt 0 ] && shift',
    '  for a in "$@"; do case "$a" in --*) ;; -*[sc]*) fed=1; break ;; -*) ;; *) break ;; esac; done',
    '  [ -n "$fed" ] || { echo "REFUSED parent alive"; exit 0; }',
    '  cur="$pp"; depth=$((depth + 1))',
    'done',
    'if [ "$depth" -ge 16 ]; then echo "REFUSED parent alive"; exit 0; fi',
    'kill -TERM "$p" 2>/dev/null; echo TERM',
    `sleep ${Math.max(0, graceSec)}`,
    `n=$(${count}); if [ "$n" -gt 0 ]; then kill -KILL "$p" 2>/dev/null; echo KILL; sleep 1; fi`,
    `n=$(${count}); echo "LEFT=$n"`,
  ].join('\n');
}
