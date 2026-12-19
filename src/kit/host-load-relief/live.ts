// kit/host-load-relief live adapters — GUARDIAN-LOAD-ACT-BODY. The pure ladder is ./index.ts; here are the doors it acts through,
// every one an existing door: the reaper's shell (kit/reap runShell · killExact · audit · lock · registry), the guardian host clamp
// (kit/res-organs writeHostClamp — the consumer read drops a clamped host from its lane) ⊕ the RES hold (no new lease there),
// the ops-value overlay (kit/ops-values withOpsValues) and the guardian's mail port (the pulse passes `post`).
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { withOpsValues } from '../ops-values/live.js';
import { loadKillerPolicy } from '../immune/t-killer.js';
import { auditReap, killExact, readLocalRegistry, remoteRegistry, runShell, withReapLock } from '../reap/index.js';
import { activeHolds, activeHostClamps, readClamps, readHostClamps, releaseHold, releaseHostClamps, releaseStageClamps, writeClamp, writeHold, writeHostClamp } from '../res-organs/index.js';
import { parseReliefPolicy, PROC_TABLE_CMD, runHostLoadRelief, type ReliefHostIn, type ReliefPolicy, type ReliefPorts, type ReliefResult, type ReliefRow, type ReliefState } from './index.js';

export const RELIEF_POLICY_FILE = 'host-load-relief.yaml';
export const reliefPolicyPath = (): string => resolve(import.meta.dir, '../../../graphs/policies', RELIEF_POLICY_FILE);
export const reliefHome = (stateRoot: string): string => join(stateRoot, 'loop-agents', 'guardian');
export const reliefStatePath = (stateRoot: string): string => join(reliefHome(stateRoot), 'host-load-relief.json');
export const reliefLedgerPath = (stateRoot: string): string => join(reliefHome(stateRoot), 'host-load-relief.jsonl');
/** The marker every drain this organ writes carries — release lifts only rows with it. */
export const RELIEF_MARK = 'host-load-relief';

/** The policy now: the YAML with the ledger overlay on top (ops-values.yaml registers the tunable keys). Throws when malformed. */
export function loadReliefPolicy(path = reliefPolicyPath()): ReliefPolicy {
  return parseReliefPolicy(withOpsValues(RELIEF_POLICY_FILE, parse(readFileSync(path, 'utf8'))));
}

export function readReliefState(stateRoot: string): ReliefState {
  try { const j = JSON.parse(readFileSync(reliefStatePath(stateRoot), 'utf8')) as ReliefState; return j && typeof j.hosts === 'object' ? j : { hosts: {} }; } catch { return { hosts: {} }; }
}
export function writeReliefState(stateRoot: string, st: ReliefState): void {
  const p = reliefStatePath(stateRoot); mkdirSync(dirname(p), { recursive: true });
  const t = `${p}.${process.pid}.tmp`; writeFileSync(t, JSON.stringify(st)); renameSync(t, p);
}
export function readReliefRows(stateRoot: string): ReliefRow[] {
  try { return readFileSync(reliefLedgerPath(stateRoot), 'utf8').split('\n').filter(Boolean).flatMap(l => { try { return [JSON.parse(l) as ReliefRow]; } catch { return []; } }); } catch { return []; }
}

/** The stage allocator's view the pulse already has (PulseDeps stageHosts · stageCap · stageFloor) — absent = host clamps only. */
export interface ReliefLanes {
  readonly hosts: (stage: string) => readonly string[] | null;
  readonly cap: (stage: string) => number | null;
  readonly floor: (stage: string) => number | null;
}

/** The live ports. `resRoot` null = no RES hold (the lane clamp alone drains) · `post` = the guardian's OP mail port. */
export function liveReliefPorts(opts: {
  readonly stateRoot: string; readonly resRoot: string | null; readonly stages: readonly string[]; readonly localHost: string; readonly nowMs: number;
  readonly post: (key: string, body: string) => number | string | null;
  readonly by?: string;
  readonly lanes?: ReliefLanes;
}): ReliefPorts {
  const by = opts.by ?? 'GUARDIAN';
  const at = new Date(opts.nowMs).toISOString();
  const owns = (why: string): boolean => why.startsWith(RELIEF_MARK);
  return {
    observe: (host) => { const r = runShell(host, PROC_TABLE_CMD); return r.ok ? r.out : null; },
    registry: (host) => (host === opts.localHost ? readLocalRegistry(opts.stateRoot) : remoteRegistry(host)),
    drain: (host, untilMs, why) => {
      // a live clamp another writer holds on the same stage·host stays theirs (writeHostClamp replaces by stage·host — never overwrite
      // it, or the release would lift their block too): that lane room is closed already
      const live = readHostClamps(opts.stateRoot).filter(c => c.host === host && Date.parse(c.until) > opts.nowMs);
      const theirs = new Set(live.filter(c => !owns(c.why)).map(c => c.stage));
      for (const stage of opts.stages) if (!theirs.has(stage)) writeHostClamp(opts.stateRoot, { stage, host, untilMs, why, at }, opts.nowMs);
      // a host clamp is dropped by the consumer read when EVERY lane host is clamped (applyHostClamps · a one-host lane): then the
      // stage itself is cut to its floor (the stage clamp · never below the stage floor ≥ 1 — the allocator's own invariant) ·
      // a live stage clamp another writer holds is left as it is · renewed every pulse while drained · released with the drain
      const cut: string[] = []; const unsure: string[] = [];
      for (const stage of opts.stages) {
        // no lane view wired, or one that cannot answer (null · throws), may hide a one-host lane where the host clamp is dropped by the
        // consumer read → not a drain (retried next pulse), never a silent success
        if (!opts.lanes) { unsure.push(`${stage}(레인 뷰 없음)`); continue; }
        let lane: readonly string[] | null = null; try { lane = opts.lanes.hosts(stage); } catch { lane = null; }
        if (lane === null) { unsure.push(`${stage}(레인 조회 실패)`); continue; }
        if (!lane.length || !lane.includes(host)) continue;
        const closed = activeHostClamps(opts.stateRoot, opts.nowMs)[stage] ?? [];
        if (!lane.every(h => closed.includes(h))) {
          // the lane grew an open host since this organ cut it → its own stage cut is lifted now (the host clamps stay)
          const lifted = releaseStageClamps(opts.stateRoot, c => c.stage === stage && owns(c.why));
          if (lifted.length) cut.push(`${stage} 단계 상한 해제(레인에 열린 호스트)`);
          continue;
        }
        const other = readClamps(opts.stateRoot).find(c => c.stage === stage && Date.parse(c.until) > opts.nowMs && !owns(c.why));
        if (other) { cut.push(`${stage} 단계 이미 ${other.cap}(다른 작성자)`); continue; }
        let cap: number | null = null; let floor: number | null = null;
        try { cap = opts.lanes?.cap(stage) ?? null; floor = opts.lanes?.floor(stage) ?? null; } catch { cap = null; }
        // the whole lane is closed but the stage cap is unknown: the host clamp alone is dropped by the read → not a drain (retried next pulse)
        if (cap === null) { unsure.push(stage); continue; }
        const c = writeClamp(opts.stateRoot, { stage, current: cap, step: cap, untilMs, why, at, floor: floor ?? 1 }, opts.nowMs);
        cut.push(`${stage} 단계 ${cap}→${c.cap}(레인 전부 닫힘)`);
      }
      if (opts.resRoot) {
        const held = activeHolds(opts.resRoot, opts.nowMs).get(host);
        // another writer's hold is left as it is (never overwritten by a load drain)
        if (!held || owns(held.why)) writeHold(opts.resRoot, { host, untilMs, why, by, at }, opts.nowMs);
      }
      if (unsure.length) return { ok: false, line: `drain ${host} 미완 — ${unsure.join('·')} 레인·단계 상한을 모름(단계 바닥 못 씀 · 호스트 clamp 만으로는 배정이 안 줄어듦) · 다음 맥박 재시도${cut.length ? ` · ${cut.join(' · ')}` : ''}` };
      return { ok: true, line: `drain ${host} — 레인 ${opts.stages.filter(s => !theirs.has(s)).join('·') || '-'} 호스트 닫음${theirs.size ? ` (${[...theirs].join('·')} 은 다른 작성자가 이미 닫음)` : ''}${cut.length ? ` · ${cut.join(' · ')}` : ''}${opts.resRoot ? ' ⊕ 임대 보류' : ''} ~${new Date(untilMs).toISOString().slice(11, 16)}Z` };
    },
    release: (host) => {
      const stages = releaseHostClamps(opts.stateRoot, host, c => owns(c.why));
      // the stage cut this organ made for a closed lane is lifted as soon as that lane is no longer wholly closed (another drained
      // host on a lane with an open host does not keep the stage at its floor) or no other host it drains is left on it
      const closedNow = activeHostClamps(opts.stateRoot, opts.nowMs);
      const stillMine = new Set(readHostClamps(opts.stateRoot).filter(c => c.host !== host && owns(c.why) && Date.parse(c.until) > opts.nowMs).map(c => c.stage));
      const laneOf = (stage: string): readonly string[] | null => { try { return opts.lanes?.hosts(stage) ?? null; } catch { return null; } };
      // kept only while the lane is still wholly closed AND another host this organ drains still closes it · a lane that cannot be read
      // now (null · throws) leaves that stage cut in place and the release is NOT a success (the next pulse retries — never «recovered»
      // with a stage possibly still at its floor for an open lane)
      const unread = new Set<string>();
      const lifted = releaseStageClamps(opts.stateRoot, c => {
        if (!owns(c.why)) return false;
        const lane = laneOf(c.stage);
        if (lane === null || !lane.length) { if (Date.parse(c.until) > opts.nowMs) unread.add(c.stage); return false; }
        // a lane no longer wholly closed never keeps a floor (whoever closed it · the lane may have changed since the cut)
        if (!lane.every(h => (closedNow[c.stage] ?? []).includes(h))) return true;
        // still wholly closed: another lane's cut is not this host's to lift (closed by another writer's host clamp keeps its floor) ·
        // this host's lane keeps it only while another host this organ drains still closes it
        if (!lane.includes(host)) return false;
        return !stillMine.has(c.stage);
      });
      let hold = false;
      if (opts.resRoot) { const h = activeHolds(opts.resRoot, opts.nowMs).get(host); if (h && owns(h.why)) hold = releaseHold(opts.resRoot, host); }
      const left = readHostClamps(opts.stateRoot).filter(c => c.host === host && owns(c.why)).length;
      if (unread.size) return { ok: false, line: `release ${host} 미완 — ${[...unread].join('·')} 레인을 못 읽어 단계 상한 해제 판단 불가(유지) · 다음 맥박 재시도 · 호스트 clamp ${stages.join('·') || '(이미 풀림)'} 해제${hold ? ' ⊕ 임대 보류 해제' : ''}` };
      return { ok: left === 0, line: `release ${host} — 레인 ${stages.join('·') || '(이미 풀림)'}${lifted.length ? ` · 단계 상한 ${lifted.join('·')} 원래대로` : ''}${hold ? ' ⊕ 임대 보류 해제' : ''}` };
    },
    kill: (host, cands) => withReapLock(opts.stateRoot, () => {
      const r = killExact(host, cands);
      for (const c of cands) if (r.killed.includes(c.pid)) auditReap(opts.stateRoot, { at, host, pid: c.pid, pgid: c.pgid, ageH: Math.round(c.ageMs / 3_600_000), cpu: c.cpu, why: c.why, command: c.command.slice(0, 120), by });
      return r;
    }),
    card: (key, body) => opts.post(key, body),
    record: (row) => { const p = reliefLedgerPath(opts.stateRoot); mkdirSync(dirname(p), { recursive: true }); appendFileSync(p, `${JSON.stringify(row)}\n`); },
  };
}

/** One live pass (the guardian pulse's `host-load-relief` run port): policy ⊕ state ⊕ Treg ⊕ tolerance → the ladder → state. */
export function runHostLoadReliefLive(opts: {
  readonly stateRoot: string; readonly resRoot: string | null; readonly hosts: readonly ReliefHostIn[]; readonly nowMs: number; readonly localHost: string;
  readonly self?: ReadonlyMap<string, ReadonlySet<number>>;
  readonly post: (key: string, body: string) => number | string | null;
  /** scenes / tests: replace a door (the boundary only — the ladder stays the product's) */
  readonly ports?: Partial<ReliefPorts>;
  readonly policy?: ReliefPolicy;
  readonly lanes?: ReliefLanes;
}): ReliefResult {
  const policy = opts.policy ?? loadReliefPolicy();
  const { killer, treg } = loadKillerPolicy();
  const tolerance = [...killer.killer.tolerance_classes, ...policy.neverReap];
  const live = liveReliefPorts({ stateRoot: opts.stateRoot, resRoot: opts.resRoot, stages: policy.drainStages, localHost: opts.localHost, nowMs: opts.nowMs, post: opts.post, ...(opts.lanes ? { lanes: opts.lanes } : {}) });
  const res = runHostLoadRelief({ hosts: opts.hosts, state: readReliefState(opts.stateRoot), policy, nowMs: opts.nowMs, treg, tolerance, self: opts.self }, { ...live, ...opts.ports });
  writeReliefState(opts.stateRoot, res.state);
  return res;
}
