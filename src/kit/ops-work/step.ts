// KIT ops-work · step — the ONE generic node of every ops graph (recipe `cmd:ops-step` · graphs/ops/recipes.yaml).
//
// S: codex-mirror-loop.sh 의 로그는 1바이트(마지막 줄만)였고, 레일·직권 착지는 셸 rc 하나만 남겼다 — 어느 단계에서 왜 멈췄는지 원장에 없었다.
// C: 단계마다 TS 를 새로 쓰면 «스크립트 스캐터» 가 TS 스캐터로 바뀔 뿐이다(대표 «새 TS 에이전트 0»).
// Q: 단계 정의는 YAML(노드 input) 에 두고, 실행·전문 기록·행동권·잠금·사건만 한 곳이 하려면?
// A: 이 노드 하나 — 노드 input 이 단계다:
//      run: <셸 한 줄>          · timeout_ms · cwd · ok_rc(기본 [0]) · partial_rc(→ outcome partial)
//                               · lock: <name>(이 노드의 run 만 잠금 안 · 바쁘면 정책 lock_wait_ms 대기 → rc 75 HOLD)
//      env: OPS_RUN_DIR(이 런의 노드 사이 값 전달 폴더) · OPS_VISIT(이 노드의 이 런 안 몇 번째 실행인지 · 1부터)
//      builtin: lock-acquire | lock-release | incident | done | checked | rail-park   (name · key · owner · severity · detail · policy)
//    그래프 input 값은 셸 문자열에 넣지 않는다 — 머리 ops.inputs 의 꼴(ops-work.yaml step.input_patterns)로 검사한 뒤 OPS_IN_<KEY> 환경 변수로만.
//    머리 ops.rights.nodes[<node>] 가 있으면 행위자(ELANOUS_ACTOR → ELANOUS_TRACK)가 그 목록에 없을 때 실행하지 않는다(outcome denied).
//    결과 = 마지막 줄 {"outcome": ok|fail|partial|up-to-date|resume|denied, rc, …} · 원장 = {stateRoot}/ops-graphs/<graph>.jsonl 한 행(stdout/stderr 꼬리 · rc · 시간).
//
// 세 얼굴: 관측 = 원장 행 ⊕ 그래프 런 상태(러너가 전문 보관) / 판단 근거 = 노드 input ⊕ 머리 ops ⊕ ops-work.yaml /
//   수복과 인계 = 실패 outcome → 그래프 간선(사건 노드 → 감독자 ARG 또는 주인 카드) · 잠금은 pid 가 죽었거나 오래되면 넘겨받는다.
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { readGraphFile } from '../../graph-v2/graph-document.js';
import { childFailureLine, childFailureWhy } from '../../graph-runner/failure-reason.js';
import { loadOpsWorkPolicy, readOpsHeader, type OpsHeader, type OpsWorkPolicy } from './index.js';

export type StepOutcome = 'ok' | 'fail' | 'partial' | 'denied' | 'up-to-date' | 'resume';
export interface StepResult { readonly outcome: StepOutcome; readonly rc: number | null; readonly [k: string]: unknown }

/** What one shell run returned — the port the tests replace (fake world) and live spawns. */
export interface ShellResult { readonly rc: number | null; readonly stdout: string; readonly stderr: string; readonly timedOut: boolean; readonly signal?: string | null }
export type ShellPort = (body: string, o: { cwd?: string; env: NodeJS.ProcessEnv; timeoutMs: number }) => Promise<ShellResult>;

export interface StepContext {
  readonly graphId: string; readonly runId: string; readonly nodeId: string;
  readonly input: Record<string, unknown>; readonly nodeInput: Record<string, unknown>;
  /** Earlier node outputs of this run (the runner's context `outputs`) — the incident node names the failed one. */
  readonly outputs?: Record<string, unknown>;
  /** The run's state file (the runner writes `<statePath>.contexts/<n>.json` for each cmd node) — the lock holder's identity. */
  readonly statePath?: string;
}
export interface StepDeps {
  readonly shell: ShellPort;
  readonly policy: OpsWorkPolicy;
  readonly header: OpsHeader | null;
  readonly vars: { readonly stateRoot: string; readonly seatState: string; readonly runtime: string };
  readonly env: NodeJS.ProcessEnv;
  readonly now: () => Date;
  /** Incident raise port (live = kit/incident) — returns the outcome word. */
  readonly raise?: (i: { key: string; owner: string; severity: string; detail: string; by: string }) => string;
  readonly pidAlive?: (pid: number) => boolean;
  /** Wait port for a busy node lock (tests: a fake clock) — default setTimeout. */
  readonly sleep?: (ms: number) => Promise<void>;
}

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
export const expandVars = (text: string, v: StepDeps['vars']): string =>
  text.replaceAll('{stateRoot}', v.stateRoot).replaceAll('{seatState}', v.seatState).replaceAll('{runtime}', v.runtime);
const tail = (s: string, n: number): string => (Buffer.byteLength(s) <= n ? s : Buffer.from(s).subarray(-n).toString('utf8'));
// GRAPH-LAUNCHER-ACTOR: inside a graph run ELANOUS_ACTOR is the run's gh actor (graph:<id>/<run>) — rights belong to whoever launched
// the run (ELANOUS_GRAPH_LAUNCHER, set by the runner) · else the seat track. Without this every rights-gated graph run was denied.
const actorOf = (env: NodeJS.ProcessEnv): string => {
  const actor = (env.ELANOUS_ACTOR ?? '').trim();
  const raw = actor.toLowerCase().startsWith('graph:') ? (env.ELANOUS_GRAPH_LAUNCHER?.trim() || env.ELANOUS_TRACK || '') : (actor || env.ELANOUS_TRACK || '');
  return raw.trim().toUpperCase();
};
/** The liaison actor a process lane name stands for (policy step.actor_aliases · land-train → TRAIN-MANAGER) — else itself. */
const rightsActor = (raw: string, policy: OpsWorkPolicy): string => policy.step.actorAliases?.[raw] ?? raw;
/** LOCK_BUSY_RC: a node lock still busy after lock_wait_ms — HOLD (requeue), never a refusal (same code as the gh governor hold). */
export const LOCK_BUSY_RC = 75;
const SAFE_ID_RE = /^[a-z][a-z0-9-]{0,63}$/u;
const SAFE_HOST_RE = /^[A-Za-z0-9._-]+$/u;
const SHA40_WORD_RE = /\b([0-9a-f]{40})\b/u;
const SHA40_LINE_RE = /^([0-9a-f]{40})$/u;
const HOST_LINE_RE = /^([A-Za-z0-9._-]+):\s+(.+)$/u;
const INSTALLED_TOKEN_RE = /\binstalled=([A-Za-z0-9._+-]+)\b/u;
const REFRESH_SUMMARY_RE = /\brestarted=(\d+)\s+skipped=(\d+)\b/u;

interface ChangeGuardConfig {
  readonly statePrefix: string;
  readonly sourceNodes: readonly string[];
  readonly hostsEnv: string;
  readonly forceEnv?: string;
}

function parseChangeGuard(nodeInput: Record<string, unknown>): ChangeGuardConfig | null {
  const cg = rec(nodeInput.change_guard);
  const statePrefix = typeof cg.state_prefix === 'string' ? cg.state_prefix.trim() : '';
  if (!statePrefix || !SAFE_ID_RE.test(statePrefix)) return null;
  const sourceNodes = Array.isArray(cg.source_nodes)
    ? cg.source_nodes.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map(x => x.trim())
    : [];
  const hostsEnv = typeof cg.hosts_env === 'string' && cg.hosts_env.trim() ? cg.hosts_env.trim() : 'RAIL_HOSTS';
  const forceEnv = typeof cg.force_env === 'string' && cg.force_env.trim() ? cg.force_env.trim() : undefined;
  return { statePrefix, sourceNodes, hostsEnv, ...(forceEnv ? { forceEnv } : {}) };
}

function nodeOutputText(raw: unknown): string {
  let o = rec(raw);
  if (typeof raw === 'string') {
    const line = raw.trim().split('\n').at(-1) ?? '';
    try { o = rec(JSON.parse(line)); } catch { return raw; }
  }
  if (typeof o.stdoutTail === 'string') return o.stdoutTail;
  if (typeof o.stdout === 'string') return o.stdout;
  return '';
}

function extractObservedHostShas(
  outputs: Record<string, unknown>,
  sourceNodes: readonly string[],
  hosts: readonly string[],
): Record<string, string> {
  const observed: Record<string, string> = {};
  let fallbackSha = '';
  for (const nodeId of sourceNodes) {
    const text = nodeOutputText(outputs[nodeId]);
    if (!text) continue;
    for (const rawLine of text.split('\n')) {
      const line = rawLine.trim();
      if (!line) continue;
      const hostMatch = HOST_LINE_RE.exec(line);
      if (hostMatch) {
        const host = hostMatch[1]!;
        const rest = hostMatch[2]!;
        if (!observed[host]) {
          const shaMatch = SHA40_WORD_RE.exec(rest);
          if (shaMatch) observed[host] = shaMatch[1]!;
          else {
            const instMatch = INSTALLED_TOKEN_RE.exec(rest);
            if (instMatch) observed[host] = instMatch[1]!;
          }
        }
        continue;
      }
      if (!fallbackSha) {
        const bare = SHA40_LINE_RE.exec(line);
        if (bare) fallbackSha = bare[1]!;
      }
    }
  }
  if (fallbackSha) {
    for (const h of hosts) {
      if (!observed[h]) observed[h] = fallbackSha;
    }
  }
  return observed;
}

function readShaFile(path: string): string {
  try { return readFileSync(path, 'utf8').trim(); } catch { return ''; }
}

/** Graph input → OPS_IN_<KEY> env, each value checked against the header's declared pattern (ops.inputs: { key: pattern-name }).
 *  An undeclared key is not passed · a value that does not match refuses the step before anything runs. */
export function inputEnv(header: OpsHeader | null, doc: Record<string, unknown>, input: Record<string, unknown>, policy: OpsWorkPolicy): { env: Record<string, string>; error?: string } {
  const declared = rec(rec(doc.ops).inputs);
  const env: Record<string, string> = {};
  for (const [key, patternName] of Object.entries(declared)) {
    const value = input[key];
    if (value === undefined || value === null) continue;
    const pattern = policy.step.inputPatterns[String(patternName)];
    if (!pattern) return { env, error: `input ${key}: unknown pattern ${String(patternName)}` };
    const text = String(value);
    if (!pattern.test(text)) return { env, error: `input ${key} does not match ${String(patternName)}` };
    env[`OPS_IN_${key.toUpperCase().replace(/[^A-Z0-9]/gu, '_')}`] = text;
  }
  void header;
  return { env };
}

function ledgerRow(deps: StepDeps, ctx: StepContext, row: Record<string, unknown>): void {
  try {
    const dir = expandVars(deps.policy.step.ledgerDir, deps.vars);
    mkdirSync(dir, { recursive: true });
    if (ctx.input.recovery_key) {
      row = { ...row, recoveryKey: ctx.input.recovery_key };
      if (row.event === 'incident') row.blocker = failedNodes(ctx.outputs ?? {}).at(-1)?.split('(')[0];
    }
    appendFileSync(join(dir, `${ctx.graphId}.jsonl`), `${JSON.stringify({ at: deps.now().toISOString(), graphId: ctx.graphId, runId: ctx.runId, nodeId: ctx.nodeId, ...row })}\n`);
  } catch { /* the graph run state still holds the node output — the ledger row is the summary */ }
}

function lockPath(deps: StepDeps, name: string): string {
  if (!/^[a-z][a-z0-9-]{0,63}$/u.test(name)) throw new Error(`lock name ${name} is not a safe id`);
  return join(expandVars(deps.policy.step.lockDir, deps.vars), name);
}

/** One lock per name across graph runs (and the old shell during cutover: the rail lock is the same directory idea).
 *  The holder is the GRAPH RUN (run id ⊕ its run state file ⊕ the runner's pid and start time), never this node's own process —
 *  every node is a fresh short-lived child, so a node pid was dead the moment the lock node ended and a second rail could take
 *  the lock in the middle of a 30-minute install (review #41316 MF3). Busy while the holder run's state says running and its
 *  runner is alive; taken over when that run ended (done · failed · cancelled), its runner is gone, or — when the state cannot be
 *  read — the lock is older than lock_stale_min. Released only by the holder run's own release node (done and failure paths). */
function lockAcquire(deps: StepDeps, ctx: StepContext, name: string): StepResult {
  const path = lockPath(deps, name);
  mkdirSync(dirname(path), { recursive: true });
  const run = ctx.statePath ? readRunOwner(ctx.statePath) : null;
  const holder = { runId: ctx.runId, graphId: ctx.graphId, statePath: ctx.statePath ?? null,
    runnerPid: run?.pid ?? null, runnerStartedAt: run?.pidStartedAt ?? null, at: deps.now().toISOString() };
  if (existsSync(path)) {
    let prev: Record<string, unknown> = {};
    try { prev = rec(JSON.parse(readFileSync(path, 'utf8'))); } catch { /* unreadable = stale */ }
    if (prev.runId === ctx.runId) return { outcome: 'ok', rc: 0, lock: name, held: 'already' };
    const alive = deps.pidAlive ?? defaultPidAlive;
    const age = deps.now().getTime() - Date.parse(String(prev.at ?? ''));
    const fresh = Number.isFinite(age) && age < deps.policy.step.lockStaleMin * 60_000;
    const owner = typeof prev.statePath === 'string' ? readRunOwner(prev.statePath) : null;
    const busy = owner
      ? owner.status === 'running' && (typeof owner.pid === 'number' ? alive(owner.pid) : fresh)
      : fresh && (typeof prev.runnerPid === 'number' ? alive(prev.runnerPid) : typeof prev.pid === 'number' ? alive(prev.pid) : true);
    if (busy) return { outcome: 'fail', rc: null, lock: name, busy: prev.runId ?? null, why: `lock ${name} held by run ${String(prev.runId)}` };
  }
  writeFileSync(path, JSON.stringify(holder));
  return { outcome: 'ok', rc: 0, lock: name };
}
/** The run state the runner keeps for a run (status ⊕ its own pid) — null when unreadable. */
function readRunOwner(statePath: string): { status: string; pid?: number; pidStartedAt?: string } | null {
  try {
    const st = rec(JSON.parse(readFileSync(statePath, 'utf8')));
    if (typeof st.status !== 'string') return null;
    return { status: st.status, ...(typeof st.pid === 'number' ? { pid: st.pid } : {}), ...(typeof st.pidStartedAt === 'string' ? { pidStartedAt: st.pidStartedAt } : {}) };
  } catch { return null; }
}
function lockRelease(deps: StepDeps, ctx: StepContext, name: string): StepResult {
  const path = lockPath(deps, name);
  try {
    const prev = rec(JSON.parse(readFileSync(path, 'utf8')));
    if (prev.runId === ctx.runId) rmSync(path, { force: true });
  } catch { /* absent = released */ }
  return { outcome: 'ok', rc: 0, lock: name };
}
/** Acquire `name` for this run, polling a busy lock every lockPollMs up to lockWaitMs (policy) — the last answer ⊕ the time waited. */
async function waitLock(deps: StepDeps, ctx: StepContext, name: string): Promise<{ r: StepResult; waitedMs: number }> {
  const t0 = deps.now().getTime();
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>(res => setTimeout(res, ms)));
  for (;;) {
    const r = lockAcquire(deps, ctx, name);
    const waitedMs = deps.now().getTime() - t0;
    if (r.outcome === 'ok' || waitedMs >= deps.policy.step.lockWaitMs) return { r, waitedMs };
    await sleep(Math.max(1, deps.policy.step.lockPollMs));
  }
}
/** The run's scratch dir (policy step.run_dir/<runId>) ⊕ this node's visit number in the run (counted in <dir>/.visits/<node>). */
function runScratch(deps: StepDeps, ctx: StepContext): { dir: string; visit: number } | null {
  if (!deps.policy.step.runDir || !/^[A-Za-z0-9._:-]{1,128}$/u.test(ctx.runId) || !/^[A-Za-z0-9._-]{1,64}$/u.test(ctx.nodeId)) return null;
  try {
    const dir = join(expandVars(deps.policy.step.runDir, deps.vars), ctx.runId.replaceAll(':', '_'));
    mkdirSync(join(dir, '.visits'), { recursive: true });
    const f = join(dir, '.visits', ctx.nodeId);
    const visit = (Number.parseInt(existsSync(f) ? readFileSync(f, 'utf8') : '0', 10) || 0) + 1;
    writeFileSync(f, String(visit));
    return { dir, visit };
  } catch { return null; }
}
const defaultPidAlive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };

/** Ops steps carry rc. Named decision choices and unit exits are routing data, not failed commands. */
export function failedNodes(outputs: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const [id, raw] of Object.entries(outputs)) {
    let o: Record<string, unknown> = rec(raw);
    if (typeof raw === 'string') { const line = raw.trim().split('\n').at(-1) ?? ''; try { o = rec(JSON.parse(line)); } catch { o = {}; } }
    const routed = o.choice === o.outcome || ('result' in o && 'evidence' in o);
    if (routed && !['fail', 'failed', 'error', 'denied', 'partial'].includes(String(o.outcome))) continue;
    if (typeof o.outcome === 'string' && o.outcome !== 'ok') out.push(`${id}(${o.outcome}${o.rc !== undefined ? ` rc=${String(o.rc)}` : ''})${typeof o.why === 'string' && o.why ? `: ${o.why}` : ''}`);
  }
  return out;
}

/** RAIL-PARK-LEDGER-ADDITIVE — rail-park@1 only where an adapter is declared (node input `policy` = graphs/policies/rail-park.yaml
 *  `adapters: { <host>: [service…] }`). Every rail host (policy hosts_env, else default_host) × every policy service gets one ledger
 *  row: declared = park=enabled · undeclared = park=unsupported (legacy fallback). Never fails the rail — rc 0 always (#44109 hold). */
function railPark(deps: StepDeps, ctx: StepContext, n: Record<string, unknown>): StepResult {
  const path = typeof n.policy === 'string' ? expandVars(n.policy, deps.vars) : '';
  let p: Record<string, unknown>;
  try { p = rec(parse(readFileSync(path, 'utf8'))); } catch { return { outcome: 'ok', rc: 0, park: 'unsupported', why: `rail-park policy unreadable: ${path || '(none)'}` }; }
  const contract = typeof p.contract === 'string' ? p.contract : '';
  const services = Array.isArray(p.services) ? p.services.map(String) : [];
  const adapters = rec(p.adapters);
  const hostsEnv = typeof p.hosts_env === 'string' && p.hosts_env.trim() ? p.hosts_env.trim() : '';
  const raw = hostsEnv ? (deps.env[hostsEnv] ?? '').trim() : '';
  const hosts = (raw ? raw.split(/\s+/u) : typeof p.default_host === 'string' ? [p.default_host] : []).filter(h => SAFE_HOST_RE.test(h));
  const enabled: string[] = []; const unsupported: string[] = [];
  for (const host of hosts) {
    const declared = Array.isArray(adapters[host]) ? (adapters[host] as unknown[]).map(String) : [];
    for (const service of services) {
      const park = declared.includes(service) ? 'enabled' : 'unsupported';
      (park === 'enabled' ? enabled : unsupported).push(`${host}/${service}`);
      ledgerRow(deps, ctx, { builtin: 'rail-park', contract, railId: ctx.runId, host, service, park });
    }
  }
  return { outcome: 'ok', rc: 0, parkContract: contract, enabled, unsupported };
}

/** Run one node. Never throws for a step failure — the outcome word drives the graph edge. */
export async function runOpsStep(ctx: StepContext, doc: Record<string, unknown>, deps: StepDeps): Promise<StepResult> {
  const n = ctx.nodeInput;
  const lane = actorOf(deps.env);
  const actor = rightsActor(lane, deps.policy);
  // Run rights (who may launch the graph at all) then node rights (irreversible nodes narrower) — checked on every node, so a
  // resumed run by another actor is held to the same list.
  const runList = deps.header?.rights?.run ?? [];
  const nodeList = deps.header?.rights?.nodes[ctx.nodeId];
  // Bookkeeping builtins (incident · lock · done) are exempt from the run list: a refused actor's STOP must still be reported
  // and its lock released (sim OPS-GRAPH-LAND-RIGHTS: an out-of-list actor raised no incident before this).
  const isBuiltin = typeof n.builtin === 'string';
  const allowed = nodeList ?? (runList.length && !isBuiltin ? runList : undefined);
  if (allowed && !allowed.includes(actor)) {
    const r: StepResult = { outcome: 'denied', rc: null, actor: actor || null, ...(lane !== actor ? { lane } : {}), allowed, why: `${nodeList ? `node ${ctx.nodeId}` : `graph ${ctx.graphId}`} runs only for ${allowed.join('·')}` };
    ledgerRow(deps, ctx, r);
    return r;
  }
  const builtin = typeof n.builtin === 'string' ? n.builtin : undefined;
  if (builtin) {
    let r: StepResult;
    if (builtin === 'lock-acquire') r = lockAcquire(deps, ctx, String(n.name));
    else if (builtin === 'lock-release') r = lockRelease(deps, ctx, String(n.name));
    else if (builtin === 'done' || builtin === 'checked') {
      const dir = expandVars(deps.policy.step.ledgerDir, deps.vars);
      mkdirSync(dir, { recursive: true });
      // RAIL-TRIGGER-REGISTER-AUTOPSY-SUB ③: `attach: { name: <json file> | { path, run_scoped: true } }` copies each readable JSON value
      // into the done row as-is (arrays · strings · numbers too). A run-scoped object is THIS run's only: no/other `runId` → stale ·
      // this run but `state: running` → incomplete (the producer died mid-way). A missing or unreadable file is named, never fatal.
      const attached: Record<string, unknown> = {};
      for (const [name, raw] of Object.entries(rec(n.attach))) {
        const spec = rec(raw);
        const path = expandVars(String(typeof raw === 'string' ? raw : spec.path ?? ''), deps.vars);
        const runScoped = typeof raw !== 'string' && spec.run_scoped === true;
        let value: unknown;
        try { value = JSON.parse(readFileSync(path, 'utf8')); } catch { attached[name] = { unreadable: path }; continue; }
        const obj = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
        if (runScoped && (!obj || obj.runId !== ctx.runId)) attached[name] = { stale: true, runId: obj?.runId ?? null, path };
        else if (runScoped && obj?.state === 'running') attached[name] = { incomplete: true, runId: obj.runId, rejectedSince: obj.rejectedSince ?? null, path };
        else attached[name] = value;
      }
      const row = { runId: ctx.runId, at: deps.now().toISOString(), ...(Object.keys(attached).length ? { attached } : {}) };
      writeFileSync(join(dir, `${ctx.graphId}.${builtin}`), `${JSON.stringify(row)}\n`);
      r = { outcome: 'ok', rc: 0, event: builtin, ...(Object.keys(attached).length ? { attached } : {}) };
    } else if (builtin === 'incident') {
      const hold = typeof n.shared_hold === 'string' ? n.shared_hold : '';
      const shared = hold && nodeOutputText(ctx.outputs?.[hold]).split('\n').some(l => l.startsWith(`HOLD ${hold} infra `));
      const key = `${String(n.key ?? `${ctx.graphId}-failed`)}:${shared ? hold : ctx.runId}`;
      const owner = String(n.owner ?? deps.header?.owner ?? 'OP').toUpperCase();
      const failed = failedNodes(ctx.outputs ?? {}).join(' ');
      const detail = `${String(n.detail ?? `${ctx.graphId} failed`)} · run ${ctx.runId}${failed ? ` · ${failed}` : ''}`;
      const outcome = deps.raise ? deps.raise({ key, owner, severity: String(n.severity ?? 'P1'), detail, by: `graph:${ctx.graphId}` }) : 'unsent';
      r = { outcome: 'ok', rc: 0, event: 'incident', key, owner, raised: outcome };
    } else if (builtin === 'rail-park') r = railPark(deps, ctx, n);
    else r = { outcome: 'fail', rc: null, why: `unknown builtin ${builtin}` };
    ledgerRow(deps, ctx, { builtin, ...r });
    return r;
  }
  if (typeof n.run !== 'string' || !n.run.trim()) {
    const r: StepResult = { outcome: 'fail', rc: null, why: 'node input has neither run nor builtin' };
    ledgerRow(deps, ctx, r);
    return r;
  }
  const inputs = inputEnv(deps.header, doc, ctx.input, deps.policy);
  if (inputs.error) { const r: StepResult = { outcome: 'fail', rc: null, why: inputs.error }; ledgerRow(deps, ctx, r); return r; }
  // ARG `param` change (kit/ops-work/supervise): the supervisor's run-local override of an allowed key (ops-work.yaml arg.param_keys).
  const override = rec(rec(ctx.input.__ops_params)[ctx.nodeId]);
  const timeoutRaw = deps.policy.arg.paramKeys.includes('timeout_ms') && typeof override.timeout_ms === 'number' ? override.timeout_ms : n.timeout_ms;
  const timeoutMs = typeof timeoutRaw === 'number' && timeoutRaw > 0 ? timeoutRaw : deps.policy.step.defaultTimeoutMs;
  const runDir = runScratch(deps, ctx);
  const env: NodeJS.ProcessEnv = { ...deps.env, ...inputs.env, OPS_GRAPH: ctx.graphId, OPS_RUN: ctx.runId, OPS_NODE: ctx.nodeId,
    OPS_ACTOR: actor, OPS_STATE_ROOT: deps.vars.stateRoot, OPS_SEAT_STATE: deps.vars.seatState, OPS_RUNTIME: deps.vars.runtime,
    ...(runDir ? { OPS_RUN_DIR: runDir.dir, OPS_VISIT: String(runDir.visit) } : {}) };
  const guard = parseChangeGuard(n);
  const ledgerDir = expandVars(deps.policy.step.ledgerDir, deps.vars);
  let guardHosts: string[] = [];
  let prevByHost: Record<string, string> = {};
  let observedByHost: Record<string, string> = {};
  if (guard) {
    const rawHosts = (env[guard.hostsEnv] ?? '').trim();
    guardHosts = rawHosts ? rawHosts.split(/\s+/u).filter(Boolean) : ['local'];
    const badHost = guardHosts.find(h => !SAFE_HOST_RE.test(h));
    if (badHost) {
      const r: StepResult = { outcome: 'fail', rc: 1, why: `invalid host ${badHost} in ${guard.hostsEnv}` };
      ledgerRow(deps, ctx, r);
      return r;
    }
    for (const h of guardHosts) prevByHost[h] = readShaFile(join(ledgerDir, `${guard.statePrefix}-${h}.sha`));
    observedByHost = extractObservedHostShas(ctx.outputs ?? {}, guard.sourceNodes, guardHosts);
    const forced = Boolean(guard.forceEnv && (env[guard.forceEnv] ?? '').trim());
    const allUnchanged = !forced && guardHosts.length > 0 && guardHosts.every(h => Boolean(observedByHost[h]) && prevByHost[h] === observedByHost[h]);
    if (allUnchanged) {
      const shaSummary = guardHosts.length === 1 ? observedByHost[guardHosts[0]!] : observedByHost;
      const lines = guardHosts.map(h => `els-refresh ${h} · skipped (same install ${observedByHost[h]!}) restarted=0`).join('\n');
      const stdout = `${lines}\nels-refresh summary · restarted=0 skipped=${guardHosts.length} failed=0\n`;
      const r: StepResult = { outcome: 'ok', rc: 0, skipped: true, restarted: 0, skippedCount: guardHosts.length, hosts: guardHosts, sha: shaSummary, ms: 0 };
      ledgerRow(deps, ctx, { ...r, stdout, stderr: '' });
      return { ...r, stdoutTail: stdout };
    }
  }
  const started = deps.now().getTime();
  // DIRECT-LAND-GRAPH-UNIFY: `lock: <name>` = only this node's run holds the lock (direct land: the merge node — guards stay parallel).
  const lockName = typeof n.lock === 'string' && n.lock.trim() ? n.lock.trim() : undefined;
  let lockWaitMs = 0;
  if (lockName) {
    const got = await waitLock(deps, ctx, lockName);
    lockWaitMs = got.waitedMs;
    if (got.r.outcome !== 'ok') {
      const r: StepResult = { outcome: 'fail', rc: LOCK_BUSY_RC, lock: lockName, lockBusy: got.r.busy ?? true, lockWaitMs, why: `HOLD ${String(got.r.why)} after ${lockWaitMs} ms — requeue` };
      ledgerRow(deps, ctx, r);
      return { ...r, stdoutTail: `${String(r.why)}\n` };
    }
  }
  let res: ShellResult;
  try {
    if (ctx.input.recovery_key) ledgerRow(deps, ctx, { outcome: 'running' });
    res = await deps.shell(expandVars(n.run, deps.vars), { ...(typeof n.cwd === 'string' ? { cwd: expandVars(n.cwd, deps.vars) } : {}), env, timeoutMs });
  } finally {
    if (lockName) lockRelease(deps, ctx, lockName);
  }
  // A killed shell or a failed prerequisite can exit before the guard wrapper prints its marker.
  if (typeof n.infra_hold === 'string' && (res.rc !== 0 || res.timedOut)) {
    const id = n.infra_hold;
    const lines = res.stdout.split('\n');
    if (!lines.some(l => l.startsWith(`REFUSE ${id}:`) || l.startsWith(`HOLD ${id} infra `))) {
      res = { ...res, stdout: `${res.stdout}\nHOLD ${id} infra rc=${res.rc ?? res.signal ?? 'unknown'}\n` };
    }
  }
  const okRc = Array.isArray(n.ok_rc) ? n.ok_rc as number[] : [0];
  const partialRc = Array.isArray(n.partial_rc) ? n.partial_rc as number[] : [];
  const outcome: StepOutcome = res.timedOut ? 'fail'
    : typeof n.up_to_date_rc === 'number' && res.rc === n.up_to_date_rc
      ? n.resume_on_receipt === true && /(?:^|\n)rail-request=rail-[a-z0-9-]+\s*$/.test(res.stdout) ? 'resume' : 'up-to-date'
    : res.rc !== null && okRc.includes(res.rc) ? 'ok' : res.rc !== null && partialRc.includes(res.rc) ? 'partial' : 'fail';
  const max = deps.policy.step.outputTailBytes;
  let guardMeta: Record<string, unknown> = {};
  if (guard) {
    const summaryMatch = REFRESH_SUMMARY_RE.exec(res.stdout);
    const restarted = summaryMatch ? Number(summaryMatch[1]) : (outcome === 'ok' ? guardHosts.length : 0);
    const skippedCount = summaryMatch ? Number(summaryMatch[2]) : 0;
    if (outcome === 'ok') {
      mkdirSync(ledgerDir, { recursive: true });
      for (const h of guardHosts) {
        const shaPath = join(ledgerDir, `${guard.statePrefix}-${h}.sha`);
        const obs = observedByHost[h];
        if (obs && readShaFile(shaPath) === prevByHost[h]) writeFileSync(shaPath, `${obs}\n`);
      }
    }
    const afterByHost: Record<string, string> = {};
    for (const h of guardHosts) {
      const cur = readShaFile(join(ledgerDir, `${guard.statePrefix}-${h}.sha`)) || observedByHost[h] || '';
      if (cur) afterByHost[h] = cur;
    }
    const shaVal = guardHosts.length === 1 ? (afterByHost[guardHosts[0]!] ?? undefined) : (Object.keys(afterByHost).length ? afterByHost : undefined);
    const prevVal = guardHosts.length === 1 ? (prevByHost[guardHosts[0]!] || undefined) : prevByHost;
    guardMeta = {
      skipped: outcome === 'ok' && restarted === 0 && skippedCount > 0,
      restarted,
      skippedCount,
      hosts: guardHosts,
      ...(shaVal !== undefined ? { sha: shaVal } : {}),
      ...(prevVal !== undefined ? { prevSha: prevVal } : {}),
    };
  }
  const r: StepResult = { outcome, rc: res.rc,
    ...(outcome === 'fail' && typeof n.infra_hold === 'string' ? { guard: n.infra_hold } : {}), ...(res.timedOut ? { timedOut: true } : {}), ms: deps.now().getTime() - started, ...guardMeta,
    ...(lockName ? { lock: lockName, lockWaitMs } : {}), ...(runDir && runDir.visit > 1 ? { visit: runDir.visit } : {}) };
  ledgerRow(deps, ctx, { ...r, stdout: tail(res.stdout, max), stderr: tail(res.stderr, max) });
  // WORLD-PHASE-PRODUCER-MISSING: a failing step says why in its run output — the last stderr (else stdout) line becomes `why`
  // (graph-runner failure-reason reads it: «install: rail run: refused — …» instead of «outcome fail (no reason given)») and the
  // stderr tail rides along; before, stderr reached only the ops ledger and 59 rail incidents read «install(fail rc=78)».
  // LAND-TICK-FAIL-REASON-VISIBLE: the line comes from the shared graph-runner helper (secrets masked · a JSON summary on stdout
  // is not a reason) — the same words the tick recipe wrapper uses.
  // FED-OBSERVE-TRIGGER-FAIL: a child that said nothing (a signal death with empty output — fed snapshot TERMed by its own hard
  // deadline) still gets a why: «killed by SIGTERM» / «timed out · …» / «exit N» (childFailureWhy never returns '') — before,
  // the run read «snapshot: outcome fail (no reason given)».
  const why = outcome === 'ok' || outcome === 'up-to-date' || outcome === 'resume' ? '' : childFailureLine(res) || childFailureWhy({ rc: res.rc, signal: res.signal ?? null, timedOut: res.timedOut, stdout: res.stdout, stderr: res.stderr, max: 300 });
  // Keep the verdict line even when the guard lists more files than fit in the output tail.
  let stdoutTail = tail(res.stdout, 2000);
  if (r.guard) {
    const verdict = res.stdout.split('\n').find(l => l.startsWith(`REFUSE ${r.guard}:`));
    if (verdict && !stdoutTail.includes(verdict)) stdoutTail = `${verdict}\n${stdoutTail}`;
  }
  return { ...r, stdoutTail, ...(why ? { why, stderrTail: tail(res.stderr, max) } : {}) };
}

/** Live shell: /bin/bash -c in its own process group, killed as a group on timeout. */
export const liveShell: ShellPort = (body, o) => new Promise(resolve => {
  const child = spawn('/bin/bash', ['-c', body], { cwd: o.cwd, env: o.env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const out: Buffer[] = []; const err: Buffer[] = [];
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; try { process.kill(-child.pid!, 'SIGTERM'); } catch { child.kill('SIGTERM'); } }, o.timeoutMs);
  child.stdout?.on('data', (c: Buffer) => out.push(c));
  child.stderr?.on('data', (c: Buffer) => err.push(c));
  child.on('error', e => { clearTimeout(timer); resolve({ rc: null, stdout: '', stderr: String(e), timedOut }); });
  child.on('close', (code, signal) => { clearTimeout(timer); resolve({ rc: code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), timedOut, signal: signal ?? null }); });
});

/** The graph context the runner writes for a cmd node (ELANOUS_GRAPH_CONTEXT) → step context ⊕ the graph document. */
export function readStepContext(env: NodeJS.ProcessEnv): { ctx: StepContext; doc: Record<string, unknown> } {
  const path = env.ELANOUS_GRAPH_CONTEXT;
  if (!path) throw new Error('ops-step: ELANOUS_GRAPH_CONTEXT is not set (run me as a graph node)');
  const c = rec(JSON.parse(readFileSync(path, 'utf8')));
  const graphId = String(c.graphId); const dir = env.ELANOUS_GRAPH_DIR ?? '';
  const file = [join(dir, `${graphId}.yaml`), join(dir, `${graphId}.yml`)].find(existsSync);
  const doc = file ? rec(readGraphFile(file)) : {};
  const statePath = /\.contexts$/u.test(dirname(path)) ? dirname(path).replace(/\.contexts$/u, '') : undefined;
  return { ctx: { graphId, runId: String(c.runId), nodeId: String(c.nodeId), input: rec(c.input), nodeInput: rec(c.nodeInput), outputs: rec(c.outputs),
    ...(statePath ? { statePath } : {}) }, doc };
}

/** Live deps: the policy · the header · the live shell · kit/incident. */
export function liveStepDeps(doc: Record<string, unknown>, env: NodeJS.ProcessEnv = process.env): StepDeps {
  // the runner pins ELANOUS_STATE_DIR for a cmd child (test / --config-dir universe) — else the instance resolver (never a literal home path)
  const stateRoot = env.ELANOUS_STATE_DIR || (require('../../instance/resolve.js') as typeof import('../../instance/resolve.js')).effectiveInstanceRoot();
  const seatState = env.ELANOUS_SEAT_STATE || (require('../../loops/seat-state-root.js') as typeof import('../../loops/seat-state-root.js')).seatStateRoot();
  const runtime = env.ELANOUS_RUNTIME_ROOT || join(import.meta.dir, '../../..');
  return { shell: liveShell, policy: loadOpsWorkPolicy(), header: readOpsHeader(doc).header, vars: { stateRoot, seatState, runtime }, env, now: () => new Date(),
    raise: (i) => {
      try {
        const live = require('../incident/live.js') as typeof import('../incident/live.js');
        const kit = require('../incident/index.js') as typeof import('../incident/index.js');
        const io = live.liveIncidentIo(stateRoot, live.msgStoreMail(i.by.slice(0, 32)));
        if (!io) return 'no-policy';
        return kit.raise(io, { key: i.key, owner: i.owner, severity: i.severity, detail: i.detail, by: i.by }, new Date()).outcome;
      } catch (e) { return `error:${e instanceof Error ? e.message : String(e)}`; }
    } };
}

if (import.meta.main) {
  try {
    const { ctx, doc } = readStepContext(process.env);
    const r = await runOpsStep(ctx, doc, liveStepDeps(doc));
    // exit 0 always: the outcome word (ok · fail · partial · denied) is the edge — a non-zero exit would mark the node broken.
    console.log(JSON.stringify(r));
  } catch (e) {
    console.log(JSON.stringify({ outcome: 'fail', rc: null, why: e instanceof Error ? e.message : String(e) }));
  }
}
