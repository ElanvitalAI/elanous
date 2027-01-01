// UNIFIED-FLEET-POOL — the live world and the live bodies for src/worker/fleet-pool.ts.
//
// S: the pool reads bodies, accounts and a run port; this file is what those are on a real machine.
// C: the world must be re-read while a run goes on (a host joins · a spot VM gets its notice) and a remote child that is killed
//    must come back as «host lost» (resume elsewhere), not as the task's own failure.
// Q: where do body facts, going-away facts, account gates and the per-body runners come from?
// A: bodies = this host's in-process body (its own RAM/CPU) ⊕ a child-harness body per worker host (probed over ssh: MemTotal ·
//    MemAvailable · nproc · load) ⊕ declared joins (fleet-pool.yaml `join:` ⊕ a join file re-read every tick) — each marked
//    goingAway when <seat-state>/RES/graph-state/going-away/<host>.json says so (written by GUARDIAN-SPOT-WORKERS). Accounts =
//    fleet-pool.yaml concurrency × the llm-mix pace factor. Runners: a «step program» task runs its node steps in-process or as a
//    remote shell over ssh; every node boundary prints CHECKPOINT (→ ctx.checkpoint + heartbeat) so a lost child resumes at its
//    last node on another body.
// 세 얼굴: 관측 = the run report (per task: body · ranOn · attempts · resumedFrom) ⊕ the PID line of every remote child ·
//          판단 근거 = fleet-pool.yaml ⊕ the probed host facts ⊕ going-away facts ⊕ the usage snapshot ·
//          수복과 인계 = ssh 255 / killed child (exit 137 · 143) = BodyLostError → re-dispatch from the checkpoint.
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { debug } from '../debug/log.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { canaryProbeHeld } from './canary-probe-hold.js';
import { liveResearchL0Runner, researchL0Envelope } from './fleet-research-l0.js';
import { resourceFacts } from '../kit/resource-facts/facts.js';
import { probeCliBodies, runCliBody, type CliProbeFact } from './fleet-pool-cli-body.js';
import { parse as parseYaml } from 'yaml';
import {
  BodyLostError, bodyFactFromYaml, createFleetPool, loadFleetPoolPolicy, shapeOrder, type AccountGate, type AttemptContext, type BodyFact,
  type FleetPool, type FleetPoolPolicy, type FleetPoolSnapshot, type PoolEnvelope, type PoolEvent, type PoolNotification, type TaskResult, type WorkShape,
} from './fleet-pool.js';

// ---------- going-away facts (GUARDIAN-SPOT-WORKERS writes · the pool reads) ----------

export interface GoingAwayFact {
  readonly schema: 1;
  readonly host: string;
  readonly reason: string;
  readonly source: string;
  readonly noticeAt: string;
  readonly goneBy: string;
  readonly provider: string;
  readonly writer: string;
}

/** <dir>/<host>.json with goneBy still ahead of now → that host is going away. An unreadable file never blocks a host. */
export function readGoingAwayFacts(dir: string, nowMs: number): ReadonlyMap<string, GoingAwayFact> {
  const out = new Map<string, GoingAwayFact>();
  if (!existsSync(dir)) return out;
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.json')) continue;
    try {
      const v = JSON.parse(readFileSync(join(dir, f), 'utf8')) as Partial<GoingAwayFact>;
      if (v.schema !== 1 || typeof v.host !== 'string' || typeof v.goneBy !== 'string') continue;
      const gone = Date.parse(v.goneBy);
      if (!Number.isFinite(gone) || gone <= nowMs) continue;
      out.set(shortHost(v.host), v as GoingAwayFact);
    } catch { /* unreadable = no fact */ }
  }
  return out;
}

export const shortHost = (h: string): string => h.trim().toLowerCase().split('.')[0] ?? '';

/** Hosts held from new work by the resource/world facts ledger (health === 'reserved' or retired). Never throws. */
export function readReservedHostHolds(nowMs = Date.now()): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  try {
    const facts = resourceFacts({ fresh: true, now: new Date(nowMs) });
    for (const h of facts.hosts) {
      if (h.health === 'reserved') {
        out.set(shortHost(h.host), h.note ? `reserved (${h.note})` : 'host reserved');
      }
    }
    for (const h of facts.retiredHosts ?? []) {
      out.set(shortHost(h.host), h.note ? `retired (${h.note})` : `registry state ${h.state ?? 'retired'}`);
    }
  } catch { /* unreadable facts never crash world refresh */ }
  return out;
}

// ---------- host facts ----------

export interface HostProbe { readonly ramTotalMb: number; readonly ramFreeMb: number; readonly cpus: number; readonly load1: number }

/** Pure: parse the probe output (MemTotal kB · MemAvailable kB · nproc · load1). */
export function parseHostProbe(text: string): HostProbe | null {
  const n = text.trim().split(/\s+/).map(Number);
  if (n.length < 4 || n.slice(0, 4).some((x) => !Number.isFinite(x))) return null;
  return { ramTotalMb: Math.round(n[0]! / 1024), ramFreeMb: Math.round(n[1]! / 1024), cpus: n[2]!, load1: n[3]! };
}

const PROBE = `
if [ "$(uname -s)" = Darwin ]; then
  sysctl -n hw.memsize | awk '{ print $1 / 1024 }'
  vm_stat | awk '/page size/ { page = $(NF - 1) } /Pages (free|inactive|speculative|purgeable):/ { sum += $NF } END { print sum * page / 1024 }'
  sysctl -n hw.logicalcpu
  sysctl -n vm.loadavg | awk '{ print $2 }'
else
  awk '/^MemTotal:/{t=$2}/^MemAvailable:/{a=$2}END{print t, a}' /proc/meminfo
  nproc
  cut -d' ' -f1 /proc/loadavg
fi`;

export function probeHost(host: string, timeoutMs = 15_000): Promise<HostProbe | null> {
  return new Promise((resolve) => {
    const p = spawn('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', host, PROBE], { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    const t = setTimeout(() => { p.kill('SIGTERM'); }, timeoutMs);
    p.stdout.on('data', (d: Buffer) => { out += String(d); });
    p.on('close', (code) => { clearTimeout(t); resolve(code === 0 ? parseHostProbe(out) : null); });
    p.on('error', () => { clearTimeout(t); resolve(null); });
  });
}

// ---------- the live world ----------

export interface LiveWorld {
  /** The body facts now (sync — the pool's port). */
  bodies(): readonly BodyFact[];
  /** Re-probe hosts that hold none of our attempts, re-read joins and going-away facts. */
  refresh(held: ReadonlySet<string>): Promise<void>;
}

export function createLiveWorld(opts: {
  readonly hosts: readonly string[];
  readonly universe: string;
  readonly policy: FleetPoolPolicy;
  readonly stateRoot?: string;
  readonly joinFile?: string;
  readonly goingAwayDir: string;
  readonly local?: { readonly host: string; readonly ramTotalMb: number; readonly ramFreeMb: number; readonly cpus: number; readonly load1?: number } | null;
  readonly cliProbe?: (host: string, local: boolean) => Promise<readonly CliProbeFact[]>;
  readonly probe?: (host: string) => Promise<HostProbe | null>;
  readonly newWorkHold?: (host: string) => string | boolean | undefined;
  readonly now?: () => number;
}): LiveWorld {
  const probe = opts.probe ?? probeHost;
  const now = opts.now ?? Date.now;
  const facts = new Map<string, HostProbe | null>();
  const cliFacts = new Map<string, { at: number; rows: readonly CliProbeFact[] }>();
  let joins: BodyFact[] = [];
  let away: ReadonlyMap<string, GoingAwayFact> = new Map();
  let holds: ReadonlyMap<string, string> = opts.newWorkHold ? new Map() : readReservedHostHolds(now());
  const readJoins = (): BodyFact[] => {
    const rows: BodyFact[] = [...opts.policy.join];
    if (opts.joinFile && existsSync(opts.joinFile)) {
      try {
        const doc = parseYaml(readFileSync(opts.joinFile, 'utf8')) as unknown;
        const list = Array.isArray(doc) ? doc : (doc && typeof doc === 'object' && Array.isArray((doc as { join?: unknown }).join) ? (doc as { join: unknown[] }).join : []);
        list.forEach((r, i) => {
          const errors: string[] = [];
          const body = bodyFactFromYaml(r, `join[${i}]`, errors);
          if (errors.length === 0) rows.push(body);
        });
      } catch { /* a half-written join file = no new rows this tick */ }
    }
    return rows;
  };
  return {
    bodies() {
      const out: BodyFact[] = [];
      if (opts.local) out.push({ id: `${opts.local.host}/in-process`, kind: 'in-process', host: opts.local.host, universe: opts.universe, online: true,
        ramTotalMb: opts.local.ramTotalMb, ramFreeMb: opts.local.ramFreeMb, cpus: opts.local.cpus, load1: opts.local.load1 ?? 0 });
      for (const h of opts.hosts) {
        const f = h === opts.local?.host ? opts.local : facts.get(h);
        out.push({ id: `${h}/child-harness`, kind: 'child-harness', host: h, universe: opts.universe, online: f !== null && f !== undefined, ...(f ? f : {}) });
      }
      for (const j of joins) if (!out.some((b) => b.id === j.id)) {
        if (j.kind === 'hetero-cli') continue; // CLI readiness is established by the probe on its execution host.
        const f = j.kind === 'child-harness' && j.ramFreeMb === undefined ? facts.get(j.host) : undefined;
        out.push({ ...j, ...(f ? f : {}), online: j.online && f !== null });
      }
      const hosts = new Map(out.filter((b) => b.online && b.universe === opts.universe && b.ramFreeMb !== undefined && b.cpus !== undefined)
        .map((b) => [b.host, b]));
      if (opts.local) hosts.set(opts.local.host, { ...opts.local, id: `${opts.local.host}/in-process`, kind: 'in-process', universe: opts.universe, online: true });
      for (const [host, probe] of cliFacts) {
        const base = hosts.get(host);
        if (!base) continue;
        for (const { cli, payer, reason } of probe.rows) {
          const id = `${host}/hetero-cli/${cli}`;
          const { ramTotalMb, ramFreeMb, cpus, load1 } = base;
          out.push({ id, kind: 'hetero-cli', host, universe: opts.universe, online: reason === undefined,
            cli, payer, cliProbe: { at: probe.at, reason }, ramTotalMb, ramFreeMb, cpus, load1 });
        }
      }
      return out.map((b) => {
        const key = shortHost(b.host);
        const hold = canaryProbeHeld(opts.stateRoot ?? effectiveInstanceRoot(), b.host) ? 'canary probe hold'
          : opts.newWorkHold ? opts.newWorkHold(b.host) : holds.get(key);
        return {
          ...b,
          ...(away.has(key) ? { goingAway: true } : {}),
          ...(hold ? { newWorkHold: hold } : {}),
        };
      });
    },
    async refresh(held) {
      joins = readJoins();
      away = readGoingAwayFacts(opts.goingAwayDir, now());
      if (!opts.newWorkHold) holds = readReservedHostHolds(now());
      const hosts = [...new Set([...opts.hosts, ...joins.map((j) => j.host)])].filter((host) => host !== opts.local?.host);
      // a host that runs our attempts keeps its first reading (its free RAM already counts our children — never counted twice);
      // a host whose probe failed is re-probed every refresh (it may be back)
      await Promise.all(hosts.filter((h) => !facts.has(h) || facts.get(h) === null || !held.has(h)).map(async (h) => { facts.set(h, await probe(h)); }));
      const cliProbe = opts.cliProbe ?? probeCliBodies;
      const online = new Set(hosts.filter((host) => facts.get(host)));
      for (const row of joins) if (row.online && row.universe === opts.universe && row.ramFreeMb !== undefined && row.cpus !== undefined) online.add(row.host);
      if (opts.local) online.add(opts.local.host);
      for (const host of cliFacts.keys()) if (!online.has(host)) cliFacts.delete(host);
      await Promise.all([...online].map(async (host) => {
        const at = now();
        const rows = await cliProbe(host, host === opts.local?.host);
        cliFacts.set(host, { at, rows });
      }));
    },
  };
}

// ---------- accounts ----------

export function liveAccountGate(policy: FleetPoolPolicy): (payer: string) => AccountGate {
  return (payer) => {
    let factor = 1;
    const mix = require('../kit/resource-facts/llm-mix.js') as typeof import('../kit/resource-facts/llm-mix.js');
    try {
      factor = mix.livePacing()?.factors[payer] ?? 1;   // the payer's pace factor (at_cap 0 · hot · warm · even · cold)
    } catch (e) { if (e instanceof mix.MixLoadError) throw e; /* no usage snapshot = factor 1 */ }
    return { concurrency: policy.accountConcurrency[payer] ?? null, factor };
  };
}

// ---------- the step program (a task the live run hands every body alike) ----------

export interface StepTask {
  readonly id: string;
  readonly shape?: WorkShape;
  readonly steps: number;
  readonly stepSec: number;
  readonly payer?: string | null;
  readonly universe?: string;
}

export interface CliTask {
  /** Explicit lightweight body; currently only the research verb is supported. */
  readonly body?: 'subagent';
  readonly id: string;
  readonly shape?: WorkShape;
  readonly prompt: string;
  readonly workKind: string;
  readonly payer?: string | null;
  readonly universe?: string;
}

export type LivePoolTask = StepTask | CliTask;

/** Pure: the remote shell for one step task — prints its PID, one CHECKPOINT per node from the resume point, then RESULT. */
export function remoteStepScript(t: StepTask, resumeIndex: number): string {
  return `echo "PID $$"; for i in $(seq ${resumeIndex + 1} ${t.steps}); do sleep ${t.stepSec}; echo "CHECKPOINT node-$i"; done; echo "RESULT ${t.id} done on $(hostname -s) from node ${resumeIndex}"`;
}

const shq = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

export function liveStepRunner(tasks: ReadonlyMap<string, StepTask>, onPid?: (taskId: string, host: string, pid: number) => void) {
  return (env: PoolEnvelope, body: BodyFact, ctx: AttemptContext): Promise<TaskResult> => {
    const t = tasks.get(env.taskId);
    if (!t) return Promise.reject(new Error(`unknown task ${env.taskId}`));
    const from = env.resume?.index ?? 0;
    if (body.kind === 'in-process') {
      return new Promise<TaskResult>((resolve, reject) => {
        let i = from;
        const next = (): void => {
          if (ctx.signal.aborted) { reject(new BodyLostError(body.host, String(ctx.signal.reason ?? 'aborted'))); return; }
          if (i >= t.steps) { resolve({ ok: true, output: `RESULT ${t.id} done in-process on ${body.host} from node ${from}` }); return; }
          setTimeout(() => { i++; ctx.checkpoint(`node-${i}`, { i }); next(); }, t.stepSec * 1000);
        };
        next();
      });
    }
    if (body.kind !== 'child-harness') return Promise.reject(new Error(`no live ${body.kind} port in this run`));
    return new Promise<TaskResult>((resolve, reject) => {
      const p = spawn('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3', body.host,
        `bash -c ${shq(remoteStepScript(t, from))}`], { stdio: ['ignore', 'pipe', 'pipe'] });
      const onAbort = (): void => { p.kill('SIGTERM'); };
      ctx.signal.addEventListener('abort', onAbort, { once: true });
      let buf = '';
      let result = '';
      p.stdout.on('data', (d: Buffer) => {
        buf += String(d);
        let nl: number;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          ctx.heartbeat();
          const pid = /^PID (\d+)$/.exec(line);
          if (pid) onPid?.(env.taskId, body.host, Number(pid[1]));
          const cp = /^CHECKPOINT (\S+)$/.exec(line);
          if (cp) ctx.checkpoint(cp[1]!, null);
          if (line.startsWith('RESULT ')) result = line;
        }
      });
      p.on('error', (e) => { reject(e); });
      p.on('close', (code, signal) => {
        ctx.signal.removeEventListener('abort', onAbort);
        if (code === 0 && result) { resolve({ ok: true, output: result }); return; }
        // ssh 255 = host unreachable · 137/143 = the remote child was killed · our own abort = preempt/cancel → all «host lost»
        if (code === 255 || code === 137 || code === 143 || signal || ctx.signal.aborted) { reject(new BodyLostError(body.host, `child exit ${code ?? signal}`)); return; }
        reject(new Error(`exit ${code}`));
      });
    });
  };
}

// ---------- one live run ----------

export interface LiveRunReport {
  readonly tasks: number;
  readonly wallSec: number;
  readonly notes: readonly PoolNotification[];
  readonly snapshot: FleetPoolSnapshot;
  readonly perTask: readonly { taskId: string; body: string; ranOn: string; attempts: number; resumedFrom: string | null; ok: boolean }[];
  readonly oldCapWallSec: number;
  readonly events: readonly PoolEvent[];
  readonly pids: readonly { taskId: string; host: string; pid: number }[];
}

/** Run step tasks through one pool over the live world until every task is answered. */
export async function runFleetPool(input: {
  readonly onOutput?: (taskId:string, content:string) => void;
  readonly signal?: AbortSignal;
  readonly tasks: readonly LivePoolTask[];
  readonly hosts: readonly string[];
  readonly universe?: string;
  readonly joinFile?: string;
  readonly goingAwayDir?: string;
  readonly local?: boolean;
  readonly newWorkHold?: (host: string) => string | boolean | undefined;
  readonly onEvent?: (line: string) => void;
}): Promise<LiveRunReport> {
  if (new Set(input.tasks.map((task) => task.id)).size !== input.tasks.length) throw new Error('Fleet task IDs must be unique');
  const policy = loadFleetPoolPolicy();
  const { seatStateRoot } = await import('../seat/seat-identity.js');
  const { liveBatchHost } = await import('./fleet-batch.js');
  const h = liveBatchHost();
  const localHost = input.local === false ? null : shortHost(hostname());
  const cliTasks = input.tasks.filter((t) => 'prompt' in t && t.body !== 'subagent');
  for (const t of input.tasks) if ('prompt' in t && t.body === 'subagent') researchL0Envelope({
    taskId: t.id, description: t.id, prompt: t.prompt, workKind: t.workKind, payer: t.payer ?? null, universe: t.universe ?? input.universe ?? 'prod',
  });
  const stepTasks = input.tasks.filter((t) => 'steps' in t);
  const world = createLiveWorld({
    hosts: input.hosts, universe: input.universe ?? 'prod', policy, joinFile: input.joinFile ?? (policy.joinFile ? join(seatStateRoot(), policy.joinFile) : undefined),
    goingAwayDir: input.goingAwayDir ?? join(seatStateRoot(), policy.goingAwayDir),
    ...(input.newWorkHold ? { newWorkHold: input.newWorkHold } : {}),
    ...(cliTasks.length ? {} : { cliProbe: async () => [] }),
    local: localHost === null ? null : { host: localHost, ramTotalMb: h.totalRamMb ?? h.freeRamMb, ramFreeMb: h.freeRamMb, cpus: h.cpus, load1: h.load1 ?? 0 },
  });
  const say = input.onEvent ?? (() => {});
  const byId = new Map(stepTasks.map((t) => [t.id, t]));
  const pids: { taskId: string; host: string; pid: number }[] = [];
  const notes: PoolNotification[] = [];
  const events: PoolEvent[] = [];
  const store = new Map<string, string>();
  await world.refresh(new Set());
  const runStep = liveStepRunner(byId, (taskId, host, pid) => { pids.push({ taskId, host, pid }); say(`pid ${taskId} ${host} ${pid}`); });
  const runResearch = liveResearchL0Runner();
  const researchIds = new Set(input.tasks.filter(t => 'prompt' in t && t.body === 'subagent').map(t => t.id));
  const pool: FleetPool = createFleetPool({
    captain: `fleet-pool-${process.pid}`, policy,
    deliver: (n) => { notes.push(n); say(`done ${n.taskId} ok=${n.ok} body=${n.body} ranOn=${n.ranOn} attempts=${n.attempts}${n.resumedFrom ? ` resumedFrom=${n.resumedFrom}` : ''}${n.workspace ? ` workspace=${JSON.stringify(n.workspace)}` : ''}`); },
    ports: {
      bodies: () => world.bodies(),
      account: liveAccountGate(policy),
      run: (env, body, ctx) => researchIds.has(env.taskId) ? runResearch(env, body, ctx) : body.kind === 'hetero-cli'
        ? runCliBody(env, body, ctx, policy.cliCommands, body.host === localHost, Math.min(policy.tickS, policy.leaseTtlS / 2) * 1000)
        : runStep(env, body, ctx),
      event: (event) => {
        events.push(event);
        debug.log('fleet-pool', event.kind, { ...event });
        say(`${event.kind} ${event.taskId} ${event.bodyId ?? ''} ${event.reason}`);
      },
      store: (key, content) => { store.set(key, content); return `mem://${key}`; },
      now: Date.now,
    },
  });
  const t0 = Date.now();
  for (const t of input.tasks) {
    const env: PoolEnvelope = { taskId: t.id, description: t.id, prompt: 'prompt' in t ? t.prompt : t.id,
      payer: t.payer ?? null, universe: t.universe ?? input.universe ?? 'prod', ...(t.shape ? { shape: t.shape } : {}) };
    const a = pool.launch('prompt' in t
      ? t.body === 'subagent' ? researchL0Envelope({ ...env, workKind: t.workKind }) : { ...env, workKind: t.workKind, bodies: ['hetero-cli'] }
      : { ...env, bodies: shapeOrder(env, policy).filter((kind) => kind !== 'hetero-cli') });
    say(`launch ${t.id} ${a.accepted ? (a.placement.kind === 'run' ? `→ ${a.placement.body.id}` : `waits: ${a.placement.reason}`) : `refused: ${a.reason}`}`);
  }
  while (notes.length < input.tasks.length) {
    if (input.signal?.aborted) { pool.cancel("Deadline reached"); break; }
    await new Promise<void>((r) => setTimeout(r, policy.tickS * 1000));
    const held = new Set(pool.snapshot().leases.map((l) => l.host));
    await world.refresh(held);
    pool.tick();
    const s = pool.snapshot();
    say(`tick live ${s.live} queued ${s.queued} by body ${JSON.stringify(s.liveByBody)} delivered ${s.delivered}`);
  }
  const s = pool.snapshot();
  for (const n of notes) if (n.ref) input.onOutput?.(n.taskId, store.get(n.ref.slice("mem://".length)) ?? "");
  const wallSec = Math.round((Date.now() - t0) / 1000);
  const total = stepTasks.reduce((n, t) => n + t.steps * t.stepSec, 0);
  return {
    tasks: input.tasks.length, wallSec, notes, snapshot: s, pids, events,
    perTask: notes.map((n) => ({ taskId: n.taskId, body: n.body, ranOn: n.ranOn, attempts: n.attempts, resumedFrom: n.resumedFrom, ok: n.ok })),
    // the old fixed 11 at best: the same work spread over 11 slots with no idle slot (a lower bound of its wall clock)
    oldCapWallSec: Math.ceil(total / 11),
  };
}
