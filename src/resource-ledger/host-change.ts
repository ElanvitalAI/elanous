// HOST-CHANGE-RECORD (대표 12-06 18:0x «aws2 를 멈춘 기록이 수호자를 통해 원장에 남지 않았을 텐데 · 이런 기록을 업데이트하는 CLI» ·
// 18:1x «외부에서도 머신 변경사항을 기록하게끔» · 18:2x «저 경로를 통할 때에는 수호자도 해당 사실을 인지하게끔»).
//
// S: a machine changes in four ways nobody's ledger sees together — cloud-vm.sh (the meter row only), the spot door (meter ⊕ its
//    own fleet file), a person in the cloud console / gcloud / aws by hand (nothing), a local machine rebooted / enrolled / updated
//    (nothing). The registry (world `host`/`vm` rows) is what every placement route reads, and it did not learn any of them.
// C: 12-06 17:36 aws2 was stopped through cloud-vm.sh: the meter has the row, the registry still listed aws2 as a gate/hand host.
// Q: what is the one door a person, an agent or the reconcile writes a machine change through — from any machine — and how does
//    GUARDIAN know at once and move the world model so nobody places work on a stopped host?
// A: one `world-host-change` row in the registry's own ledger (lease ledger · not a new file) through `recordHostChange` —
//    `eln world host record` (alias `eln guardian vm record`) on the HQ, POST /v1/world/hosts/change (machine token) elsewhere with
//    a local queue while the HQ is out of reach. GUARDIAN's reaction (`reactToHostChanges`) runs right after the record (and on the
//    `host.changed` trigger as a backstop): one `world-host-cognition` row per change ⊕ the registry write graphs/policies/
//    host-registry.yaml `changes.react` names (stopped → health down: every route drops it · deleted/retired → retire · enrolled →
//    onboarding) ⊕ the cloud meter row when the meter lacks it. `reconcilePower` (inside GUARDIAN's 30-min reconcile, one census)
//    records what the clouds did that no row says (out-of-band · with the cloud audit principal) and carries cloud-vm.sh meter rows
//    in (door) — a second run finds nothing (the row it wrote is now the last known state).
// 세 얼굴: 관측 = `eln world host changes [--host h]` (change ⊕ cognition rows) ⊕ the reconcile report's `power` block / 판단 근거 =
//          the last change row vs the provider census vs the meter row · host-registry.yaml `changes:` / 수복과 인계 = the registry
//          write (placement follows) ⊕ the meter row ⊕ a failed write is a `failed` cognition row the reconcile verify reads.
import { execFile } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { hostRegistryPolicyPath, type HostTagSchema } from '../kit/resource-facts/host-tags.js';
import { seatStateRoot } from '../seat/seat-identity.js';
import type { HostRow, HostWrite, CloudInstance } from './host-registry.js';
import {
  HOST_CHANGES, HOST_CHANGE_ORIGINS, HOST_CHANGE_ROUTE, type HostChange, type HostChangeOrigin, type WorldHostChangeEvent, type WorldHostCognitionEvent,
} from './world-ledger-events.js';

export { HOST_CHANGES, HOST_CHANGE_ORIGINS, HOST_CHANGE_ROUTE, type HostChange, type HostChangeOrigin };
export type PowerChange = Extract<HostChange, 'started' | 'stopped' | 'deleted'>;
const POWER: readonly PowerChange[] = ['started', 'stopped', 'deleted'];
export const isHostChange = (v: unknown): v is HostChange => typeof v === 'string' && (HOST_CHANGES as readonly string[]).includes(v);
const isPower = (v: unknown): v is PowerChange => typeof v === 'string' && (POWER as readonly string[]).includes(v);

// ── policy (graphs/policies/host-registry.yaml changes:) ──
export type ReactRule = { health: string } | { op: 'add' | 'retire' } | { check: 'leases' } | { none: true };
export interface ChangePolicy {
  readonly providerState: Readonly<Record<string, PowerChange>>;
  readonly providerOverrides: Readonly<Record<string, Readonly<Record<string, PowerChange>>>>;
  readonly react: Readonly<Record<HostChange, ReactRule>>;
  readonly meterPath: string;
  readonly meterLookbackDays: number;
  readonly auditLookbackH: number;
  readonly startSettleMin: number;
  readonly sameReportWindowMin: number;
  readonly wakeTopic: string;
}

const rec = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null);
const posNum = (v: unknown, k: string): number => { if (typeof v !== 'number' || !(v > 0)) throw new Error(`host-registry policy: changes.${k} must be a number > 0`); return v; };
const nonEmpty = (v: unknown, k: string): string => { if (typeof v !== 'string' || !v.trim()) throw new Error(`host-registry policy: changes.${k} must be a string`); return v.trim(); };
const powerMap = (v: unknown, k: string): Record<string, PowerChange> => {
  const r = rec(v); if (!r) throw new Error(`host-registry policy: changes.${k} must be a map`);
  return Object.fromEntries(Object.entries(r).map(([s, c]) => { if (!isPower(c)) throw new Error(`host-registry policy: changes.${k}.${s} must be started|stopped|deleted`); return [s.toLowerCase(), c]; }));
};

/** Pure: the `changes:` block of host-registry.yaml. Throws on a missing / malformed block (no code default · one source). */
export function parseChangePolicy(yamlText: string): ChangePolicy {
  const c = rec(rec(parseYaml(yamlText))?.changes);
  if (!c) throw new Error('host-registry policy: changes: block missing');
  const reactRaw = rec(c.react); if (!reactRaw) throw new Error('host-registry policy: changes.react must be a map');
  const react = {} as Record<HostChange, ReactRule>;
  for (const ch of HOST_CHANGES) {
    const r = rec(reactRaw[ch]); if (!r) throw new Error(`host-registry policy: changes.react.${ch} missing`);
    if (typeof r.health === 'string') react[ch] = { health: r.health };
    else if (r.op === 'add' || r.op === 'retire') react[ch] = { op: r.op };
    else if (r.check === 'leases') react[ch] = { check: 'leases' };
    else if (r.none === true) react[ch] = { none: true };
    else throw new Error(`host-registry policy: changes.react.${ch} must be { health } | { op: add|retire } | { check: leases } | { none: true }`);
  }
  const ov = rec(c.provider_overrides) ?? {};
  return {
    providerState: powerMap(c.provider_state, 'provider_state'),
    providerOverrides: Object.fromEntries(Object.entries(ov).map(([p, m]) => [p, powerMap(m, `provider_overrides.${p}`)])),
    react,
    meterPath: nonEmpty(c.meter_path, 'meter_path'),
    meterLookbackDays: posNum(c.meter_lookback_days, 'meter_lookback_days'),
    auditLookbackH: posNum(c.audit_lookback_h, 'audit_lookback_h'),
    startSettleMin: posNum(c.start_settle_min, 'start_settle_min'),
    sameReportWindowMin: posNum(c.same_report_window_min, 'same_report_window_min'),
    wakeTopic: nonEmpty(c.wake_topic, 'wake_topic'),
  };
}
export function loadChangePolicy(path = hostRegistryPolicyPath()): ChangePolicy { return parseChangePolicy(readFileSync(path, 'utf8')); }

/** `{seatState}` in the meter path → the seat-state root (ELANOUS_SEAT_STATE ⊕ src/seat/seat-identity.ts seatStateRoot). */
export function meterPathOf(policy: ChangePolicy, env: Readonly<Record<string, string | undefined>> = process.env): string {
  return policy.meterPath.replace('{seatState}', env.ELANOUS_SEAT_STATE?.trim() || seatStateRoot());
}

/** Pure: the power change a provider instance state means · null = a state the policy does not name (judged nowhere). */
export function powerOfState(policy: ChangePolicy, provider: string, state: string): PowerChange | null {
  const s = state.toLowerCase();
  return policy.providerOverrides[provider]?.[s] ?? policy.providerState[s] ?? null;
}

// ── record ──
export interface HostChangeInput {
  readonly host: string;
  readonly change: HostChange;
  readonly reason: string;
  /** who made the change (claude-op · res-graph · crown · a seat) — defaults to `by` */
  readonly source?: string;
  /** who writes the row (seat · `machine:<m>` for a remote record · loop:guardian for the reconcile) */
  readonly by: string;
  readonly origin?: HostChangeOrigin;
  /** when the change happened (ISO) — default: now */
  readonly observedAt?: string;
  readonly provider?: string;
  readonly instanceId?: string;
  readonly actor?: string;
  readonly actorAt?: string;
  /** dedupe identity (a queued remote record carries the one it was made with) */
  readonly key?: string;
}
export interface HostChangePlan { readonly result: 'recorded' | 'noop' | 'refused'; readonly why: string; readonly event: WorldHostChangeEvent | null }

const HOST_NAME = /^[a-z0-9][a-z0-9._-]{0,62}$/iu;
type AnyEvent = { event: string };
const changeRows = (events: readonly AnyEvent[]): WorldHostChangeEvent[] => events.filter((e): e is WorldHostChangeEvent => e.event === 'world-host-change');
const cognitionRows = (events: readonly AnyEvent[]): WorldHostCognitionEvent[] => events.filter((e): e is WorldHostCognitionEvent => e.event === 'world-host-cognition');
const whenOf = (e: Pick<WorldHostChangeEvent, 'at' | 'observedAt'>): number => Date.parse(e.observedAt ?? e.at);

/** Pure: the row a record writes, or why none. */
export function planHostChange(events: readonly AnyEvent[], input: HostChangeInput, now: Date, policy: Pick<ChangePolicy, 'sameReportWindowMin'>): HostChangePlan {
  const no = (result: 'noop' | 'refused', why: string): HostChangePlan => ({ result, why, event: null });
  const host = input.host.trim();
  if (!HOST_NAME.test(host)) return no('refused', `bad host name «${input.host}»`);
  if (!isHostChange(input.change)) return no('refused', `unknown change «${String(input.change)}» (allowed: ${HOST_CHANGES.join(' · ')})`);
  if (!input.reason?.trim()) return no('refused', 'a reason is required');
  if (!input.by?.trim()) return no('refused', 'a writer (by) is required');
  if (input.observedAt !== undefined && !Number.isFinite(Date.parse(input.observedAt))) return no('refused', `--at «${input.observedAt}» is not a timestamp`);
  if (input.observedAt !== undefined && Date.parse(input.observedAt) > now.getTime() + 5 * 60_000) return no('refused', `--at ${input.observedAt} is in the future`);
  const origin = input.origin ?? 'reported';
  const observedAt = new Date(input.observedAt ? Date.parse(input.observedAt) : now.getTime()).toISOString();
  const key = input.key?.trim() || `${host}|${input.change}|${origin}|${observedAt}`;
  const rows = changeRows(events);
  if (rows.some(r => r.key === key)) return no('noop', `${host} ${input.change} already recorded (key ${key})`);
  // A person saying the same thing twice (or two agents reporting one stop) is one change.
  const last = rows.filter(r => r.host === host).sort((a, b) => whenOf(a) - whenOf(b)).at(-1);
  if (origin === 'reported' && last && last.change === input.change && Math.abs(whenOf(last) - Date.parse(observedAt)) <= policy.sameReportWindowMin * 60_000) {
    return no('noop', `${host} ${input.change} already recorded at ${last.observedAt ?? last.at} by ${last.source} (${last.origin})`);
  }
  const event: WorldHostChangeEvent = {
    event: 'world-host-change', at: now.toISOString(), by: input.by.trim(), host, change: input.change, reason: input.reason.trim().slice(0, 1000),
    source: (input.source?.trim() || input.by.trim()).slice(0, 200), origin, key, observedAt,
    ...(input.provider ? { provider: input.provider } : {}), ...(input.instanceId ? { instanceId: input.instanceId } : {}),
    ...(input.actor ? { actor: input.actor.slice(0, 300) } : {}), ...(input.actorAt ? { actorAt: input.actorAt } : {}),
  };
  return { result: 'recorded', why: `${host} ${input.change} (${origin} · ${event.source}) at ${observedAt}`, event };
}

export interface ChangeDeps { readonly ledgerPath?: string; readonly now?: Date; readonly policy?: ChangePolicy }

/** Live: one record under the ledger lock (read · plan · append) — the one writing door. */
export function recordHostChange(input: HostChangeInput, deps: ChangeDeps = {}): HostChangePlan {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const r = require('./resource-ledger.js') as typeof import('./resource-ledger.js');
  const now = deps.now ?? new Date();
  const policy = deps.policy ?? loadChangePolicy();
  let plan: HostChangePlan | null = null;
  r.recordWorldEventsWith(deps.ledgerPath ?? r.resourceLedgerPath(), events => {
    plan = planHostChange(events, input, now, policy);
    return plan.event ? [plan.event] : [];
  });
  if (!plan) throw new Error('host change: the ledger lock was refused (test-to-production guard?)');
  const done: HostChangePlan = plan;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    (require('../debug/log.js') as typeof import('../debug/log.js')).debug.log('host-change', done.result, { host: input.host, change: input.change, origin: input.origin ?? 'reported', by: input.by, why: done.why }, { level: done.result === 'refused' ? 'warn' : 'info' });
  } catch { /* observation never breaks a record */ }
  return done;
}

/** Pure: the newest power row of a host (started · stopped · deleted) by when it happened. */
export function lastPower(events: readonly AnyEvent[], host: string): WorldHostChangeEvent | null {
  return changeRows(events).filter(r => r.host === host && isPower(r.change)).sort((a, b) => whenOf(a) - whenOf(b) || Date.parse(a.at) - Date.parse(b.at)).at(-1) ?? null;
}

/** Pure: is a deletion of this host in the ledger that was WRITTEN at or after `since` (the time of what is taken as known), with no
 *  start after it? The deletion counts by the time its row was written, not by the time it says the thing happened. A start brings
 *  the machine back only when it was written after the deletion AND happened after it: a start that is merely reported late (it
 *  happened before the machine was deleted) does not. */
export function writtenGoneSince(events: readonly AnyEvent[], host: string, since: string): boolean {
  const rows = changeRows(events).filter(r => r.host === host && isPower(r.change));
  const gone = rows.filter(r => r.change === 'deleted').sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).at(-1);
  if (!gone || Date.parse(gone.at) < Date.parse(since)) return false;
  return !rows.some(r => r.change === 'started' && Date.parse(r.at) > Date.parse(gone.at) && whenOf(r) > whenOf(gone));
}

/** Pure: change rows newest first (and the cognition rows each received) — what `eln world host changes` prints. */
export function changeLog(events: readonly AnyEvent[], host?: string, limit = 30): Array<{ change: WorldHostChangeEvent; cognition: WorldHostCognitionEvent[] }> {
  const cog = cognitionRows(events);
  return changeRows(events).filter(r => !host || r.host === host).reverse().slice(0, limit)
    .map(change => ({ change, cognition: cog.filter(c => c.changeKey === change.key) }));
}

// ── the cloud meter (money ledger) ──
export interface MeterRow { ts: string; host: string; provider?: string; instanceId?: string; instanceType?: string; action: string; result: string; source?: string; reason?: string; market?: string; hourlyUsd?: number | null; note?: string }

/** Pure: the last confirmed start/stop row per host inside the lookback window. */
export function meterLast(meterText: string, now: Date, lookbackDays: number): Map<string, MeterRow> {
  const out = new Map<string, MeterRow>();
  const since = now.getTime() - lookbackDays * 86_400_000;
  for (const l of meterText.split('\n')) {
    if (!l.trim()) continue;
    try {
      const r = JSON.parse(l) as MeterRow;
      if (!r.host || r.result !== 'confirmed' || (r.action !== 'start' && r.action !== 'stop')) continue;
      const t = Date.parse(r.ts); if (!Number.isFinite(t) || t < since) continue;
      const prev = out.get(r.host);
      if (!prev || Date.parse(prev.ts) <= t) out.set(r.host, r);
    } catch { /* a torn line */ }
  }
  return out;
}
/** Pure: what a meter row says about power (a spot stop terminates the instance). */
export const meterPower = (m: MeterRow): PowerChange => (m.action === 'start' ? 'started' : m.market === 'spot' ? 'deleted' : 'stopped');

// ── reconcile: provider census vs the last known state ──
export interface PowerSubject {
  readonly host: string;
  readonly provider: string;
  /** instance names that are this host (cloud-name tag · host · prefix+host) */
  readonly names: readonly string[];
  readonly instanceId?: string;
  readonly registered: boolean;
}
export interface PowerDrift {
  readonly host: string; readonly provider: string; readonly observed: PowerChange;
  readonly known: { change: PowerChange; at: string; from: 'world' | 'meter' } | null;
  readonly origin: Exclude<HostChangeOrigin, 'reported'>; readonly instance: CloudInstance | null;
  readonly input: Omit<HostChangeInput, 'by'>;
}

/** Pure: the subjects a census is judged for — registry rows with a cloud tag (active ⊕ retired) ⊕ hosts the meter knows (window). */
export function powerSubjects(input: {
  rows: ReadonlyArray<{ host: string; tags?: readonly string[] }>; meter: ReadonlyMap<string, MeterRow>; schema: Pick<HostTagSchema, 'reconcile'>;
}): PowerSubject[] {
  const out = new Map<string, PowerSubject>();
  for (const h of input.rows) {
    const provider = (h.tags ?? []).find(t => t.startsWith('cloud:'))?.slice(6);
    if (!provider || !input.schema.reconcile.providers.includes(provider)) continue;
    const cloudName = (h.tags ?? []).find(t => t.startsWith('cloud-name:'))?.slice(11);
    const names = [...new Set([...(cloudName ? [cloudName] : []), h.host, ...input.schema.reconcile.namePrefixes.map(p => `${p}${h.host}`)])];
    out.set(h.host, { host: h.host, provider, names, ...(input.meter.get(h.host)?.instanceId ? { instanceId: input.meter.get(h.host)!.instanceId! } : {}), registered: true });
  }
  for (const [host, m] of input.meter) {
    if (out.has(host) || !m.provider || !input.schema.reconcile.providers.includes(m.provider)) continue;
    out.set(host, { host, provider: m.provider, names: [...new Set([host, ...(m.provider === 'gcp' && m.instanceId ? [m.instanceId] : [])])], ...(m.instanceId ? { instanceId: m.instanceId } : {}),
      registered: input.rows.some(r => r.host === host) });
  }
  return [...out.values()].filter(s => !input.schema.reconcile.ignoreNames.some(n => s.names.includes(n)));
}

const RANK: Readonly<Record<PowerChange, number>> = { started: 0, stopped: 1, deleted: 2 };

/** Pure: per subject of a measured provider, the row the reconcile records (none when the last known state already says it). */
export function detectPowerDrift(input: {
  subjects: readonly PowerSubject[]; instances: readonly CloudInstance[]; measured: readonly string[];
  events: readonly AnyEvent[]; meter: ReadonlyMap<string, MeterRow>; policy: ChangePolicy; now?: Date;
}): PowerDrift[] {
  const out: PowerDrift[] = [];
  for (const s of input.subjects) {
    if (!input.measured.includes(s.provider)) continue;
    const matches = input.instances.filter(i => i.provider === s.provider && ((s.instanceId && i.id === s.instanceId) || s.names.includes(i.name)))
      .map(i => ({ i, p: powerOfState(input.policy, i.provider, i.state) }));
    if (matches.some(m => m.p === null)) continue; // a state the policy does not name — judge nothing for this host
    // a name reused by a new instance: the live one is the host
    const best = matches.sort((a, b) => RANK[a.p!] - RANK[b.p!])[0] ?? null;
    const observed: PowerChange = best ? best.p! : 'deleted';
    const world = lastPower(input.events, s.host);
    const m = input.meter.get(s.host);
    const known = world && (!m || whenOf(world) >= Date.parse(m.ts))
      ? { change: world.change as PowerChange, at: world.observedAt ?? world.at, from: 'world' as const }
      : m ? { change: meterPower(m), at: m.ts, from: 'meter' as const } : null;
    const inst = best?.i ?? null;
    const common = { host: s.host, change: observed, provider: s.provider, ...(inst ? { instanceId: inst.id } : s.instanceId ? { instanceId: s.instanceId } : {}) };
    if (known && known.change === observed) {
      if (known.from === 'meter' && world?.change !== observed && m) {
        out.push({ host: s.host, provider: s.provider, observed, known, origin: 'door', instance: inst,
          input: { ...common, origin: 'door', source: m.source || 'cloud-meter', reason: m.reason || `meter ${m.action} confirmed`, observedAt: new Date(Date.parse(m.ts)).toISOString(), key: `${s.host}|${observed}|door|${m.ts}` } });
      }
      continue;
    }
    // The list of machines is asked for before the records are read, so a machine started meanwhile is not on it (12-23: a spot was taken out of
    // the registry 2 min after its launch, and its preparation was thrown away). A start this young is judged on the next pass.
    if (!best && known?.change === 'started' && (input.now ?? new Date()).getTime() - Date.parse(known.at) < input.policy.startSettleMin * 60_000) continue;
    if (!known) {
      if (observed === 'deleted' && !s.registered) continue;
      out.push({ host: s.host, provider: s.provider, observed, known: null, origin: 'baseline', instance: inst,
        input: { ...common, origin: 'baseline', source: 'loop:guardian', reason: `reconcile: first observation — ${inst ? `${inst.name} ${inst.state}` : 'no instance'} in ${s.provider}`, key: `${s.host}|${observed}|baseline` } });
      continue;
    }
    // A-DELETION-WRITTEN-DOWN-IS-KNOWN (12-31: three machines the clouds had deleted were found «deleted, but the last record says
    // stopped» at every round for up to eight days, 287 rounds in a row, and each time answered «already recorded»). The deletion
    // was in the ledger, but under the time the cloud's own audit gave it, which is older than the record it contradicts; so the
    // «newest by when it happened» stayed the older state. A deletion that was written down after what is known is the last word,
    // until a start is recorded after it.
    if (observed === 'deleted' && writtenGoneSince(input.events, s.host, known.at)) continue;
    out.push({ host: s.host, provider: s.provider, observed, known, origin: 'out-of-band', instance: inst,
      input: { ...common, origin: 'out-of-band', source: 'out-of-band', reason: `reconcile: ${inst ? `${inst.name} is ${inst.state}` : 'no instance'} in ${s.provider} but the last record says ${known.change} (${known.from} ${known.at})`, key: `${s.host}|${observed}|oob|${known.at}` } });
  }
  return out;
}

// ── cloud audit: who made an out-of-band change (read-only · best effort · only on drift) ──
export type Run = (command: string, args: string[]) => Promise<{ status: number; stdout: string }>;
const runCommand: Run = (command, args) => new Promise(resolve => {
  execFile(command, args, { encoding: 'utf8', timeout: 25_000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => resolve({ status: error ? 1 : 0, stdout: stdout ?? '' }));
});
const AWS_EVENTS: Readonly<Record<PowerChange, readonly string[]>> = { started: ['StartInstances', 'RunInstances'], stopped: ['StopInstances'], deleted: ['TerminateInstances'] };
const GCP_METHODS: Readonly<Record<PowerChange, RegExp>> = { started: /\.(start|insert|resume)$/u, stopped: /\.(stop|suspend)$/u, deleted: /\.delete$/u };

/** Pure: the newest matching audit entry of CloudTrail `lookup-events` JSON → principal · time. */
export function parseAwsAudit(json: string, change: PowerChange): { actor: string; at: string } | null {
  try {
    const ev = ((JSON.parse(json) as { Events?: Array<{ EventName?: string; EventTime?: string | number; Username?: string; CloudTrailEvent?: string }> }).Events ?? [])
      .filter(e => e.EventName && AWS_EVENTS[change].includes(e.EventName));
    const e = ev.sort((a, b) => Date.parse(String(b.EventTime)) - Date.parse(String(a.EventTime)))[0];
    if (!e) return null;
    let actor = e.Username ?? '';
    try { const ct = JSON.parse(e.CloudTrailEvent ?? '{}') as { userIdentity?: { arn?: string } }; actor = actor || ct.userIdentity?.arn || ''; } catch { /* keep Username */ }
    const t = typeof e.EventTime === 'number' ? new Date(e.EventTime * 1000) : new Date(String(e.EventTime));
    return actor && Number.isFinite(t.getTime()) ? { actor, at: t.toISOString() } : null;
  } catch { return null; }
}
/** Pure: the newest matching entry of `gcloud logging read --format=json` → principal · time. */
export function parseGcpAudit(json: string, change: PowerChange): { actor: string; at: string } | null {
  try {
    const rows = (JSON.parse(json) as Array<{ timestamp?: string; protoPayload?: { methodName?: string; authenticationInfo?: { principalEmail?: string } } }>)
      .filter(r => r.protoPayload?.methodName && GCP_METHODS[change].test(r.protoPayload.methodName) && r.protoPayload.authenticationInfo?.principalEmail && r.timestamp)
      .sort((a, b) => Date.parse(b.timestamp!) - Date.parse(a.timestamp!));
    const r = rows[0];
    return r ? { actor: r.protoPayload!.authenticationInfo!.principalEmail!, at: new Date(Date.parse(r.timestamp!)).toISOString() } : null;
  } catch { return null; }
}
/** Live: the cloud audit principal of one out-of-band change (null = not found / no read access). */
export async function cloudAuditWho(d: PowerDrift, policy: ChangePolicy, now: Date, run: Run = runCommand): Promise<{ actor: string; at: string } | null> {
  const since = new Date(now.getTime() - policy.auditLookbackH * 3_600_000).toISOString();
  try {
    if (d.provider === 'aws' && d.input.instanceId) {
      const r = await run('aws', ['cloudtrail', 'lookup-events', '--no-cli-pager', '--output', 'json', '--start-time', since, '--max-results', '20',
        '--lookup-attributes', `AttributeKey=ResourceName,AttributeValue=${d.input.instanceId}`]);
      return r.status === 0 ? parseAwsAudit(r.stdout, d.observed) : null;
    }
    if (d.provider === 'gcp') {
      const name = d.instance?.name ?? d.input.instanceId ?? d.host;
      const r = await run('gcloud', ['logging', 'read', `protoPayload.resourceName:"instances/${name}" AND logName:"cloudaudit.googleapis.com%2Factivity" AND timestamp>="${since}"`, '--limit', '20', '--format=json']);
      return r.status === 0 ? parseGcpAudit(r.stdout, d.observed) : null;
    }
  } catch { /* best effort */ }
  return null;
}

// ── GUARDIAN's reaction (cognition ⊕ registry write ⊕ meter row) ──
export interface ReactContext {
  readonly row: HostRow | null;
  /** active leases on the host (ids · consumers) */
  readonly leases: readonly string[];
  readonly meter: MeterRow | null;
}
export interface ReactionPlan {
  readonly cognition: string;
  readonly action: string;
  readonly write: Omit<HostWrite, 'by'> | null;
  /** the meter row to append (money) · null = the meter already says it / not a cloud host */
  readonly meter: MeterRow | null;
  readonly result: 'acted' | 'no-action';
}

/** Pure: what GUARDIAN understands from one change and what it does (host-registry.yaml changes.react). */
export function planReaction(c: WorldHostChangeEvent, ctx: ReactContext, policy: ChangePolicy): ReactionPlan {
  const rule = policy.react[c.change];
  const who = `${c.source}${c.actor ? ` · audit ${c.actor}` : ''}`;
  const reason = `${c.change} (${c.origin} · ${who}): ${c.reason}`.slice(0, 900);
  const row = ctx.row; const active = !!row?.registered && row.state === 'active';
  const rate = ctx.meter?.hourlyUsd ?? null;
  const leases = ctx.leases.length ? ` · active leases ${ctx.leases.length} (${ctx.leases.slice(0, 4).join(', ')}${ctx.leases.length > 4 ? ' …' : ''})` : '';
  let write: Omit<HostWrite, 'by'> | null = null; let action: string; let cognition: string;
  if ('health' in rule) {
    const lifting = rule.health === 'ready';
    if (!active) { cognition = `${c.host} ${c.change} (${who}) — ${row?.registered ? `registry row is ${row.state}` : 'not in the registry'}`; action = 'no registry write: no active row to move'; }
    else if (lifting && row!.health !== 'down') { cognition = `${c.host} ${c.change} (${who}) — no registry exclusion to lift`; action = 'no registry write: the pulse\'s route health decides placement'; }
    else if (row!.health === rule.health) { cognition = `${c.host} ${c.change} (${who}) — registry health already ${rule.health}`; action = 'no registry write: already so'; }
    else {
      write = { op: 'set', host: c.host, health: rule.health, reason };
      cognition = lifting ? `${c.host} ${c.change} (${who}) → back in the placement routes once the pulse sees it healthy`
        : `${c.host} ${c.change} (${who}) → out of every placement route${rate ? ` · run rate −$${rate}/h` : ''}${leases}`;
      action = `registry health ${row!.health ?? '-'} → ${rule.health}`;
    }
  } else if ('op' in rule) {
    if (rule.op === 'retire') {
      if (active) { write = { op: 'retire', host: c.host, reason }; cognition = `${c.host} ${c.change} (${who}) → leaves every consumer${leases}`; action = 'registry retire'; }
      else { cognition = `${c.host} ${c.change} (${who}) — ${row?.registered ? `already ${row.state}` : 'not in the registry'}`; action = 'no registry write: nothing active to retire'; }
    } else if (!row?.registered) { write = { op: 'add', host: c.host, kind: 'host', reason }; cognition = `${c.host} enrolled (${who}) → registry onboarding · a placement candidate only after the onboard door proves one real job`; action = 'registry add (onboarding)'; }
    else if (row.state !== 'active') { write = { op: 'restore', host: c.host, reason }; cognition = `${c.host} enrolled again (${who}) → onboarding until the onboard door proves one real job`; action = `registry restore (${row.state} → active · onboarding)`; }
    else { cognition = `${c.host} enrolled (${who}) — already active (health ${row.health ?? '-'})`; action = 'no registry write: already enrolled'; }
  } else if ('check' in rule) {
    cognition = `${c.host} ${c.change} (${who})${leases || ' · no active lease on it'}`;
    action = ctx.leases.length ? `checked ${ctx.leases.length} lease(s): each lease's own heartbeat/expiry reaps it if its work died · the next pulse re-probes the host` : 'checked: nothing placed on it · the next pulse re-probes the host';
  } else { cognition = `${c.host} ${c.change} (${who})`; action = 'no registry write: rail catch-up and the heartbeat own an install change'; }
  // money: a cloud power change the meter does not show yet (a door row came FROM the meter)
  let meter: MeterRow | null = null;
  // a person's record names no provider: the meter's last row for the host does (a host the meter never saw has no money row)
  const provider = c.provider ?? ctx.meter?.provider;
  if (isPower(c.change) && provider && c.origin !== 'door') {
    const want = c.change === 'started' ? 'start' : 'stop';
    if (ctx.meter ? ctx.meter.action !== want : c.change === 'started') {
      meter = { ts: c.observedAt ?? c.at, host: c.host, provider, ...(c.instanceId ?? ctx.meter?.instanceId ? { instanceId: c.instanceId ?? ctx.meter?.instanceId } : {}),
        ...(ctx.meter?.instanceType ? { instanceType: ctx.meter.instanceType } : {}), action: want, result: 'confirmed',
        hourlyUsd: ctx.meter?.hourlyUsd ?? null, ...(ctx.meter?.market ? { market: ctx.meter.market } : {}), reason: c.reason.slice(0, 300),
        source: c.source, note: `world-host-change ${c.origin}${c.change === 'deleted' ? ' · deleted' : ''}${c.actor ? ` · audit ${c.actor}` : ''}` };
      action += ` · meter ${want} row`;
    }
  }
  return { cognition: cognition.slice(0, 1000), action: action.slice(0, 1000), write, meter, result: write || meter ? 'acted' : 'no-action' };
}

/** Pure: change rows GUARDIAN has not reacted to (no cognition row for the key). */
export function pendingChanges(events: readonly AnyEvent[]): WorldHostChangeEvent[] {
  const seen = new Set(cognitionRows(events).map(c => c.changeKey));
  return changeRows(events).filter(c => !seen.has(c.key));
}

export interface ReactDeps extends ChangeDeps {
  readonly meterPath?: string;
  readonly appendMeter?: (row: MeterRow) => void;
  readonly meterText?: () => string;
  readonly schema?: HostTagSchema;
}
export interface Reaction { readonly host: string; readonly change: HostChange; readonly key: string; readonly result: 'acted' | 'no-action' | 'failed'; readonly cognition: string; readonly action: string }
export interface RecordAndReact { readonly plans: HostChangePlan[]; readonly reactions: Reaction[] }

/** Live: the records ⊕ GUARDIAN's reaction to every pending change in ONE ledger lock and ONE read (the HQ ledger is large — a
 *  read per write would cost tens of seconds): each record is planned against the rows before it · each pending change gets its
 *  registry write planned by the registry's own pure door (planHostWrite · as loop:guardian · authority ⊕ schema ⊕ idempotency) and
 *  one cognition row (`failed` when the registry refuses) · then the meter rows (money) are appended outside the lock. */
export function recordAndReact(inputs: readonly HostChangeInput[], deps: ReactDeps = {}): RecordAndReact {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const r = require('./resource-ledger.js') as typeof import('./resource-ledger.js');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const wr = require('./world-registry.js') as typeof import('./world-registry.js');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const hr = require('./host-registry.js') as typeof import('./host-registry.js');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ht = require('../kit/resource-facts/host-tags.js') as typeof import('../kit/resource-facts/host-tags.js');
  const now = deps.now ?? new Date();
  const at = now.toISOString();
  const policy = deps.policy ?? loadChangePolicy();
  const schema = deps.schema ?? ht.loadHostTagSchema();
  const path = deps.ledgerPath ?? r.resourceLedgerPath();
  const meterPath = deps.meterPath ?? meterPathOf(policy);
  const meterText = deps.meterText ?? (() => { try { return readFileSync(meterPath, 'utf8'); } catch { return ''; } });
  const meters = meterLast(meterText(), now, 3650);
  const plans: HostChangePlan[] = []; const reactions: Reaction[] = []; const meterOut: MeterRow[] = [];
  let ran = false;
  r.recordWorldEventsWith(path, events => {
    ran = true;
    const out: import('./world-ledger-events.js').WorldLedgerEvent[] = [];
    const seen: AnyEvent[] = [...events];
    for (const input of inputs) {
      const p = planHostChange(seen, input, now, policy);
      plans.push(p);
      if (p.event) { out.push(p.event); seen.push(p.event); }
    }
    const pend = pendingChanges(seen);
    if (!pend.length) return out;
    const actors = wr.foldWorld(events, now).actors;
    const rows = new Map<string, HostRow | null>();
    const rowOf = (host: string): HostRow | null => (rows.has(host) ? rows.get(host)! : hr.hostRowOf(actors, host));
    const leaseIds = (host: string): string[] => [
      ...r.activeResourceLeases(events).filter(l => l.host === host).map(l => `${l.lane}:${l.id}`),
      ...r.guardianHostLeaseRecords(events).filter(l => l.state === 'active' && l.request.host === host).map(l => `${l.request.consumer}:${l.leaseId}`),
      ...r.slotLeaseRecords(events).filter(l => l.state === 'active' && l.host === host).map(l => `${l.consumer}:${l.leaseId}`),
    ];
    for (const c of pend) {
      const p = planReaction(c, { row: rowOf(c.host), leases: leaseIds(c.host), meter: meters.get(c.host) ?? null }, policy);
      let result: Reaction['result'] = p.result; let action = p.action;
      if (p.write) {
        const w = hr.planHostWrite(rowOf(c.host), { ...p.write, by: 'loop:guardian' }, schema, at);
        if (w.result === 'refused' || w.result === 'proposed') { result = 'failed'; action = `${p.action} — ${w.result}: ${w.why}`; }
        else if (w.result === 'applied') { rows.set(c.host, w.after); }
        out.push(...w.events);
      }
      if (p.meter && result !== 'failed') meterOut.push(p.meter);
      out.push({ event: 'world-host-cognition', at, by: 'loop:guardian', host: c.host, changeKey: c.key, cognition: p.cognition, action: action.slice(0, 1000), result });
      reactions.push({ host: c.host, change: c.change, key: c.key, result, cognition: p.cognition, action });
    }
    return out;
  });
  if (!ran) throw new Error('host change: the ledger lock was refused (test-to-production guard?)');
  const appendMeter = deps.appendMeter ?? ((row: MeterRow) => { mkdirSync(dirname(meterPath), { recursive: true }); appendFileSync(meterPath, `${JSON.stringify(row)}\n`); });
  for (const m of meterOut) {
    try { appendMeter(m); }
    catch (e) {
      const x = reactions.findIndex(y => y.host === m.host);
      if (x >= 0) reactions[x] = { ...reactions[x]!, result: 'failed', action: `${reactions[x]!.action} — meter append failed: ${(e as Error).message.slice(0, 160)}` };
      try { r.recordWorldEvents([{ event: 'world-host-cognition', at, by: 'loop:guardian', host: m.host, changeKey: reactions[x]?.key ?? m.host, cognition: 'meter row not written', action: `meter append failed: ${(e as Error).message.slice(0, 200)}`, result: 'failed' }], path); } catch { /* the log line says it */ }
    }
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { debug } = require('../debug/log.js') as typeof import('../debug/log.js');
    for (const p of plans) debug.log('host-change', p.result, { why: p.why }, { level: p.result === 'refused' ? 'warn' : 'info' });
    for (const x of reactions) debug.log('host-change', 'cognition', { host: x.host, change: x.change, result: x.result, cognition: x.cognition, action: x.action }, { level: x.result === 'failed' ? 'warn' : 'info' });
  } catch { /* observation never breaks the reaction */ }
  return { plans, reactions };
}

/** Live: GUARDIAN reacts to every pending change (no new record). */
export const reactToHostChanges = (deps: ReactDeps = {}): Reaction[] => recordAndReact([], deps).reactions;

// ── reconcile (live · inside GUARDIAN's registry reconcile · one census) ──
export interface PowerReport {
  readonly drift: Array<{ host: string; provider: string; observed: PowerChange; known: string | null; origin: string; actor: string | null }>;
  readonly recorded: Array<{ host: string; change: PowerChange; origin: string; result: string }>;
  readonly reactions: Reaction[];
}
export interface PowerReconcileDeps extends ReactDeps {
  readonly apply?: boolean;
  readonly audit?: (d: PowerDrift) => Promise<{ actor: string; at: string } | null>;
  readonly rows?: () => ReadonlyArray<{ host: string; tags?: readonly string[] }>;
  readonly events?: () => readonly AnyEvent[];
}

/** Live: census → power drift → (apply) one row each ⊕ GUARDIAN's reaction. A second run writes nothing (the rows are the last known). */
export async function reconcilePower(census: { instances: readonly CloudInstance[]; measured: readonly string[] }, schema: HostTagSchema, deps: PowerReconcileDeps = {}): Promise<PowerReport> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const r = require('./resource-ledger.js') as typeof import('./resource-ledger.js');
  const now = deps.now ?? new Date();
  const policy = deps.policy ?? loadChangePolicy();
  const path = deps.ledgerPath ?? r.resourceLedgerPath();
  const meterText = deps.meterText ?? (() => { try { return readFileSync(deps.meterPath ?? meterPathOf(policy), 'utf8'); } catch { return ''; } });
  const meter = meterLast(meterText(), now, policy.meterLookbackDays);
  const events = (deps.events ?? (() => r.readResourceLedger(path)))();
  const rows = (deps.rows ?? (() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const rf = require('../kit/resource-facts/facts.js') as typeof import('../kit/resource-facts/facts.js');
    rf.resetResourceFactsCache();
    const f = rf.resourceFacts({ now, allowFallback: false });
    return [...f.hosts, ...(f.retiredHosts ?? [])];
  }))();
  const drift = detectPowerDrift({ subjects: powerSubjects({ rows, meter, schema }), instances: census.instances, measured: census.measured, events, meter, policy, now });
  const audit = deps.audit ?? ((d: PowerDrift) => cloudAuditWho(d, policy, now));
  const report: PowerReport = { drift: [], recorded: [], reactions: [] };
  const inputs: HostChangeInput[] = [];
  for (const d of drift) {
    const who = d.origin === 'out-of-band' ? await audit(d) : null;
    report.drift.push({ host: d.host, provider: d.provider, observed: d.observed, known: d.known ? `${d.known.change}@${d.known.at} (${d.known.from})` : null, origin: d.origin, actor: who?.actor ?? null });
    inputs.push({ ...d.input, by: 'loop:guardian', ...(who ? { actor: who.actor, actorAt: who.at, observedAt: who.at, source: `out-of-band (${who.actor})` } : {}) });
  }
  if (!deps.apply) return report;
  // one lock · one read for every row and GUARDIAN's reaction (the pending changes of other writers included)
  const done = recordAndReact(inputs, { ...deps, ledgerPath: path, now, policy, schema });
  done.plans.forEach((p, i) => report.recorded.push({ host: drift[i]!.host, change: drift[i]!.observed, origin: drift[i]!.origin, result: p.result }));
  report.reactions.push(...done.reactions);
  return report;
}

// ── remote: a machine that is not the HQ posts to the HQ nexus (machine token) · offline → local queue ──
export interface QueuedChange extends Omit<HostChangeInput, 'by'> { readonly key: string; readonly observedAt: string }
export const changeQueuePath = (stateRoot: string): string => join(stateRoot, 'host-registry', 'host-change-queue.jsonl');

export function readChangeQueue(path: string): QueuedChange[] {
  if (!existsSync(path)) return [];
  const out: QueuedChange[] = [];
  for (const l of readFileSync(path, 'utf8').split('\n')) { if (!l.trim()) continue; try { out.push(JSON.parse(l) as QueuedChange); } catch { /* torn line dropped */ } }
  return out;
}
function writeChangeQueue(path: string, rows: readonly QueuedChange[]): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp.${process.pid}`;
  writeFileSync(tmp, rows.map(x => JSON.stringify(x)).join('\n') + (rows.length ? '\n' : ''));
  renameSync(tmp, path);
}

export class ChangeSendError extends Error { constructor(public readonly reason: string) { super(`host change send failed: ${reason}`); } }

/** POST one change to the HQ nexus. Throws ChangeSendError with a stable reason. */
export async function postHostChange(baseUrl: string, entry: QueuedChange, opts: { token: string; path?: string; fetch?: typeof fetch; timeoutMs?: number }): Promise<{ result: string; why: string }> {
  if (!opts.token) throw new ChangeSendError('machine-token-missing');
  let endpoint: URL;
  try { const base = new URL(baseUrl); if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password) throw new Error(); endpoint = new URL(opts.path ?? HOST_CHANGE_ROUTE, base); }
  catch { throw new ChangeSendError('invalid-nexus-url'); }
  let res: Response;
  try {
    res = await (opts.fetch ?? fetch)(endpoint, { method: 'POST', headers: { authorization: `Bearer ${opts.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ change: entry }), signal: AbortSignal.timeout(opts.timeoutMs ?? 90_000) });
  } catch { throw new ChangeSendError('endpoint-unavailable'); }
  let body: { result?: unknown; why?: unknown; error?: unknown } = {};
  try { body = await res.json() as typeof body; } catch { /* status says it */ }
  // a refused record is final (resending it never helps) — only transport failures stay queued
  if (res.status === 422) return { result: 'refused', why: String(body.why ?? body.error ?? 'refused') };
  if (res.status !== 200 && res.status !== 201) throw new ChangeSendError(typeof body.error === 'string' ? body.error : `http-${res.status}`);
  return { result: String(body.result ?? 'recorded'), why: String(body.why ?? '') };
}

export type RemoteOutcome =
  | { outcome: 'sent'; result: string; why: string; drained: { sent: number; kept: number } }
  | { outcome: 'queued'; reason: string; queued: number; drained: { sent: number; kept: number } };

/** Drain the queue (oldest first), then send this one; a transport failure queues it for the next call. */
export async function sendHostChangeRemote(entry: QueuedChange | null, opts: { baseUrl: string; token: string; path?: string; queuePath: string; fetch?: typeof fetch }): Promise<RemoteOutcome> {
  const post = (e: QueuedChange) => postHostChange(opts.baseUrl, e, { token: opts.token, path: opts.path, fetch: opts.fetch });
  const queued = readChangeQueue(opts.queuePath); const kept: QueuedChange[] = [];
  for (const q of queued) { try { await post(q); } catch { kept.push(q); } }
  if (queued.length) writeChangeQueue(opts.queuePath, kept);
  const drained = { sent: queued.length - kept.length, kept: kept.length };
  if (!entry) return { outcome: 'sent', result: 'flushed', why: `${drained.sent} sent · ${drained.kept} kept`, drained };
  try { const r = await post(entry); return { outcome: 'sent', ...r, drained }; }
  catch (e) {
    writeChangeQueue(opts.queuePath, [...kept, entry]);
    return { outcome: 'queued', reason: e instanceof ChangeSendError ? e.reason : 'send-failed', queued: kept.length + 1, drained };
  }
}

/** Pure: make a queued (portable) change — the key and time are fixed here so a resend is the same record. */
export function portableChange(input: Omit<HostChangeInput, 'by'>, now: Date): QueuedChange {
  const observedAt = new Date(input.observedAt ? Date.parse(input.observedAt) : now.getTime()).toISOString();
  const origin = input.origin ?? 'reported';
  return { ...input, origin, observedAt, key: input.key?.trim() || `${input.host.trim()}|${input.change}|${origin}|${observedAt}` };
}
