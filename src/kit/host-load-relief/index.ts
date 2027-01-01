// kit/host-load-relief — GUARDIAN-LOAD-ACT-BODY (0.4.20 P0 · CEO 12-19 13:3x «수호자가 부하를 줄일 수 있는 몸도 조치»).
// The guardian's body for a saturated host: observe (load/ncpu ⊕ top processes) → judge (sustained over the act line) →
// ① drain the host's new work ② reap certain orphans by exact PID ③ card what only a person may stop ④ release on recovery.
// Policy and story: graphs/policies/host-load-relief.yaml. Live adapters (ssh · files · mail): ./live.ts.
//
// 세 얼굴:
//   관측 = one `ps` table per over-line host (all users · CPU · RSS · etime · PPID) → a facts row (top N) in the relief ledger
//   판단 근거 = the policy (ops-value overlay) ⊕ kit/immune planKill (no live registration · orphan · Treg) ⊕ never_reap classes
//   수복과 인계 = drain / killExact / release ports · one OP card for the hot processes it may not touch · before/after rows
import type { KillerPolicy, KillerTarget } from '../immune/t-killer.js';
import type { Proc, ReapCandidate, Registration } from '../reap/index.js';

export interface ReliefPolicy {
  readonly enabled: boolean;
  readonly overLoadPerCpu: number;
  readonly sustainMin: number;
  readonly recoverLoadPerCpu: number;
  readonly drainHoldMin: number;
  readonly drainStages: readonly string[];
  readonly factsEveryMin: number;
  readonly reapPerTickMax: number;
  readonly topProcs: number;
  readonly humanCardMinCpu: number;
  readonly humanCardEveryMin: number;
  readonly orphanTargets: readonly KillerTarget[];
  readonly neverReap: ReadonlyArray<{ readonly class: string; readonly command: string }>;
}

const pos = (v: unknown, name: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new Error(`host-load-relief: ${name} must be a positive number`);
  return v;
};
const posInt = (v: unknown, name: string): number => {
  const n = pos(v, name);
  if (!Number.isInteger(n)) throw new Error(`host-load-relief: ${name} must be a positive integer`);
  return n;
};
const regex = (s: unknown, name: string): string => {
  if (typeof s !== 'string' || !s.trim()) throw new Error(`host-load-relief: ${name} must be a non-empty regex`);
  new RegExp(s, 'u'); // throws on a bad pattern — refused whole
  return s;
};

/** Pure: the YAML (after the ops-value overlay) → the policy. Anything malformed throws (the caller keeps last pulse's state). */
export function parseReliefPolicy(doc: unknown): ReliefPolicy {
  const o = (doc && typeof doc === 'object' ? doc : {}) as Record<string, unknown>;
  if (typeof o.enabled !== 'boolean') throw new Error('host-load-relief: enabled must be a boolean');
  const over = pos(o.over_load_per_cpu, 'over_load_per_cpu');
  const recover = pos(o.recover_load_per_cpu, 'recover_load_per_cpu');
  if (!(recover < over)) throw new Error('host-load-relief: recover_load_per_cpu must be below over_load_per_cpu');
  const stages = Array.isArray(o.drain_stages) ? o.drain_stages.filter((s): s is string => typeof s === 'string' && !!s.trim()) : [];
  if (!stages.length) throw new Error('host-load-relief: drain_stages must name at least one stage');
  const targets = Array.isArray(o.orphan_targets) ? o.orphan_targets : [];
  if (!targets.length) throw new Error('host-load-relief: orphan_targets must name at least one shape');
  const orphanTargets = targets.map((t, i) => {
    const r = (t && typeof t === 'object' ? t : {}) as Record<string, unknown>;
    if (typeof r.id !== 'string' || !r.id.trim()) throw new Error(`host-load-relief: orphan_targets[${i}].id missing`);
    const minCpu = typeof r.min_cpu === 'number' && r.min_cpu >= 0 ? r.min_cpu : -1;
    if (minCpu < 0) throw new Error(`host-load-relief: orphan_targets[${i}].min_cpu must be ≥ 0`);
    return { id: r.id, command: regex(r.command, `orphan_targets[${i}].command`), max_age_min: pos(r.max_age_min, `orphan_targets[${i}].max_age_min`), min_cpu: minCpu };
  });
  const never = Array.isArray(o.never_reap) ? o.never_reap : [];
  const neverReap = never.map((t, i) => {
    const r = (t && typeof t === 'object' ? t : {}) as Record<string, unknown>;
    if (typeof r.class !== 'string' || !r.class.trim()) throw new Error(`host-load-relief: never_reap[${i}].class missing`);
    return { class: r.class, command: regex(r.command, `never_reap[${i}].command`) };
  });
  return {
    enabled: o.enabled, overLoadPerCpu: over, sustainMin: pos(o.sustain_min, 'sustain_min'), recoverLoadPerCpu: recover,
    drainHoldMin: pos(o.drain_hold_min, 'drain_hold_min'), drainStages: stages, factsEveryMin: pos(o.facts_every_min, 'facts_every_min'),
    reapPerTickMax: posInt(o.reap_per_tick_max, 'reap_per_tick_max'), topProcs: posInt(o.top_procs, 'top_procs'),
    humanCardMinCpu: pos(o.human_card_min_cpu, 'human_card_min_cpu'), humanCardEveryMin: pos(o.human_card_every_min, 'human_card_every_min'),
    orphanTargets, neverReap,
  };
}

// ── observation: one all-users process table ⊕ the login that ran it ─────────────────────────────────────────────────────
export interface ProcRow extends Proc { readonly rssKb: number; readonly user: string }
/** One shell line: the login on THAT host, then every process (all users — a root daemon is named, never reaped). */
export const PROC_TABLE_CMD = 'id -un; ps -axo pid=,ppid=,pgid=,etime=,pcpu=,rss=,user=,command=';

/** `[[dd-]hh:]mm:ss` → ms (ps etime). */
const etimeMs = (s: string): number => {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/u.exec(s.trim());
  return m ? (((Number(m[1] ?? 0) * 24 + Number(m[2] ?? 0)) * 60 + Number(m[3])) * 60 + Number(m[4])) * 1_000 : 0; // 출처: ps(1) etime format
};

/** Pure: PROC_TABLE_CMD output → the login ⊕ the rows. No login line = unreadable (null). */
export function parseProcTable(text: string): { readonly user: string; readonly procs: readonly ProcRow[] } | null {
  const lines = text.replace(/\r/gu, '').split('\n');
  const user = (lines.shift() ?? '').trim();
  if (!user || /\s/u.test(user)) return null;
  const procs = lines.flatMap(line => {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+([\d.]+)\s+(\d+)\s+(\S+)\s+(.*)$/u.exec(line);
    return m ? [{ pid: Number(m[1]), ppid: Number(m[2]), pgid: Number(m[3]), ageMs: etimeMs(m[4]!), cpu: Number(m[5]), rssKb: Number(m[6]), user: m[7]!, command: m[8]!.trim() }] : [];
  });
  return { user, procs };
}

// ── state (per host: since when over · the drain this organ holds · last facts / card) ───────────────────────────────────
export interface ReliefHostState {
  readonly overSince: string | null;
  /** `okAt` = the last drain/renewal that succeeded (absent = `at`) — past drain_hold_min of it the clamps have lapsed: not reported as drained */
  readonly drained: { readonly at: string; readonly load1: number; readonly ratio: number; readonly okAt?: string } | null;
  readonly factsAt?: string;
  readonly cardAt?: string;
  /** acts whose «after» load is still unwritten — one per act (drain ⊕ reap in one pulse keep both) · written on the next measured pulse */
  readonly pendingAfter?: ReadonlyArray<{ readonly act: string; readonly at: string; readonly load1: number }> | null;
}
export interface ReliefState { readonly hosts: Readonly<Record<string, ReliefHostState>> }

export interface ReliefHostIn { readonly host: string; readonly reachable: boolean; readonly load1: number | null; readonly ncpu: number | null }

export interface ReliefRow {
  readonly at: string;
  readonly kind: 'host-load-facts' | 'host-load-act';
  readonly host: string;
  readonly action?: 'drain' | 'orphan-reap' | 'human-card' | 'drain-release' | 'drain-renew' | 'act-after' | 'observe-failed' | 'hq-step' | 'hq-undo';
  readonly ok?: boolean;
  readonly load1: number | null;
  readonly ncpu: number | null;
  readonly ratio: number | null;
  readonly before?: number | null;
  readonly after?: number | null;
  readonly line: string;
  readonly facts?: Readonly<Record<string, unknown>>;
}

export interface ReliefPorts {
  /** the host's PROC_TABLE_CMD output · null = could not read (ssh / ps failed) */
  readonly observe: (host: string) => string | null;
  /** live registrations on the host (kit/reap registry · job rows) — a group one holds is never an orphan */
  readonly registry: (host: string) => readonly Registration[];
  /** close the host's new work until `untilMs` (renewal is idempotent) */
  readonly drain: (host: string, untilMs: number, why: string) => { readonly ok: boolean; readonly line: string };
  /** lift the drain this organ wrote */
  readonly release: (host: string, why: string) => { readonly ok: boolean; readonly line: string };
  /** exact-PID kill (kit/reap killExact — re-verifies the command prefix · TERM then KILL) */
  readonly kill: (host: string, cands: readonly ReapCandidate[]) => { readonly killed: readonly number[]; readonly skipped: readonly number[] };
  /** one OP card (idempotent by key) — the id, or null when not written */
  readonly card: (key: string, body: string) => number | string | null;
  readonly record: (row: ReliefRow) => void;
}

export interface ReliefHostOut {
  readonly host: string;
  /** ok · over (not yet sustained) · sustained (acting) · drained (holding, between the lines) · unmeasured */
  readonly status: 'ok' | 'over' | 'sustained' | 'drained' | 'unmeasured';
  readonly ratio: number | null;
  readonly drained: boolean;
  /** the drain started this pulse */
  readonly drainedNow: boolean;
  readonly reaped: readonly number[];
  readonly human: number;
  readonly acted: boolean;
  readonly why: string;
}
export interface ReliefResult { readonly at: string; readonly hosts: readonly ReliefHostOut[]; readonly state: ReliefState; readonly enabled: boolean; readonly drainStages: readonly string[] }

const r3 = (n: number): number => Math.round(n * 1000) / 1000;
const mins = (fromIso: string | undefined | null, nowMs: number): number => (fromIso ? (nowMs - Date.parse(fromIso)) / 60_000 : Number.POSITIVE_INFINITY);

/** Pure: who on this host may be reaped (planKill over our own rows ⊕ never_reap filter) and who only a person may stop. */
export function judgeProcs(input: {
  readonly host: string; readonly table: { readonly user: string; readonly procs: readonly ProcRow[] }; readonly registry: readonly Registration[];
  readonly nowMs: number; readonly policy: ReliefPolicy; readonly treg: unknown; readonly tolerance: KillerPolicy['killer']['tolerance_classes'];
  readonly self?: ReadonlySet<number>;
}): { readonly reap: readonly ReapCandidate[]; readonly human: readonly ProcRow[]; readonly refused: ReadonlyArray<{ pid: number; reason: string }> } {
  const never = input.policy.neverReap.map(n => ({ cls: n.class, re: new RegExp(n.command, 'u') }));
  const isNever = (p: ProcRow): boolean => never.some(n => n.re.test(p.command));
  // «certain orphan» = PPID 1 exactly (a parent of another user is still a parent — never «gone» by omission)
  const mine = input.table.procs.filter(p => p.user === input.table.user && p.ppid === 1 && !isNever(p));
  const killer: KillerPolicy = { apiVersion: 'elanous/immune@1', killer: { owner: 'GUARDIAN', window_min: 1, targets: [...input.policy.orphanTargets], tolerance_classes: [...input.tolerance] } };
  const { planKill } = require('../immune/t-killer.js') as typeof import('../immune/t-killer.js');
  const d = planKill({ procs: mine, registry: input.registry, nowMs: input.nowMs, policy: killer, tregPolicy: input.treg, host: input.host, self: input.self, priorInWindow: [] });
  const byPid = new Map(mine.map(p => [p.pid, p] as const));
  const reap = d.plans.slice(0, input.policy.reapPerTickMax).flatMap(k => {
    const p = byPid.get(k.pid);
    return p ? [{ pid: p.pid, pgid: p.pgid, ageMs: p.ageMs, cpu: p.cpu, command: p.command, why: `host-load-relief ${k.signature.cause}` }] : [];
  });
  const reaping = new Set(reap.map(c => c.pid));
  const human = input.table.procs.filter(p => !reaping.has(p.pid) && p.cpu >= input.policy.humanCardMinCpu && !input.self?.has(p.pid));
  return { reap, human, refused: d.refused };
}

const top = (procs: readonly ProcRow[], n: number, nowMs: number) => [...procs].sort((a, b) => b.cpu - a.cpu).slice(0, n).map(p => ({
  pid: p.pid, ppid: p.ppid, cpu: p.cpu, rssMb: Math.round(p.rssKb / 1024), ageH: Math.round(p.ageMs / 360_000) / 10, user: p.user, cmd: p.command.slice(0, 160),
  startedAt: new Date(nowMs - p.ageMs).toISOString(),
}));

/** One pass over the probed hosts. Never throws for one host's failure (that host's row says why). */
export function runHostLoadRelief(input: {
  readonly hosts: readonly ReliefHostIn[]; readonly state: ReliefState; readonly policy: ReliefPolicy; readonly nowMs: number;
  readonly treg: unknown; readonly tolerance: KillerPolicy['killer']['tolerance_classes']; readonly self?: ReadonlyMap<string, ReadonlySet<number>>;
}, ports: ReliefPorts): ReliefResult {
  const { policy, nowMs } = input;
  const at = new Date(nowMs).toISOString();
  const next: Record<string, ReliefHostState> = { ...input.state.hosts };
  const out: ReliefHostOut[] = [];
  const rec = (row: ReliefRow): void => { try { ports.record(row); } catch { /* the ledger is observation — the act already happened */ } };
  for (const h of input.hosts) {
    const prev: ReliefHostState = next[h.host] ?? { overSince: null, drained: null };
    const measured = h.reachable && typeof h.load1 === 'number' && Number.isFinite(h.load1) && h.load1 >= 0 && typeof h.ncpu === 'number' && h.ncpu > 0;
    if (!measured) {
      // an unmeasured host is never «recovered» nor «sustained» on a guess: the over streak restarts (a gap is not continuity) and a
      // drain whose last good write is older than drain_hold_min is reported lapsed (its clamps expired), not drained
      const lapsed = !!prev.drained && nowMs - Date.parse(prev.drained.okAt ?? prev.drained.at) >= policy.drainHoldMin * 60_000;
      next[h.host] = { ...prev, overSince: null };
      out.push({ host: h.host, status: 'unmeasured', ratio: null, drained: !!prev.drained && !lapsed, drainedNow: false, reaped: [], human: 0, acted: false, why: `load/ncpu unmeasured this pulse${lapsed ? ` · drain lapsed (no renewal past ${policy.drainHoldMin}m)` : ''}` });
      continue;
    }
    const load1 = h.load1 as number; const ncpu = h.ncpu as number; const ratio = r3(load1 / ncpu);
    let st: ReliefHostState = prev;
    const base = { at, host: h.host, load1, ncpu, ratio } as const;
    // the «after» of the last act — the first measured pulse after it
    // a single-object pendingAfter (an earlier draft of this state) migrates to the one-element list — its «after» is still written
    const rawPend = st.pendingAfter as unknown;
    const pend: ReadonlyArray<{ act: string; at: string; load1: number }> = Array.isArray(rawPend) ? rawPend
      : rawPend && typeof rawPend === 'object' && typeof (rawPend as { at?: unknown }).at === 'string' ? [rawPend as { act: string; at: string; load1: number }] : [];
    st = { ...st, pendingAfter: pend };
    const due = pend.filter(p => Date.parse(p.at) < nowMs);
    for (const p of due) rec({ ...base, kind: 'host-load-act', action: 'act-after', ok: true, before: p.load1, after: load1, line: `${p.act} @${p.at}: load ${p.load1} → ${load1}`, facts: { act: p.act } });
    if (due.length) st = { ...st, pendingAfter: pend.filter(p => !due.includes(p)) };
    const pending = (act: string): ReliefHostState['pendingAfter'] => [...(st.pendingAfter ?? []), { act, at, load1 }];
    // a renewal of a live drain: ok → okAt moves · failed → one row (the next pulse retries) and, once the last good write is older than
    // drain_hold_min, the clamps have lapsed → the host is no longer reported as drained (release is still tried on recovery)
    const renewed = (r: { ok: boolean; line: string }): void => {
      if (!st.drained) return;
      if (r.ok) { st = { ...st, drained: { ...st.drained, okAt: at } }; return; }
      rec({ ...base, kind: 'host-load-act', action: 'drain-renew', ok: false, before: st.drained.load1, after: load1, line: r.line });
    };
    const live = (): boolean => !!st.drained && nowMs - Date.parse(st.drained.okAt ?? st.drained.at) < policy.drainHoldMin * 60_000;
    // judged on the exact ratio (the rounded `ratio` is for rows only — 3.0004 is over 3.0, 1.4996 is under 1.5)
    const exact = load1 / ncpu;
    const over = exact > policy.overLoadPerCpu;
    const recovered = exact < policy.recoverLoadPerCpu;
    st = { ...st, overSince: over ? (st.overSince ?? at) : null };
    const sustained = over && mins(st.overSince, nowMs) >= policy.sustainMin;
    let acted = false; let drained = live(); let drainedNow = false; const reaped: number[] = []; let human = 0; let why = '';
    if (recovered && st.drained && policy.enabled) {
      const r = (() => { try { return ports.release(h.host, `load/ncpu ${ratio} < ${policy.recoverLoadPerCpu}`); } catch (e) { return { ok: false, line: `release threw ${String(e).slice(0, 80)}` }; } })();
      rec({ ...base, kind: 'host-load-act', action: 'drain-release', ok: r.ok, before: st.drained.load1, after: load1, line: r.line });
      if (r.ok) { st = { ...st, drained: null }; drained = false; acted = true; }
      why = r.line;
    }
    if (!sustained || !policy.enabled) {
      if (st.drained && !recovered && policy.enabled) {
        // between the lines: keep the drain alive (renewal is idempotent · a row only when it fails) until load/ncpu falls under the recover line
        renewed((() => { try { return ports.drain(h.host, nowMs + policy.drainHoldMin * 60_000, `host-load-relief hold load/ncpu ${ratio} ≥ ${policy.recoverLoadPerCpu}`); } catch (e) { return { ok: false, line: `drain renew threw ${String(e).slice(0, 80)}` }; } })());
        drained = live();
        if (!drained) why = `drain lapsed — renewal failed past ${policy.drainHoldMin}m · load/ncpu ${ratio}`;
      }
      const status = sustained ? 'sustained' : over ? 'over' : drained ? 'drained' : 'ok';
      if (sustained && !policy.enabled) why = `repair off (host-load-relief.yaml enabled: false) — observe only · load/ncpu ${ratio}`;
      else if (!why) why = over ? `load/ncpu ${ratio} > ${policy.overLoadPerCpu} since ${st.overSince} (< ${policy.sustainMin}m)` : `load/ncpu ${ratio}`;
      if (sustained && mins(st.factsAt, nowMs) >= policy.factsEveryMin) {
        const t = (() => { try { return ports.observe(h.host); } catch { return null; } })();
        const table = t === null ? null : parseProcTable(t);
        rec({ ...base, kind: 'host-load-facts', line: why, facts: { sustainedSinceMin: Math.round(mins(st.overSince, nowMs)), top: table ? top(table.procs, policy.topProcs, nowMs) : null } });
        st = { ...st, factsAt: at };
      }
      next[h.host] = st;
      out.push({ host: h.host, status, ratio, drained, drainedNow, reaped, human, acted, why });
      continue;
    }
    // ── sustained over the act line: facts → ① drain → ② certain orphans → ③ card the rest ──
    const t = (() => { try { return ports.observe(h.host); } catch { return null; } })();
    const table = t === null ? null : parseProcTable(t);
    if (mins(st.factsAt, nowMs) >= policy.factsEveryMin) {
      rec({ ...base, kind: 'host-load-facts', line: `load/ncpu ${ratio} > ${policy.overLoadPerCpu} for ${Math.round(mins(st.overSince, nowMs))}m`,
        facts: { sustainedSinceMin: Math.round(mins(st.overSince, nowMs)), top: table ? top(table.procs, policy.topProcs, nowMs) : null } });
      st = { ...st, factsAt: at };
    }
    const lines: string[] = [];
    const untilMs = nowMs + policy.drainHoldMin * 60_000;
    const dr = (() => { try { return ports.drain(h.host, untilMs, `host-load-relief load/ncpu ${ratio} > ${policy.overLoadPerCpu} ${Math.round(mins(st.overSince, nowMs))}m`); } catch (e) { return { ok: false, line: `drain threw ${String(e).slice(0, 80)}` }; } })();
    if (!st.drained) {
      rec({ ...base, kind: 'host-load-act', action: 'drain', ok: dr.ok, before: load1, line: dr.line });
      if (dr.ok) { st = { ...st, drained: { at, load1, ratio }, pendingAfter: pending('drain') }; acted = true; drainedNow = true; }
    } else renewed(dr);
    drained = live();
    lines.push(dr.line);
    if (table === null) {
      // 읽기 실패 → 쓰기 0: no process table = no reap and no card; the reason is the row
      rec({ ...base, kind: 'host-load-act', action: 'observe-failed', ok: false, line: 'process table unreadable — no reap, no card this pulse' });
      lines.push('process table unreadable');
    } else {
      let reg: readonly Registration[] = [];
      let regOk = true;
      try { reg = ports.registry(h.host); } catch { regOk = false; }
      if (!regOk) {
        rec({ ...base, kind: 'host-load-act', action: 'observe-failed', ok: false, line: 'registry unreadable — live owners unknown · no reap this pulse' });
        lines.push('registry unreadable');
      }
      const j = judgeProcs({ host: h.host, table, registry: reg, nowMs, policy, treg: input.treg, tolerance: input.tolerance, self: input.self?.get(h.host) });
      if (regOk && j.reap.length) {
        const k = (() => { try { return ports.kill(h.host, j.reap); } catch (e) { return { killed: [] as number[], skipped: j.reap.map(c => c.pid), err: String(e).slice(0, 80) }; } })();
        reaped.push(...k.killed);
        rec({ ...base, kind: 'host-load-act', action: 'orphan-reap', ok: k.killed.length > 0, before: load1,
          line: `killed ${k.killed.length} · skipped ${k.skipped.length} of ${j.reap.length}`,
          facts: { killed: k.killed, skipped: k.skipped, plans: j.reap.map(c => ({ pid: c.pid, cpu: c.cpu, ageH: Math.round(c.ageMs / 3_600_000), why: c.why, cmd: c.command.slice(0, 160) })) } });
        if (k.killed.length) { st = { ...st, pendingAfter: pending('orphan-reap') }; acted = true; }
        lines.push(`reaped ${k.killed.length}/${j.reap.length}`);
      }
      // live owners unknown → the orphans it would have reaped are a person's call too (never dropped from the card)
      const byPid = new Map(table.procs.map(p => [p.pid, p] as const));
      const handOver = regOk ? j.human : [...j.reap.flatMap(c => { const p = byPid.get(c.pid); return p ? [p] : []; }), ...j.human];
      human = handOver.length;
      if (handOver.length && mins(st.cardAt, nowMs) >= policy.humanCardEveryMin) {
        const names = handOver.slice(0, 6).map(p => `pid ${p.pid} ${p.user} ${p.cpu}% ${Math.round(p.rssKb / 1024)}MB ${Math.round(p.ageMs / 3_600_000)}h ppid ${p.ppid} «${p.command.slice(0, 80)}»`);
        const body = `[수호자 · 부하 · 사람 판단] ${h.host} load ${load1}/${ncpu} (= ${ratio} > ${policy.overLoadPerCpu}) ${Math.round(mins(st.overSince, nowMs))}분째 · 수호자가 끄지 않는 뜨거운 프로세스 ${handOver.length}개(시스템 데몬·사용자 앱·els holder·TUI·주인 있는 일): ${names.join(' · ')} — 끌지 정하고 정확 PID 로(kill <pid>) · 수호자는 새 일 막음(${drained ? 'drain 중 · 한 호스트 레인은 단계 바닥까지만' : 'drain 실패'})·확실한 고아 ${reaped.length} 회수 · 원장 loop-agents/guardian/host-load-relief.jsonl`;
        const id = (() => { try { return ports.card(`host-load-human:${h.host}:${at.slice(0, 13)}`, body); } catch { return null; } })();
        rec({ ...base, kind: 'host-load-act', action: 'human-card', ok: id !== null, line: id !== null ? `card ${id}` : 'card not written', facts: { pids: handOver.map(p => p.pid), registryUnknown: !regOk } });
        if (id !== null) st = { ...st, cardAt: at };
        lines.push(`card ${id ?? 'failed'}`);
      }
    }
    why = lines.join(' · ');
    next[h.host] = st;
    out.push({ host: h.host, status: 'sustained', ratio, drained, drainedNow, reaped, human, acted, why });
  }
  // a host missing from this pulse's probe list was not observed either: its over streak restarts (a gap is not continuity)
  const seen = new Set(input.hosts.map(h => h.host));
  for (const [host, st] of Object.entries(next)) if (!seen.has(host) && st.overSince) next[host] = { ...st, overSince: null };
  return { at, hosts: out, state: { hosts: next }, enabled: policy.enabled, drainStages: policy.drainStages };
}
