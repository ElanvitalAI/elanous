// LAND-CHECKS-REMOTE-BY-CAPACITY (0.4.5 P0) — land-time tsc and isolation checks run on a remote host, never on HQ.
// S: the isolation gate ran on the HQ host (isolation-merge-check.sh) and tsc hosts were tried in ledger order (mbp first).
// A: one bundle (PR head ⊕ main since their merge base) → scp → `ssh <host> bash -s -- <pr> <head> <main> <bundle>` with
//    scripts/land/<kind>-remote.sh as stdin · hosts ranked by the guardian's capacity facts (src/land-graph/land-check-hosts.ts) ·
//    first verdict (passed · failed · conflict) wins, unmeasured / ssh 255 / timeout → next host · numbers = graphs/policies/land-checks-remote.yaml.
// 세 얼굴: 관측 = `<KIND>_PREFLIGHT result=… host=… secs=…` ⊕ `LAND_CHECK_HOSTS ordered=… skipped=…` (stderr) · 판단 근거 = the remote
//          script's result line · 수복과 인계 = the next host by capacity; every host unmeasured → rc 2 (the land graph retries next tick).
// Implemented by an eln child harness (codex · fleet batch on gcp4) from Claude OP's goal; host choice wired by Claude OP.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { checkBox, overMemory } from './check-box.js';
import { withOpsValues } from '../kit/ops-values/reader.js';
import { formatRanking, liveCapacityRanking } from './land-check-hosts.js';
import { radiusSkips } from '../kit/tsc-radius/index.js';
import { loadTscRadiusPolicy } from '../kit/tsc-radius/live.js';
import { memoizeGit } from '../kit/hq-git-offload/index.js';
import { KNOB, knobOf, liveKnobLookup, type KnobCarrier } from '../kit/resource-facts/cap-knobs.js';
import { readWorldActors, resolveFacts, resourceFacts } from '../kit/resource-facts/facts.js';
import { loadHostTagSchema, ratchetGateHosts } from '../kit/resource-facts/host-tags.js';
import { liveReservations } from '../kit/resource-facts/availability.js';
import { declaredHqHost } from '../hq/declaration.js';

export type LandCheckKind = 'tsc' | 'isolation';
type CheckStatus = 'passed' | 'failed' | 'conflict' | 'unmeasured';
export interface LandCheckResult {
  kind: LandCheckKind; host: string; status: CheckStatus; rc: number; line: string;
  errors: string[]; secs: number; tried: { host: string; status: string; why?: string }[];
}
export interface LandChecksPolicy {
  sourceDirs?: string[];
  sshConnectTimeoutSec: number; copyTimeoutSec: number;
  timeoutSec: { tsc: number; isolation: number };
  /** Per-host heavy-check slots from RAM (graphs/policies/land-checks-remote.yaml `slots:`) · absent = no slot gate. */
  slots?: { ratchetPerHost?: number; ratchetInstallSec?: number; memReserveGb: number; memReserveGateSpotGb?: number; boxGb?: number; /** THIRD-CHECK-PLACE: what a check needs beside one at its heaviest */ beside?: { gb: number; coresEach: number }; memGb: { tsc: number; isolation: number; ratchet?: number; /** the train's gates without the types */ gates?: number }; waitSec?: number; pollSec?: number; probeCacheSec?: number };
}
export interface RemoteIo {
  createBundle(tree: string, pr: string, head: string, main: string): string | null;
  copy(host: string, local: string, remote: string, timeoutMs: number): boolean | 'timeout';
  ssh(host: string, args: string[], stdinFile: string, timeoutMs: number): { status: number | null; stdout: string; stderr: string };
  removeLocal(path: string): void;
  now(): number;
  /** LAND-CHECK-KNOWS-TODAYS-MAIN: asks the host which main it has and sends it the commits it lacks, up to the main of the last bundle. */
  freshMain?(host: string): void;
  /** One read-only ssh round trip: MemTotal kB · MemAvailable kB · running tsc processes · running isolation gates (one per line).
   *  Absent = no slot gate (tests of the bare runner). */
  probe?(host: string, timeoutMs: number): { status: number | null; stdout: string };
  /** HOST-KIND-MEM-RESERVE: which reserve a host keeps (resource facts · permanent seat host / gate-only spot / hand-role spot) · absent = the full reserve. */
  hostKind?(host: string): ReserveKind;
  /** Block for `ms` between slot re-probes when every host is full · absent = no wait (one pass, then no-free-slot). */
  sleep?(ms: number): void;
  /** GUARDIAN-CAPACITY-KNOBS-IN-LEDGER: the host's registry row (its mem_reserve_gb knob) · absent = the YAML reserve for its host kind. */
  knobs?(host: string): KnobCarrier | undefined;
}

/** The remote probe (stdin-free one-liner · `[t]sc` keeps pgrep from counting the probe's own shell). Portable: Linux reads
 *  /proc/meminfo; macOS (no /proc · BSD pgrep has no -c) reads sysctl hw.memsize and vm_stat (free ⊕ inactive ⊕ speculative ⊕
 *  purgeable pages = available). 12-06: after the HQ return every gate host was macOS, every probe was «slots unmeasured» and
 *  the land train measured nothing (0 landings 06:00–08:30 KST). */
export const SLOT_PROBE = [
  // sysctl lives in /usr/sbin, which a non-login or sandboxed shell may not have on PATH.
  'PATH="$PATH:/usr/sbin:/sbin:/usr/bin:/bin";',
  "if [ -r /proc/meminfo ]; then awk '/^MemTotal:/{t=$2}/^MemAvailable:/{a=$2}END{print t+0; print a+0}' /proc/meminfo;",
  "else echo $(( $(sysctl -n hw.memsize) / 1024 ));",
  "vm_stat | awk '/page size of/{ps=$8}/^Pages free/{f=$3}/^Pages inactive/{i=$3}/^Pages speculative/{s=$3}/^Pages purgeable/{p=$3}END{print int((f+i+s+p)*ps/1024)}'; fi;",
  // pgrep exit 1 = no match (count 0) · exit ≥ 2 or missing = cannot count → a non-number line, so slotVerdict fails closed.
  "{ pgrep -f '[t]sc --noEmit'; [ $? -le 1 ] || echo ERR; } | awk '/ERR/{b=1} /^[0-9]+$/{n++} END{if (b) print \"x\"; else print n+0}';",
  "{ pgrep -f '[c]i-isolation-hardcode-gate'; [ $? -le 1 ] || echo ERR; } | awk '/ERR/{b=1} /^[0-9]+$/{n++} END{if (b) print \"x\"; else print n+0}'",
].join(' ');

/** HOST-KIND-MEM-RESERVE: the reserve a host keeps follows what it carries — a permanent seat host and a spot carrying the `hand` role keep
 *  slots.mem_reserve_gb (OS ⊕ seats/hands) · a gate-only spot has no seats or hands, so it keeps slots.mem_reserve_gate_spot_gb. */
export type ReserveKind = 'permanent' | 'gate-spot' | 'hand-spot';
/** Pure. The kind of one resource-facts host row · no row = permanent (the full reserve, fail closed). */
export function reserveKindOf(fact: { preemptible?: boolean; roles?: readonly string[] } | null | undefined): ReserveKind {
  if (!fact?.preemptible) return 'permanent';
  return (fact.roles ?? []).includes('hand') ? 'hand-spot' : 'gate-spot';
}
/** Live: the kind of each host from the guardian's resource facts (cached read) · an unreadable ledger = every host permanent. */
export function liveReserveKind(): (host: string) => ReserveKind {
  let byHost: Map<string, ReserveKind> | null = null;
  return (host) => {
    if (!byHost) {
      byHost = new Map();
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const rf = require('../kit/resource-facts/index.js') as typeof import('../kit/resource-facts/index.js');
        for (const h of rf.resourceFacts({ fresh: false }).hosts) byHost.set(h.host, reserveKindOf(h));
      } catch { /* unreadable → full reserve everywhere */ }
    }
    return byHost.get(host) ?? 'permanent';
  };
}
/** The reserve one host kind keeps (GB). */
export const reserveGbFor = (slots: NonNullable<LandChecksPolicy['slots']>, hostKind: ReserveKind = 'permanent'): number =>
  hostKind === 'gate-spot' ? Math.min(slots.memReserveGb, slots.memReserveGateSpotGb ?? slots.memReserveGb) : slots.memReserveGb;

export interface SlotVerdict { readonly ok: boolean; readonly why: string; readonly cap: number | null; readonly running: number | null }

/** TYPE-CHECK-BIG-HOST: a whole type check and the server's own work do not fit together in this much memory, whatever is free at the moment. */
const TSC_SMALL_HOST_GB = 32; // not-policy: a size of machine, not a tuning value

/**
 * Pure. May one more `kind` check start on this host? cap = floor((MemTotal − reserve) / per-check GB) heavy checks at once
 * (tsc and isolation share the RAM: running = both counts, weighted by their GB) and MemAvailable must hold one more.
 * 12-04 00:3x: gcp4 (125 GB) ran 6 land tsc ⊕ a pregate tsc at once → load 107 · mem 104/125 GB · ssh timeouts.
 * Unparseable or invalid probe → fail closed: capacity is not established (including hosts without /proc/meminfo).
 */
export function slotVerdictFromParsed(kind: LandCheckKind | 'ratchet' | 'gates', p: { totalGb: number; availGb: number; tscN: number; isoN: number },
  slots: NonNullable<LandChecksPolicy['slots']>, hostKind: ReserveKind = 'permanent'): SlotVerdict {
  const { totalGb, availGb, tscN, isoN } = p;
  const usedGb = tscN * slots.memGb.tsc + isoN * slots.memGb.isolation;
  const reserveGb = reserveGbFor(slots, hostKind);
  const capGb = totalGb - reserveGb;
  const cost = slots.memGb[kind] ?? slots.memGb.tsc;
  const cap = Math.max(0, Math.floor(capGb / cost));
  const running = tscN + isoN;
  if (kind === 'tsc' && totalGb <= TSC_SMALL_HOST_GB) return { ok: false, why: `mem total ${Math.round(totalGb)} GB, a type check needs a server above ${TSC_SMALL_HOST_GB} GB`, cap: 0, running };
  if (usedGb + cost > capGb) return { ok: false, why: `slots full: ${tscN} tsc ⊕ ${isoN} isolation ≈ ${Math.round(usedGb)} GB of ${Math.round(capGb)} GB`, cap, running };
  if (availGb < memFloorGb(kind, slots, hostKind)) return { ok: false, why: `mem available ${Math.round(availGb)} GB < ${cost} + ${reserveGb} reserve`, cap, running };
  return { ok: true, why: `slot ${running + 1}/${cap}`, cap, running };
}

export function slotVerdict(kind: LandCheckKind | 'ratchet' | 'gates', probeOut: string, slots: NonNullable<LandChecksPolicy['slots']>, hostKind: ReserveKind = 'permanent'): SlotVerdict {
  const p = parseSlotProbe(probeOut);
  if (!p) return { ok: false, why: 'slots unmeasured', cap: null, running: null };
  return slotVerdictFromParsed(kind, p, slots, hostKind);
}

/** Pure. The SLOT_PROBE answer (MemTotal kB · MemAvailable kB · tsc count · isolation count) · null = unreadable (fail closed). */
export function parseSlotProbe(probeOut: string): { totalGb: number; availGb: number; tscN: number; isoN: number } | null {
  const fields = probeOut.trim().split(/\s+/);
  const [total, avail, tscN, isoN] = fields.map(Number);
  if (fields.length !== 4 || fields.some(f => !/^\d+$/.test(f)) || !total || avail! > total || ![total, avail, tscN, isoN].every(Number.isSafeInteger)) return null;
  const gb = (kb: number) => kb / 1048576;
  return { totalGb: gb(total!), availGb: gb(avail!), tscN: tscN!, isoN: isoN! };
}

/** GUARDIAN-CAPACITY-KNOBS-IN-LEDGER: the host's ledger mem_reserve_gb overrides the YAML reserve for its host kind. */
export function hostSlots(slots: NonNullable<LandChecksPolicy['slots']>, f: KnobCarrier | null | undefined): NonNullable<LandChecksPolicy['slots']> {
  const r = knobOf(f, KNOB.memReserveGb);
  return r === null ? slots : { ...slots, memReserveGb: r, memReserveGateSpotGb: r };
}

/** The free RAM one more `kind` check needs on a host: slots.mem_gb[kind] ⊕ the host kind's reserve (the same YAML numbers slotVerdict uses). */
export const memFloorGb = (kind: LandCheckKind | 'ratchet' | 'gates', slots: NonNullable<LandChecksPolicy['slots']>, hostKind: ReserveKind = 'permanent'): number => (slots.memGb[kind] ?? slots.memGb.tsc) + reserveGbFor(slots, hostKind);

export interface TscMemoryOrder {
  /** `hosts` in their order, minus every host MEASURED short of the tsc floor (an unmeasured host keeps its place). */
  readonly ordered: string[];
  readonly short: { host: string; availGb: number }[];
  readonly floorGb: number;
}

/**
 * TSC-HOST-RANK-MEM (12-08): the capacity ranking reads load/cores only, so a host that can never free a tsc slot (minim5: 17–21 GB
 * available < 9 GB tsc ⊕ 16 GB reserve) was ranked first by its idle CPU and the pre-tsc spent 120–300 s there before rc=2 no-free-slot
 * (22 refusals in 3 h). Probe every candidate once with SLOT_PROBE (the same read the slot gate makes) and drop the ones measured below
 * the floor. A failed or unreadable probe keeps the host where it was — the slot gate still decides there (no new refusal from a probe).
 */
export async function orderByTscMemory(hosts: readonly string[], probe: (host: string) => Promise<{ status: number | null; stdout: string }>,
  slots: NonNullable<LandChecksPolicy['slots']>, kindOf: (host: string) => ReserveKind = () => 'permanent',
  knobs?: (host: string) => KnobCarrier | undefined): Promise<TscMemoryOrder> {
  const floorGb = memFloorGb('tsc', slots);
  const answers = await Promise.all(hosts.map(async (host) => {
    try { const r = await probe(host); return r.status === 0 ? parseSlotProbe(r.stdout) : null; } catch { return null; }
  }));
  const short: TscMemoryOrder['short'] = [];
  const ordered = hosts.filter((host, i) => {
    const p = answers[i];
    if (p && p.availGb < memFloorGb('tsc', hostSlots(slots, knobs?.(host)), kindOf(host))) { short.push({ host, availGb: Math.round(p.availGb * 10) / 10 }); return false; }
    return true;
  });
  return { ordered, short, floorGb };
}

/** `countedIds` = reservations of ours whose compiler is already inside the probe's tsc count (never «only a marker was written»). */
export type SlotProbeResult = { status: number | null; stdout: string; countedIds?: readonly string[]; markerAware?: boolean };
type SlotProbe = (host: string) => Promise<SlotProbeResult>;
let nextProbeSeq = 0;
let nextReservationId = 0;
// A marker left by another train process (or this one before a restart) must not read as ours.
const RESERVE_RUN = randomUUID().slice(0, 8);
const probeInvalidate = new WeakMap<SlotProbe, (host: string) => void>();
const probeStartedSeq = new WeakMap<SlotProbe, (host: string) => number | undefined>();
/** TSC-HOST-RANK-MEM: reuse one probe answer per host for `ttlSec` (slots.probe_cache_sec) · an in-flight read is shared too. */
export function cachedSlotProbe(probe: SlotProbe, ttlSec: number, now: () => number = Date.now): SlotProbe {
  const seen = new Map<string, { at: number; seq: number; answer: ReturnType<SlotProbe> }>();
  const wrapped: SlotProbe = (host) => {
    const hit = seen.get(host);
    if (hit && now() - hit.at < ttlSec * 1000) return hit.answer;
    const seq = ++nextProbeSeq;
    let raw: ReturnType<SlotProbe>;
    try {
      raw = probe(host);
    } catch (err) {
      return Promise.reject(err);
    }
    const answer = raw.catch((err) => {
      if (seen.get(host)?.seq === seq) seen.delete(host);
      throw err;
    });
    seen.set(host, { at: now(), seq, answer });
    return answer;
  };
  probeInvalidate.set(wrapped, (host) => seen.delete(host));
  probeStartedSeq.set(wrapped, (host) => seen.get(host)?.seq);
  return wrapped;
}

export interface TscSlotReserveOptions {
  probe: SlotProbe;
  slots: NonNullable<LandChecksPolicy['slots']>;
  hostKind?: (host: string) => ReserveKind;
  knobs?: (host: string) => KnobCarrier | undefined;
  now?: () => number;
}
export type TscSlotAcquisition =
  | { ok: true; host: string; id: string; release: () => void; confirmStarted: () => void }
  | { ok: false; reason: 'aborted' | 'timeout' | 'no-free-slot' | 'unmeasured' };
export interface TscSlotReserve {
  acquire(hosts: readonly string[], opts?: { signal?: AbortSignal; timeoutMs?: number }): Promise<TscSlotAcquisition>;
  inFlight(host: string): number;
}

/**
 * TRAIN-INDIVIDUAL-HOST-SLOT-RESERVE: while a cached probe answer is reused, subtract tsc slots this process
 * already dispatched to that host and that have not finished. Release on return, throw, or abort.
 */
export function createTscSlotReserve(opts: TscSlotReserveOptions): TscSlotReserve {
  const now = opts.now ?? Date.now;
  const pollMs = Math.max(1, (opts.slots.pollSec ?? 15) * 1000);
  const inFlight = new Map<string, { id: string; confirmedAtSeq?: number }[]>();
  const waiters = new Set<() => void>();
  const notify = () => {
    const list = [...waiters];
    waiters.clear();
    for (const wake of list) wake();
  };
  const reserve = (host: string): { id: string; release: () => void; confirmStarted: () => void } => {
    const entry: { id: string; confirmedAtSeq?: number } = { id: `tsc-slot-${RESERVE_RUN}-${++nextReservationId}` };
    let entries = inFlight.get(host);
    if (!entries) { entries = []; inFlight.set(host, entries); }
    entries.push(entry);
    let released = false;
    return {
      id: entry.id,
      confirmStarted: () => {
        if (!released && entry.confirmedAtSeq === undefined) entry.confirmedAtSeq = ++nextProbeSeq;
      },
      release: () => {
        if (released) return;
        released = true;
        const cur = inFlight.get(host);
        if (cur) {
          const idx = cur.indexOf(entry);
          if (idx >= 0) cur.splice(idx, 1);
          if (!cur.length) inFlight.delete(host);
        }
        notify();
      },
    };
  };
  // Our reservations on `host` that the probe's tsc count does not contain yet; they are added to it, so an outside tsc and a
  // reservation still on its way stay two jobs. With markers the probe names the counted ones. Without, a start confirmed before the
  // probe counts as contained, and `floor` keeps the total at least at the number of our confirmed jobs.
  const countReserved = (host: string, probeSeq: number, p: SlotProbeResult): { floor: number; notCounted: number } => {
    const entries = inFlight.get(host) ?? [];
    if (p.markerAware || p.countedIds) return { floor: 0, notCounted: entries.filter(e => !p.countedIds?.includes(e.id)).length };
    const confirmed = entries.filter(e => e.confirmedAtSeq !== undefined && e.confirmedAtSeq < probeSeq).length;
    return { floor: confirmed, notCounted: entries.length - confirmed };
  };
  const raceProbe = async (
    probePromise: ReturnType<SlotProbe>,
    signal?: AbortSignal,
    deadlineMs?: number,
  ): Promise<{ kind: 'probe'; value: Awaited<ReturnType<SlotProbe>> } | { kind: 'aborted' | 'timeout' }> => {
    if (signal?.aborted) return { kind: 'aborted' };
    const left = deadlineMs !== undefined ? deadlineMs - now() : undefined;
    if (left !== undefined && left <= 0) return { kind: 'timeout' };
    if (!signal && left === undefined) return { kind: 'probe', value: await probePromise };
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    const cancel = new Promise<{ kind: 'aborted' | 'timeout' }>((resolve) => {
      if (signal) {
        onAbort = () => resolve({ kind: 'aborted' });
        signal.addEventListener('abort', onAbort, { once: true });
      }
      if (left !== undefined) timer = setTimeout(() => resolve({ kind: 'timeout' }), left);
    });
    try {
      const winner = await Promise.race([
        probePromise.then(value => ({ kind: 'probe' as const, value })),
        cancel,
      ]);
      if (winner.kind !== 'probe') probePromise.catch(() => {});
      return winner;
    } finally {
      if (timer) clearTimeout(timer);
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
    }
  };
  const waitForRelease = (signal?: AbortSignal, deadlineMs?: number): Promise<'released' | 'poll' | 'aborted' | 'timeout'> =>
    new Promise((resolve) => {
      if (signal?.aborted) { resolve('aborted'); return; }
      const left = deadlineMs !== undefined ? deadlineMs - now() : undefined;
      if (left !== undefined && left <= 0) { resolve('timeout'); return; }
      let settled = false;
      const finish = (why: 'released' | 'poll' | 'aborted' | 'timeout') => {
        if (settled) return;
        settled = true;
        waiters.delete(onRelease);
        signal?.removeEventListener('abort', onAbort);
        if (timer) clearTimeout(timer);
        resolve(why);
      };
      const onRelease = () => finish('released');
      const onAbort = () => finish('aborted');
      waiters.add(onRelease);
      signal?.addEventListener('abort', onAbort, { once: true });
      const delay = left !== undefined ? Math.min(pollMs, left) : pollMs;
      const timer = setTimeout(() => {
        if (left !== undefined && (left <= pollMs || now() >= deadlineMs!)) finish('timeout');
        else finish('poll');
      }, delay);
    });

  return {
    inFlight: (host: string) => inFlight.get(host)?.length ?? 0,
    async acquire(hosts, acquireOpts) {
      if (!hosts.length) return { ok: false, reason: 'no-free-slot' };
      if (acquireOpts?.signal?.aborted) return { ok: false, reason: 'aborted' };
      const deadlineMs = acquireOpts?.timeoutMs !== undefined ? now() + acquireOpts.timeoutMs : undefined;
      for (;;) {
        let measured = 0;
        for (const host of hosts) {
          const fallbackSeq = ++nextProbeSeq;
          try {
            const probePromise = opts.probe(host);
            const probeSeq = probeStartedSeq.get(opts.probe)?.(host) ?? fallbackSeq;
            const raced = await raceProbe(probePromise, acquireOpts?.signal, deadlineMs);
            if (raced.kind !== 'probe') return { ok: false, reason: raced.kind };
            if (deadlineMs !== undefined && now() >= deadlineMs) return { ok: false, reason: 'timeout' };
            const p = raced.value;
            if (p.status !== 0) continue;
            const parsed = parseSlotProbe(p.stdout);
            if (!parsed) continue;
            measured++;
            const s = hostSlots(opts.slots, opts.knobs?.(host));
            const hk = opts.hostKind?.(host) ?? 'permanent';
            const { floor, notCounted } = countReserved(host, probeSeq, p);
            const effectiveTscN = Math.max(parsed.tscN, floor) + notCounted;
            const extraReserved = effectiveTscN - parsed.tscN;
            const verdict = slotVerdictFromParsed('tsc', {
              ...parsed,
              tscN: effectiveTscN,
              availGb: Math.max(0, parsed.availGb - extraReserved * s.memGb.tsc),
            }, s, hk);
            if (verdict.ok) return { ok: true, host, ...reserve(host) };
          } catch {
            continue;
          }
        }
        if (measured === 0) return { ok: false, reason: 'unmeasured' };
        if (deadlineMs === undefined && !hosts.some(h => (inFlight.get(h)?.length ?? 0) > 0)) return { ok: false, reason: 'no-free-slot' };
        const woken = await waitForRelease(acquireOpts?.signal, deadlineMs);
        if (woken === 'aborted' || woken === 'timeout') return { ok: false, reason: woken };
        if (woken === 'poll') {
          const invalidate = probeInvalidate.get(opts.probe);
          if (invalidate) for (const h of hosts) invalidate(h);
        }
      }
    },
  };
}

/** The train caps the check's own wait for a slot on a reserved host while another host is left (seconds · unset = the policy's wait). */
export const SLOT_WAIT_ENV = 'LAND_TSC_SLOT_WAIT_SEC';
export function slotWaitSec(env: Readonly<Record<string, string | undefined>>): number | undefined {
  const raw = env[SLOT_WAIT_ENV];
  return raw && /^[0-9]{1,4}$/.test(raw) ? Number(raw) : undefined;
}
export function withSlotWait(policy: LandChecksPolicy, env: Readonly<Record<string, string | undefined>>): LandChecksPolicy {
  const sec = slotWaitSec(env);
  return sec === undefined || !policy.slots ? policy : { ...policy, slots: { ...policy.slots, waitSec: Math.min(sec, policy.slots.waitSec ?? sec) } };
}

export function parseLandChecksPolicy(text: string): LandChecksPolicy {
  const doc = parseYaml(text) as Record<string, unknown> | null;
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('invalid schema');
  if (doc.schema !== 1) throw new Error('invalid schema');
  const positive = (value: unknown, key: string): number => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw new Error(`invalid ${key}`);
    return value;
  };
  const sshConnectTimeoutSec = positive(doc.ssh_connect_timeout_sec, 'ssh_connect_timeout_sec');
  const copyTimeoutSec = positive(doc.copy_timeout_sec, 'copy_timeout_sec');
  const timeout = doc.timeout_sec;
  if (!timeout || typeof timeout !== 'object' || Array.isArray(timeout)) throw new Error('invalid timeout_sec');
  const t = timeout as Record<string, unknown>;
  const timeoutSec = { tsc: positive(t.tsc, 'timeout_sec.tsc'), isolation: positive(t.isolation, 'timeout_sec.isolation') };
  const s = doc.slots;
  if (!s || typeof s !== 'object' || Array.isArray(s)) throw new Error('invalid slots');
  const sr = s as Record<string, unknown>;
  const mg = sr.mem_gb;
  if (!mg || typeof mg !== 'object' || Array.isArray(mg)) throw new Error('invalid slots.mem_gb');
  const m = mg as Record<string, unknown>;
  const optional = (value: unknown, key: string): number | undefined => value === undefined ? undefined : positive(value, key);
  const gateSpotReserve = optional(sr.mem_reserve_gate_spot_gb, 'slots.mem_reserve_gate_spot_gb');
  if (gateSpotReserve !== undefined && gateSpotReserve > positive(sr.mem_reserve_gb, 'slots.mem_reserve_gb')) throw new Error('invalid slots.mem_reserve_gate_spot_gb');
  const besideGb = optional(sr.beside_gb, 'slots.beside_gb'), besideCores = optional(sr.beside_cores_each, 'slots.beside_cores_each');
  if ((besideGb === undefined) !== (besideCores === undefined)) throw new Error('invalid slots.beside_gb: it goes with slots.beside_cores_each');
  const waitSec = optional(sr.wait_sec, 'slots.wait_sec'); const pollSec = optional(sr.poll_sec, 'slots.poll_sec');
  const probeCacheSec = optional(sr.probe_cache_sec, 'slots.probe_cache_sec');
  const limit = optional(sr.ratchet_per_host, 'slots.ratchet_per_host');
  const install = optional(sr.ratchet_install_sec, 'slots.ratchet_install_sec');
  const remote = doc.land_remote as Record<string, unknown> | undefined;
  const sourceDirs = remote?.source_dirs;
  if (!Array.isArray(sourceDirs) || !sourceDirs.length || sourceDirs.some(d => typeof d !== 'string' || !/^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/.test(d) || d.split('/').some((part: string) => part === '.' || part === '..'))) throw new Error('invalid land_remote.source_dirs');
  return { sourceDirs, sshConnectTimeoutSec, copyTimeoutSec, timeoutSec, slots: { memReserveGb: positive(sr.mem_reserve_gb, 'slots.mem_reserve_gb'), ...(sr.box_gb === undefined ? {} : { boxGb: Math.floor(positive(sr.box_gb, 'slots.box_gb')) }), ...(gateSpotReserve !== undefined ? { memReserveGateSpotGb: gateSpotReserve } : {}),
    ...(besideGb !== undefined && besideCores !== undefined ? { beside: { gb: besideGb, coresEach: besideCores } } : {}),
    ...(limit === undefined ? {} : { ratchetPerHost: Math.min(1, Math.ceil(limit)) }),
    ...(install === undefined ? {} : { ratchetInstallSec: Math.max(1, Math.min(Math.floor(install), timeoutSec.isolation)) }),
    memGb: { ...(m.gates === undefined ? {} : { gates: positive(m.gates, 'slots.mem_gb.gates') }), ...(m.ratchet === undefined ? {} : { ratchet: Math.max(1, positive(m.ratchet, 'slots.mem_gb.ratchet')) }),
      tsc: positive(m.tsc, 'slots.mem_gb.tsc'), isolation: positive(m.isolation, 'slots.mem_gb.isolation') },
    ...(waitSec !== undefined ? { waitSec } : {}), ...(pollSec !== undefined ? { pollSec } : {}), ...(probeCacheSec !== undefined ? { probeCacheSec } : {}) } };
}
/** CAPACITY-OPS-VALUES: slots.mem_reserve_gb · mem_reserve_gate_spot_gb = the YAML default with the ledger overlay. */
export function loadLandChecksPolicy(path = resolve(import.meta.dir, '../../graphs/policies/land-checks-remote.yaml'), opts: { stateRoot?: string } = {}): LandChecksPolicy {
  return parseLandChecksPolicy(stringifyYaml(withOpsValues('land-checks-remote.yaml', parseYaml(readFileSync(path, 'utf8')), opts)));
}

export function parseCheckOutput(kind: LandCheckKind, stdout: string): { status: CheckStatus; line: string; errors: string[] } {
  const prefix = kind === 'tsc' ? 'TSC_PREFLIGHT ' : 'ISOLATION_PREFLIGHT ';
  const errorPrefix = kind === 'tsc' ? 'TSC_ERR ' : 'ISO_ERR ';
  const lines = stdout.split(/\r?\n/);
  const line = lines.filter(s => s.startsWith(prefix)).at(-1) ?? '';
  const word = /(?:^|\s)result=(\S+)/.exec(line)?.[1];
  const status: CheckStatus = word === 'passed' || word === 'failed' || word === 'conflict' ? word : 'unmeasured';
  return { status, line, errors: lines.filter(s => s.startsWith(errorPrefix)) };
}

export function scriptPath(kind: LandCheckKind): string {
  return resolve(import.meta.dir, `../../scripts/land/${kind}-remote.sh`);
}

// Keep the synchronous RemoteIo contract, but wait for the remote bash to start before
// streaming the ratchet worker. The same local monotonic deadline bounds SSH and sets
// the worker's final argument. Remote SECONDS also charges delivery of the script.
const ratchetSsh = String.raw`
import signal, subprocess, sys, time

def expire(*_):
    raise TimeoutError

worker = sys.stdin.buffer.read()
deadline = time.monotonic() + int(sys.argv[1]) / 1000
with subprocess.Popen(sys.argv[2:], stdin=subprocess.PIPE, stdout=subprocess.PIPE) as ssh:
    signal.signal(signal.SIGALRM, expire)
    try:
        signal.setitimer(signal.ITIMER_REAL, max(0.001, deadline - time.monotonic()))
        ssh.stdin.write(b'SECONDS=0; echo RATCHET_READY\n')
        ssh.stdin.flush()
        for line in ssh.stdout:
            if line == b'RATCHET_READY\n':
                remaining = max(0, int(deadline - time.monotonic()))
                ssh.stdin.write(b'set -- "$@" %d\n' % remaining + worker)
                ssh.stdin.close()
                break
        for line in ssh.stdout:
            sys.stdout.buffer.write(line)
            sys.stdout.buffer.flush()
        sys.exit(ssh.wait())
    except TimeoutError:
        ssh.kill()
        sys.exit(124)
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
`;

// LAND-CHECK-KNOWS-TODAYS-MAIN. S: a bundle holds the commits of a pull request and stands on the commit before main. C: a spot reads main from a copy on
// its own disk that only HQ moves; where that is older the bundle does not open, and the check ended in 0 s «not measured» (12-24 06h: 16 of the 18 checks
// of the system, no landing). Q: how does every server open it? A: before the bundle goes, HQ asks the server for its main and sends the commits of main it
// lacks: the door and the limits of SPOT-STARTS-FROM-TODAYS-MAIN. A server that still cannot open it is asked and sent once more.
/** The server could not open the bundle for want of main: a reason to send main, not a result. */
const LACKS_MAIN = /\bresult=unmeasured reason=(?:main-missing|bundle-fetch-failed)/;

export function liveRemoteIo(policy: LandChecksPolicy, bundleNamespace = 'land-checks'): RemoteIo {
  const connect = `ConnectTimeout=${policy.sshConnectTimeoutSec}`, box = checkBox(policy.slots);
  let from: { tree: string; main: string } | undefined;
  return {
    createBundle(tree, pr, head, main) {
      from = { tree, main };
      const refs = [`refs/${bundleNamespace}/head-${pr}-${process.pid}`, `refs/${bundleNamespace}/main-${pr}-${process.pid}`];
      let dir: string | undefined;
      let success = false;
      const git = (args: string[]) => spawnSync('git', ['-C', tree, ...args], { encoding: 'utf8' });
      try {
        if (git(['update-ref', refs[0], head]).status !== 0 || git(['update-ref', refs[1], main]).status !== 0) return null;
        const base = git(['merge-base', head, main]);
        if (base.status !== 0 || !base.stdout.trim()) return null;
        dir = mkdtempSync(join(tmpdir(), 'land-check-'));
        const bundle = join(dir, 'check.bundle');
        // A land-train commit sits ON main (main is its first parent), so merge-base = main and `^main` would leave main itself out —
        // a host whose origin mirror lags then has neither (main-missing / bundle-fetch-failed · 12-04 07:4x). Cut one commit lower.
        const cut = base.stdout.trim() === main ? `${main}^` : base.stdout.trim();
        if (git(['bundle', 'create', bundle, ...refs, `^${cut}`]).status !== 0) return null;
        success = true;
        return bundle;
      } catch { return null; }
      finally {
        for (const ref of refs) git(['update-ref', '-d', ref]);
        if (!success && dir) rmSync(dir, { recursive: true, force: true });
      }
    },
    freshMain(host) {
      if (!from) return;
      const { tree, main } = from, say = (what: string) => console.error(`LAND_CHECK_MAIN host=${host} main=${main.slice(0, 12)} ${what}`);
      try {
        const { liveFreshMain } = require('../kit/fleet-conductor/fresh-main.js') as typeof import('../kit/fleet-conductor/fresh-main.js');
        const { loadFleetConductorPolicy } = require('../kit/fleet-conductor/graph-nodes.js') as typeof import('../kit/fleet-conductor/graph-nodes.js');
        const r = liveFreshMain(host, [], loadFleetConductorPolicy(), tree, main);
        if (r?.moved) say(`moved-from=${r.moved.from.slice(0, 12)} bytes=${r.moved.bytes}`); else if (r?.why) say(`behind=${r.why}`);
      } catch (error) { say(`behind=${String(error).split('\n')[0]!.slice(0, 200)}`); }
    },
    copy(host, local, remote, timeoutMs) {
      const result = spawnSync('scp', ['-q', '-o', 'BatchMode=yes', '-o', connect, local, `${host}:${remote}`], { timeout: timeoutMs });
      return (result.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT' ? 'timeout' : result.status === 0;
    },
    ssh(host, args, stdinFile, timeoutMs) {
      try {
        // OpenSSH joins command arguments into a remote shell command; quote each value at that boundary.
        const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
        const slotId = process.env.LAND_TSC_SLOT_ID;
        const waitSec = slotWaitSec(process.env);
        const slotEnv = [...(slotId && /^[a-z0-9-]+$/i.test(slotId) ? [quote(`LAND_TSC_SLOT_ID=${slotId}`)] : []),
          ...(waitSec === undefined ? [] : [quote(`${SLOT_WAIT_ENV}=${waitSec}`)])];
        const command = ['env', quote(`ELN_LAND_SRC_DIRS=${args[4] ?? ''}`), ...slotEnv, ...(box ? ['sh', '-c', quote(box.program), 'check-box', ...box.args] : []), 'bash', '-s', '--', ...args.slice(0, 4).map(quote), ...args.slice(5).map(quote)].join(' ');
        const sshArgs = ['-o', 'BatchMode=yes', '-o', connect, '-o', 'ServerAliveInterval=30', host, command];
        const script = readFileSync(stdinFile, 'utf8');
        // The checks that delete a whole checkout hand it to the one deleter of that server (scripts/land/discard.sh).
        const input = script.includes('discard ') ? `${readFileSync(join(import.meta.dir, '../../scripts/land/discard.sh'), 'utf8')}\n${script}` : script;
        const result = bundleNamespace === 'op-ratchet-preflight'
          ? spawnSync('python3', ['-c', ratchetSsh, String(timeoutMs), 'ssh', ...sshArgs], { input, encoding: 'utf8' })
          : spawnSync('ssh', sshArgs, { input, encoding: 'utf8', timeout: timeoutMs });
        return { status: (result.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT' ? 124 : result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
      } catch (error) { return { status: null, stdout: '', stderr: String(error) }; }
    },
    removeLocal(path) { rmSync(path, { force: true }); rmSync(resolve(path, '..'), { recursive: true, force: true }); },
    now: () => Date.now(),
    knobs: (() => { let lookup: ((host: string) => KnobCarrier | undefined) | null = null; return (host: string) => (lookup ??= liveKnobLookup())(host); })(),
    probe(host, timeoutMs) {
      const r = spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', connect, host, SLOT_PROBE], { encoding: 'utf8', timeout: timeoutMs });
      return { status: (r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT' ? 124 : r.status, stdout: r.stdout ?? '' };
    },
    hostKind: liveReserveKind(),
    sleep(ms) { Bun.sleepSync(ms); },
  };
}

export function runRemoteCheck(kind: LandCheckKind, input: { pr: string; head: string; main: string; tree: string; hosts: string[]; fast?: boolean; /** false = the fast gates without the type check */ types?: boolean }, io: RemoteIo, policy: LandChecksPolicy): LandCheckResult {
  const started = io.now();
  const tried: LandCheckResult['tried'] = [];
  const prefix = kind === 'tsc' ? 'TSC' : 'ISOLATION';
  const finish = (host: string, status: CheckStatus, line: string, errors: string[]): LandCheckResult => ({
    kind, host, status, rc: status === 'passed' ? 0 : status === 'failed' ? 1 : status === 'conflict' ? 3 : 2,
    line, errors, secs: Math.max(0, Math.round((io.now() - started) / 1000)), tried,
  });
  if (!input.hosts.length) return finish('', 'unmeasured', `${prefix}_PREFLIGHT result=unmeasured reason=no-hosts`, []);
  const bundle = io.createBundle(input.tree, input.pr, input.head, input.main);
  let last = finish('', 'unmeasured', `${prefix}_PREFLIGHT result=unmeasured reason=no-result`, []);
  // LAND-TSC-EMPTY-HOST (12-06): every host «skipped» ended the check in 1–2 s with host= and one reason for all (no-free-slot).
  //   · every reachable host measured FULL → wait `slots.wait_sec` re-probing every `slots.poll_sec` before no-free-slot;
  //   · a probe that answered but could not be read stays fail-closed (#42713: never merge on an unread probe) but says so —
  //     reason=slots-unmeasured is a probe/runner defect (code), not a busy host (12-06: stale seat checkout · pre-#42914 probe).
  const waitMs = (policy.slots?.waitSec ?? 0) * 1000; const pollMs = (policy.slots?.pollSec ?? 15) * 1000;
  const run = (host: string, again = false): boolean => {
    if (bundle !== null) io.freshMain?.(host);
    const remote = `/tmp/land-check-${kind}-${input.pr}-${input.head.slice(0, 12)}-${process.pid}.bundle`;
    const copyBudget = kind === 'tsc' ? Math.max(0, policy.timeoutSec.tsc * 1000 - (io.now() - started)) : policy.copyTimeoutSec * 1000;
    const copied = bundle !== null && copyBudget > 0 && io.copy(host, bundle, remote, Math.min(policy.copyTimeoutSec * 1000, copyBudget));
    const timeoutMs = kind === 'tsc' ? Math.max(0, policy.timeoutSec.tsc * 1000 - (io.now() - started)) : policy.timeoutSec[kind] * 1000;
    const result = timeoutMs > 0 && !(kind === 'tsc' && copied === 'timeout')
      ? io.ssh(host, [input.pr, input.head, input.main, copied === true ? remote : '-', (policy.sourceDirs ?? []).join(':'), ...(input.fast ? [input.types === false ? 'gates' : 'fast'] : [])], scriptPath(kind), timeoutMs)
      : { status: 124, stdout: '', stderr: '' };
    const parsed = parseCheckOutput(kind, result.stdout), over = overMemory(result.stderr);
    if (!again && !over && io.freshMain && LACKS_MAIN.test(parsed.line)) return run(host, true);
    if (over) parsed.status = 'unmeasured';
    if (input.fast && parsed.status === 'passed' && (result.status !== 0 || !parsed.line.includes(' fast=complete ')))
      parsed.status = 'unmeasured';
    const fail = over ? over : result.status === 255 ? 'ssh-255' : result.status === 124 ? 'timeout' : result.status === null ? 'process-terminated' : parsed.status === 'unmeasured' ? (parsed.line || 'no-result') : undefined;
    const status = result.status === 255 || result.status === 124 || result.status === null ? 'unmeasured' : parsed.status;
    tried.push(fail ? { host, status, why: fail } : { host, status });
    last = finish(host, status, over || result.status === null || result.status === 124 || result.status === 255
      ? `${prefix}_PREFLIGHT result=unmeasured reason=${fail}` : parsed.line, parsed.errors);
    return status !== 'unmeasured';
  };
  try {
    for (let round = 0; ; round++) {
      if (round > 0) tried.length = 0;   // the last round's probes are the answer, not every re-probe
      let ran = false; let full = 0;
      for (const host of input.hosts) {
        if (policy.slots && io.probe) {
          const p = io.probe(host, policy.sshConnectTimeoutSec * 3000);
          const v = p.status === 0 ? slotVerdict(input.fast && input.types === false ? 'gates' : kind, p.stdout, hostSlots(policy.slots, io.knobs?.(host)), io.hostKind?.(host)) : { ok: false, why: `probe exit ${p.status}`, cap: null };
          if (!v.ok) { if (v.cap !== null) full++; tried.push({ host, status: 'skipped', why: v.why }); continue; }
        }
        ran = true;
        if (run(host)) return last;
      }
      // every reachable host is full — wait for a slot (bounded) instead of failing the land in 2 s
      // (sleeps the remainder up to the deadline, then one last re-probe at the deadline)
      const left = started + waitMs - io.now();
      if (!ran && full > 0 && io.sleep && left > 0) { io.sleep(Math.min(pollMs, left)); continue; }
      break;
    }
    // every host refused a slot (RAM) for the whole wait — say so: the land retries next tick instead of piling onto a full host
    if (tried.length && tried.every(t => t.status === 'skipped')) {
      const waited = Math.max(0, Math.round((io.now() - started) / 1000));
      // only a host measured full is «no-free-slot» · an unread probe = the probe (runner code) is the defect · else unreachable
      const full = tried.some(t => t.why?.startsWith('slots full') || t.why?.startsWith('mem '));
      const reason = full ? 'no-free-slot' : tried.some(t => t.why === 'slots unmeasured') ? 'slots-unmeasured' : 'no-reachable-host';
      return finish('', 'unmeasured', `${prefix}_PREFLIGHT result=unmeasured reason=${reason}${waited ? ` waited=${waited}s` : ''}`, []);
    }
    return last;
  } finally { if (bundle !== null) io.removeLocal(bundle); }
}

// HQ-GIT-FETCH-OFFLOAD ②: the same (main, head) radius read rides the shared git-read cache.
const radiusDiff = memoizeGit((repo: string, args: readonly string[]) => {
  const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
});

/** The PR's own paths (`main...head`) in the land tree → the radius skip reason, or null (run the check). Any failure = null. */
export function radiusSkipForRange(repo: string, head: string, main: string): string | null {
  const r = radiusDiff(repo, ['diff', '--name-only', `${main}...${head}`]);
  if (r.status !== 0) return null;
  try { return radiusSkips(r.stdout.split('\n').filter(Boolean), loadTscRadiusPolicy().radius)?.reason ?? null; }
  catch { return null; }
}

/** The runner's own files that decide a land check. A land run from a seat checkout on an old branch ran the pre-#42914 probe
 *  (Linux-only) for hours on 12-06 while main had the fix — the land never said which code it ran. */
export const RUNNER_FILES = ['src/land-graph/land-checks-remote.ts', 'src/land-graph/land-check-hosts.ts', 'src/kit/resource-facts/capacity.ts',
  'graphs/policies/land-checks-remote.yaml', 'scripts/land/tsc-remote.sh', 'scripts/land/isolation-remote.sh', 'scripts/land/discard.sh'] as const;

/** Runner tree (this file's checkout) vs origin/main for RUNNER_FILES → the differing files ([] = same · null = cannot tell). */
export function runnerDrift(root = resolve(import.meta.dir, '../..')): string[] | null {
  const r = spawnSync('git', ['-C', root, 'diff', '--name-only', 'origin/main', '--', ...RUNNER_FILES], { encoding: 'utf8', timeout: 10_000 });
  return r.status === 0 ? r.stdout.split('\n').filter(Boolean) : null;
}

/** One line for the land output: the result plus why it is unmeasured (reason) — 12-06 the CLI dropped the reason (host= only). */
export function resultLine(kind: LandCheckKind, r: LandCheckResult, main: string, head: string, drift: string[] | null): string {
  const reason = r.status === 'unmeasured' ? /\breason=\S+(?:\s+waited=\S+)?/.exec(r.line)?.[0] ?? 'reason=no-result' : '';
  const src = /(?:^|\s)src=\S+/.exec(r.line)?.[0].trim() ?? '';
  const stale = drift?.length ? `runner=stale(${drift.map(f => f.split('/').at(-1)).join(',')})` : '';
  return [`${kind === 'tsc' ? 'TSC' : 'ISOLATION'}_PREFLIGHT result=${r.status} main=${main} head=${head} host=${r.host} secs=${r.secs}`, reason, src, stale].filter(Boolean).join(' ');
}

/** The routable tsc hosts ranked by the guardian's capacity facts (one line to stderr says the order and why). */
export function defaultHostsFor(_kind: LandCheckKind, log: (line: string) => void = (l) => console.error(l)): string[] {
  const ranking = liveCapacityRanking();
  log(formatRanking(ranking));
  return ranking.ordered;
}

// Placement and preflight must see the same registry-only facts, without synthetic default hosts.
export function readRatchetRegistry() {
  const world = readWorldActors();
  if (!world.actors) return { error: `resource-facts-read-failed (${world.warning})` } as const;
  const schema = loadHostTagSchema();
  const registry = resolveFacts({ actors: world.actors, ledger: null, policy: null, tagSchema: schema, hqHost: declaredHqHost(), reservations: liveReservations() });
  // The guardian writes the paid approval of a machine it bought in its own ledger, not on the registry row. Without it a healthy gate
  // machine was never offered while every other gate was overloaded (12-22 14:14-14:37 · 03350428 load 1.2 of 8). Approval only:
  // membership, tags and health still come from the registry.
  // MAIN-CHECK-SEES-EVERY-GATE: the same file holds the roles of most check machines. Only the registry rows were asked for roles, so main could go to
  // 4 of 26 gates; when those four were short of room it had none for 45 minutes (12-23 23:48). State and health still come from the registry.
  const known = new Map(resourceFacts().hosts.map(h => [h.host, h]));
  const facts = { ...registry, hosts: registry.hosts.map(h => {
    const k = known.get(h.host);
    return k ? { ...h, paidApproved: h.paidApproved || k.paidApproved, roles: [...new Set([...h.roles, ...k.roles])] } : h;
  }) };
  return { facts, schema } as const;
}

/** The ratchet worker already accepts a bundle over SSH and reports its own verdict and test diagnostics. */
function runRatchetPreflight(pr: string, head: string, main: string, repo: string, worker: string, requested?: string[]): number {
  const registry = readRatchetRegistry();
  if (!registry.facts) return refuse(registry.error);
  const { facts, schema } = registry;
  const allowed = ratchetGateHosts(facts.hosts, schema);
  if (!allowed.length) return refuse('no-gate-hosts');
  const hosts = ratchetGateHosts(facts.hosts, schema, requested ?? defaultHostsFor('tsc'));
  if (!hosts.length) return refuse('requested-hosts-not-allowed');
  const policy = loadLandChecksPolicy();
  return dispatchRatchet({ pr, head, main, repo, worker, hosts }, liveRemoteIo(policy, 'op-ratchet-preflight'), policy);
}

function refuse(reason: string): number {
  console.log(`RATCHET_PREFLIGHT result=unmeasured reason=${reason}`);
  return 2;
}

export function ratchetWallSec(root: string, budget: number): number {
  const doc = parseYaml(readFileSync(join(root, 'graphs/policies/pregate-light.yaml'), 'utf8'));
  const wall = doc?.ratchet?.timeout_sec;
  if (!Number.isSafeInteger(wall) || wall < 1) throw new Error('invalid ratchet.timeout_sec');
  return Math.min(wall, budget);
}

/** Train supplies capacity order. Recheck live RAM immediately before copying, then
 * acquire the exclusive lock on the worker (concurrent dispatchers can see identical probes). */
export function dispatchRatchet(input: { pr: string; head: string; main: string; repo: string; worker: string; hosts: string[] },
  io: RemoteIo, policy: LandChecksPolicy, policyRoot = resolve(import.meta.dir, '../..')): number {
  const { pr, head, main, repo, worker, hosts } = input;
  const slots = policy.slots;
  if (!slots?.ratchetPerHost || !slots.ratchetInstallSec || !io.probe) return refuse('missing-ratchet-slots');
  const wall = ratchetWallSec(policyRoot, policy.timeoutSec.isolation);
  const bundle = io.createBundle(repo, pr, head, main);
  if (!bundle) return refuse('bundle-create-failed');
  const deadline = io.now() + (slots.waitSec ?? 0) * 1000;
  try {
    let pending = hosts;
    let suiteTimeoutAttempts = 0;
    const triedTimeoutHosts = new Set<string>();
    while (pending.length) {
      const busy: string[] = [];
      for (const host of pending) {
        if (triedTimeoutHosts.has(host)) continue;
        const probe = io.probe(host, policy.sshConnectTimeoutSec * 3000);
        if (probe.status !== 0) continue;
        const v = slotVerdict('ratchet', probe.stdout, hostSlots(slots, io.knobs?.(host)), io.hostKind?.(host));
        if (!v.ok) {
          console.error(`RATCHET_SKIP host=${host} reason=${v.why}`);
          if (v.cap !== null) busy.push(host);
          continue;
        }
        const remote = `/tmp/op-ratchet-preflight-${pr}-${head.slice(0, 12)}-${process.pid}.bundle`;
        io.freshMain?.(host);
        if (io.copy(host, bundle, remote, policy.copyTimeoutSec * 1000) !== true) continue;
        const start = io.now();
        const timeoutMs = policy.timeoutSec.isolation * 1000;
        const args = [pr, head, main, remote, '', String(wall), String(slots.ratchetPerHost), String(slots.ratchetInstallSec),
          String(Math.floor(timeoutMs / 1000))];
        console.error(`RATCHET_START host=${host} at=${start}`);
        const last = (out: string) => out.split(/\r?\n/u).filter(l => l.startsWith('RATCHET_PREFLIGHT ')).at(-1);
        let result = io.ssh(host, args, worker, timeoutMs);
        if (io.freshMain && LACKS_MAIN.test(last(result.stdout) ?? '')) {
          io.freshMain(host);
          if (io.copy(host, bundle, remote, policy.copyTimeoutSec * 1000) === true) result = io.ssh(host, args, worker, timeoutMs);
        }
        const line = last(result.stdout);
        if (line === 'RATCHET_PREFLIGHT result=unmeasured reason=ratchet-slot-busy') {
          console.error(`RATCHET_BUSY host=${host}`);
          busy.push(host);
          continue;
        }
        if (result.stderr) console.error(result.stderr.trimEnd());
        console.log(result.stdout.trimEnd());
        const word = line?.match(/\bresult=(\S+)/u)?.[1];
        const measured = (result.status === 0 && word === 'passed') || (result.status === 1 && word === 'failed');
        console.error(`RATCHET_HOST host=${host} sec=${Math.round((io.now() - start) / 1000)} result=${measured ? word : 'unmeasured'} rc=${result.status ?? 2}`);
        if (measured) return result.status!;
        if (/reason=wall-timeout-\d+s\b/u.test(line ?? '')) {
          triedTimeoutHosts.add(host);
          if (++suiteTimeoutAttempts >= 2) return refuse('suite-timeout-after-rehost');
        }
      }
      const delay = Math.min(deadline - io.now(), (slots.pollSec ?? 0) * 1000);
      if (!busy.length || !io.sleep || delay <= 0) break;
      io.sleep(delay);
      pending = busy;
    }
    return refuse('all-gate-hosts-unmeasured');
  } finally { io.removeLocal(bundle); }
}

if (import.meta.main) {
  const usage = 'usage: bun src/land-graph/land-checks-remote.ts <tsc|isolation|ratchet> <pr> <head40> <main40> --repo <dir> [--hosts "h1 h2"] [--json | --worker <ratchet-worker.sh>]';
  const args = process.argv.slice(2);
  const [kind, pr, head, main] = args;
  let repo: string | undefined; let worker: string | undefined; let hosts: string[] | undefined; let json = false; let bad = false;
  for (let i = 4; i < args.length; i++) {
    if (args[i] === '--repo' && args[i + 1] && !repo) repo = args[++i];
    else if (args[i] === '--hosts' && args[i + 1] !== undefined && hosts === undefined) hosts = args[++i].trim().split(/\s+/).filter(Boolean);
    else if (args[i] === '--worker' && args[i + 1] && worker === undefined) worker = args[++i];
    else if (args[i] === '--json' && !json) json = true;
    else bad = true;
  }
  if (bad || (kind === 'ratchet' ? !worker || json : worker !== undefined) || (kind !== 'tsc' && kind !== 'isolation' && kind !== 'ratchet') || !/^\d+$/.test(pr ?? '') || !/^[a-f\d]{40}$/i.test(head ?? '') || !/^[a-f\d]{40}$/i.test(main ?? '') || !repo || hosts?.some(h => !/^[a-z\d_.@:-]+$/i.test(h) || h.startsWith('-'))) {
    console.error(usage); process.exitCode = 2;
  } else if (kind === 'ratchet') {
    try {
      const lane = [process.env.LAND_RATCHET_HOST, process.env.LAND_RATCHET_FALLBACK].filter((h): h is string => Boolean(h));
      process.exitCode = runRatchetPreflight(pr, head, main, repo, worker!, hosts ?? (lane.length ? lane : undefined));
    } catch (error) {
      console.error(`RATCHET_PREFLIGHT result=unmeasured reason=${String(error).replace(/\s+/gu, ' ')}`);
      process.exitCode = 2;
    }
  } else {
    try {
      const policy = withSlotWait(loadLandChecksPolicy(), process.env);
      // TSC-RADIUS: a change that can never alter the typecheck (docs · YAML · shell …) skips the host round trip entirely.
      const fast = kind === 'tsc' && process.env.LAND_TRAIN_FAST === '1';
      const skip = kind === 'tsc' && !fast ? radiusSkipForRange(repo, head, main) : null;
      if (skip) {
        console.log(`TSC_PREFLIGHT result=passed main=${main} head=${head} host=- secs=0 radius=skip reason=${skip}`);
        process.exitCode = 0;
      } else {
        const drift = runnerDrift();
        if (drift?.length) console.error(`LAND_CHECK_RUNNER_DRIFT tree=${resolve(import.meta.dir, '../..')} differs from origin/main: ${drift.join(' ')}`);
        const result = runRemoteCheck(kind, { pr, head, main, tree: repo, fast, types: process.env.LAND_TRAIN_TYPES !== '0', hosts: hosts ?? defaultHostsFor(kind) }, liveRemoteIo(policy), policy);
        console.error(`LAND_CHECK_TRIED ${result.tried.map(t => `${t.host}:${t.status}${t.why ? `:${t.why.replace(/\s+/g, '_')}` : ''}`).join(',') || '-'}`);
        if (json) console.log(JSON.stringify(result));
        else {
          for (const line of result.errors) console.log(line);
          console.log(resultLine(kind, result, main, head, drift));
        }
        process.exitCode = result.rc;
      }
    } catch (error) { console.error(String(error)); process.exitCode = 2; }
  }
}
