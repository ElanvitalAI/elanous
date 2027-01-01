// kit/host-readiness/contract — RESOURCE-READINESS-CONTRACT (P0 · 대표 12-21 07:3x «신병 준비 완료 기준 · 계약이니 YAML»).
//
// The declaration (graphs/policies/resource-readiness.yaml) names per resource kind the checks a host must pass before a placement
// lane may take it. This file is the code side of that contract: the PROBE REGISTRY (check id → the judge function the YAML names ·
// shell lives only in probeScript) and the pure lane rule (`laneRequires` · `laneBlocks`) resource-facts eligibility calls.
// One result row (world meta.readiness · verdict ⊕ failed ⊕ passed) is read by every lane — no lane keeps its own check.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { releasesBehind } from '../../release-loop/release-line-policy.js';
import { clampOpsNumber, loadOpsRegistry, withOpsValuesText } from '../ops-values/reader.js';

/** Role checks measured beside the base probe (never part of the base verdict — a lane asks for them by name). */
export const ROLE_CHECKS = ['mission_launch', 'codex_mirror', 'work_tree', 'git_identity', 'eln_version', 'gate_runtime', 'gh', 'codex',
  'userns', 'bwrap', 'build_smoke', 'tsc_slot', 'gh_auth', 'hq_harvest', 'brain_login', 'root_disk', 'root_scratch', 'data_disk', 'gate_mirror', 'pty_spawn', 'gate_role', 'impl_role', 'unheld', 'pod_capacity', 'relay_status', 'desktop', 'tailnet_name', 'worker_identity'] as const;
export type RoleCheckId = typeof ROLE_CHECKS[number];

/** `0.4.22-dev.0 261221_0718 <sha>` → [0, 4, 22] · null = no version. Pure. */
export function semver(v: string | undefined): [number, number, number] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/u.exec((v ?? '').trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** `missedBuild` = the build the last install could not put on this disposable host (RAIL-SPOT-LEFT). */
export interface RoleJudgeCtx { readonly hqVersion: string | null; readonly maxPatchLag: number; readonly missedBuild?: string; readonly mirrorMaxMainAgeS?: number }
export interface RoleCheck { readonly id: RoleCheckId; readonly ok: boolean; readonly value: string }

function probeWorkTree(p: Record<string, string>): RoleCheck {
  if (p.work_tree !== 'true') return { id: 'work_tree', ok: false, value: `not a work tree (${p.work_tree || 'no checkout'})` };
  if (!p.origin_url || p.origin_url.toLowerCase() === 'unknown') return { id: 'work_tree', ok: false, value: 'missing or unmeasured origin remote' };
  return { id: 'work_tree', ok: true, value: `work tree (${p.origin_url})` };
}
function probeGitIdentity(p: Record<string, string>): RoleCheck {
  // One tree's own setting in the shared config: every worktree of the repository stops working.
  if (p.git_shared_stray) return { id: 'git_identity', ok: false, value: `shared git config polluted: ${p.git_shared_stray}` };
  const ok = !!p.git_name && !!p.git_email;
  return { id: 'git_identity', ok, value: ok ? `${p.git_name} <${p.git_email}>` : `missing ${[!p.git_name && 'user.name', !p.git_email && 'user.email'].filter(Boolean).join(' · ')}` };
}
function probeElnVersion(p: Record<string, string>, c: RoleJudgeCtx): RoleCheck {
  const have = semver(p.eln_version); const want = semver(c.hqVersion ?? undefined);
  if (!want) return { id: 'eln_version', ok: false, value: 'unmeasured — HQ version unavailable' };
  if (!have) return { id: 'eln_version', ok: false, value: 'elanous not installed' };
  if (c.missedBuild && p.eln_sha !== c.missedBuild) return { id: 'eln_version', ok: false, value: `the last install (${c.missedBuild.slice(0, 12)}) did not reach this host` };
  // At a jump of the version line (0.4.33 to 0.5.1) every server that is not installed yet, or was installed before the HQ, would be closed at once.
  let behind: number | null = null;
  try { behind = releasesBehind(have, want); } catch { /* the declared jumps cannot be read: another line stays closed */ }
  const ok = behind !== null && behind <= c.maxPatchLag;
  return { id: 'eln_version', ok, value: `${have.join('.')} vs HQ ${want.join('.')} (max patch lag ${c.maxPatchLag})` };
}

function probeGateRuntime(p: Record<string, string>): RoleCheck {
  return { id: 'gate_runtime', ok: p.gate_runtime === 'ok', value: p.gate_runtime === 'ok' ? 'official bun ⊕ guard present' : `OFFICIAL_GUARD_MISSING ${p.gate_runtime || 'unmeasured'}` };
}

const measured = (id: RoleCheckId) => (p: Record<string, string>): RoleCheck =>
  ({ id, ok: p[id] === 'ok', value: p[id] || 'unmeasured' });

/** THE probe registry: the YAML `probe:` names exactly these functions (contract test). `probeHostBase` = the base verdict
 *  (kit/host-readiness judgeReadiness · thresholds in host-readiness.yaml). A declared check with no function here stays declaration
 *  only — a kind that requires it may not be enforced (parseReadinessContract refuses). */
export const PROBES: Readonly<Record<string, ((p: Record<string, string>, c: RoleJudgeCtx) => RoleCheck) | 'base'>> = {
  probeMissionLaunch: measured('mission_launch'),
  probeCodexMirror: p => ({ id: 'codex_mirror', ok: p.brain_mirror === 'ready', value: p.brain_mirror === 'ready' ? 'ready' : 'unavailable' }),
  probeUserns: measured('userns'),
  probeBwrap: measured('bwrap'),
  probeBuildSmoke: measured('build_smoke'),
  probeTscSlot: measured('tsc_slot'),
  probeGhAuth: measured('gh_auth'),
  probeHqHarvest: measured('hq_harvest'),
  probeBrainLogin: measured('brain_login'),
  probeRootDisk: measured('root_disk'),
  probeRootScratch: measured('root_scratch'),
  probeDataDisk: measured('data_disk'),
  probeGateMirror: (p, c) => {
    const sha = p.gate_mirror_main ?? '';
    const timestamp = Number(p.gate_mirror_main_epoch), now = Number(p.gate_mirror_now), limit = c.mirrorMaxMainAgeS;
    if (!/^[0-9a-f]{40,64}$/.test(sha) || !p.gate_mirror_main_epoch || !p.gate_mirror_now ||
      !Number.isSafeInteger(timestamp) || timestamp <= 0 || !Number.isSafeInteger(now) || now < timestamp ||
      !Number.isSafeInteger(limit) || limit! <= 0)
      return { id: 'gate_mirror', ok: false, value: 'mirror main age unmeasured or invalid' };
    const age = now - timestamp;
    return { id: 'gate_mirror', ok: p.gate_mirror === 'ok' && age <= limit!,
      value: `main ${sha} age ${age}s (max ${limit}s); receive ${p.gate_mirror || 'failed'}` };
  },
  probePtySpawn: measured('pty_spawn'),
  probeGateRole: measured('gate_role'),
  probeImplRole: measured('impl_role'),
  probeUnheld: measured('unheld'),
  probePodCapacity: measured('pod_capacity'),
  probeRelayStatus: measured('relay_status'),
  probeDesktop: measured('desktop'),
  probeTailnetName: measured('tailnet_name'),
  probeWorkerIdentity: measured('worker_identity'),
  probeGh: p => ({ id: 'gh', ok: p.gh === 'ok', value: p.gh ?? 'unmeasured' }),
  probeCodex: p => ({ id: 'codex', ok: p.codex === 'ok', value: p.codex ?? 'unmeasured' }),
  probeHostBase: 'base', probeWorkTree, probeGitIdentity, probeElnVersion, probeGateRuntime,
};

/** SPOT-FIXED-READINESS-DIFF: what a kind's lifecycle makes of a verdict — how long `ready` is trusted (a spot may be preempted
 *  under it) · which registry health voids it at once (reclaim) · what a `not-ready` asks for (spot = replace · fixed = repair). */
export type NotReadyRemedy = 'replace' | 'repair';
export interface KindLifecycle {
  readonly verdictMaxAgeS: number;
  readonly reclaimHealth: readonly string[];
  readonly onNotReady: NotReadyRemedy;
  readonly replaceVia?: string;
  /** replace kinds: minutes a not-ready verdict may stand before the host is returned (SPOT-READINESS-REPLACE) */
  readonly replaceAfterMin?: number;
}
/** The resource kinds a host fact maps to (resourceKindOf) — the only kinds whose lifecycle a placement reads. */
export const HOST_KINDS = ['host', 'spot-vm', 'fixed-vm'] as const;
export type HostKind = typeof HOST_KINDS[number];

export type PlacementProfile = {
  bundle?: string; owner_cell?: string;
  body_gib?: Record<string, number>;
  /** Memory (GiB) of one type check inside a body, where bodies hold memory seats. */
  check_gib?: number;
  /** Free disk (GiB) each new body needs above the disk floor. */
  body_disk_gib?: Record<string, number>;
  /** CPU one running body needs. */
  body_cores?: number;
  batches_max?: number; cores_per_batch?: number; spot_gib_per_batch?: number;
  /** LOCAL-FIRST-PLACEMENT: free cores a gate-role host keeps for gates before it takes a fleet batch · absent = 0 */
  gate_reserve_cores?: number;
  cpu: 'capacity'; mem_gb: 'tsc' | 'shard' | 'capacity'; disk_gb: 'readiness'; runtime: string; brain: boolean;
};
export interface CapabilityBundle { spotAlternativeOnly?: boolean; maxRepoLagH?: number; requires: string[]; alternative: string[]; roles: string[]; pending: string[]; enforced: boolean }
/** READY-BY-BODY: what finishing one unit of a body needs (body-ready.ts). */
export interface BodyRule { readonly requires: string[]; readonly brains: string[]; readonly relay?: string; readonly ship: Readonly<Record<string, string[]>> }
export interface BodyRules { readonly signedInPassesUntilMs: number; readonly graceNoticeH: number; readonly missedSweepS: number; readonly missedBrainCheckS: number; readonly unmeasuredPassesBeforeMs: number; readonly neverAccounts: Readonly<Record<string, string[]>>; readonly kinds: ReadonlyMap<string, BodyRule> }
export interface ReadinessContract {
  readonly bodies?: BodyRules;
  readonly spotSubstitutions?: ReadonlyMap<string, string[]>;
  readonly localSubstitutions?: ReadonlyMap<string, string[]>;
  /** What one body may use instead of a check on any host, and the disk each one keeps free for it. */
  readonly bodySubstitutions?: ReadonlyMap<string, ReadonlyMap<string, string[]>>;
  readonly bundles?: Map<string, CapabilityBundle>;
  readonly capabilityAge?: Map<string, number>;
  readonly established?: Record<string, string[]>;
  readonly hostLanes?: ReadonlyMap<string, string[]>;
  readonly promoted?: ReadonlyMap<string, string[]>;
  readonly registryChecks?: ReadonlySet<string>;
  readonly hostChecks?: ReadonlyMap<string, string[]>;
  readonly podMinGb?: number;
  readonly roles: Record<string, string[]>;
  readonly placement?: { fixed_fallback: { pad: 'hand'; gate: 'gate' }; fixed_pads_max?: number; fixed_gates_max?: number; max_lead: number; actions: Record<string, PlacementProfile> };
  readonly checks: ReadonlyMap<string, string>;      // check id → probe function name
  readonly lanes: ReadonlyMap<string, ReadonlySet<string>>;   // lane → required check ids (union over enforced kinds)
  readonly mirrorMaxMainAgeS: number;
  readonly maxPatchLag: number;
  /** enforced kinds that declare a lifecycle (absent = no age bound · the pre-contract behaviour) */
  readonly lifecycle?: ReadonlyMap<string, KindLifecycle>;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length > 0) : []);

/** Parse graphs/policies/resource-readiness.yaml. Pure. A broken contract is an error, never a silently open gate. */
export function parseReadinessContract(text: string): { contract: ReadinessContract | null; errors: string[] } {
  const errors: string[] = [];
  let j: unknown;
  try { j = parse(text); } catch (e) { return { contract: null, errors: [`yaml: ${e instanceof Error ? e.message : String(e)}`] }; }
  if (!isObj(j) || !isObj(j.checks) || !isObj(j.kinds)) return { contract: null, errors: ['root: checks and kinds required'] };
  const mirror = j.checks.gate_mirror;
  const mirrorMaxMainAgeS = isObj(mirror) ? mirror.max_main_age_s : undefined;
  if (mirror !== undefined && (!Number.isSafeInteger(mirrorMaxMainAgeS) || (mirrorMaxMainAgeS as number) <= 0)) errors.push('checks.gate_mirror.max_main_age_s: positive integer required');
  const registryChecks = new Set<string>();
  const checks = new Map<string, string>();
  for (const [id, c] of Object.entries(j.checks)) {
    const probe = isObj(c) && typeof c.probe === 'string' ? c.probe : '';
    if (!/^probe[A-Z][A-Za-z]+$/u.test(probe)) errors.push(`checks.${id}.probe: a probe function name (no shell)`);
    if (isObj(c) && c.registry === true) registryChecks.add(id);
    checks.set(id, probe);
  }
  const substitutions = (raw: unknown, what: string): Map<string, string[]> => {
    const out = new Map<string, string[]>();
    for (const [id, v] of Object.entries(isObj(raw) ? raw : {})) {
      const ids = strs(v);
      if (!checks.has(id) || !ids.length || ids.some(x => !checks.has(x))) errors.push(`Invalid ${what} substitution ${id}`);
      else out.set(id, ids);
    }
    return out;
  };
  const spotSubstitutions = substitutions(j.spot_substitutions, 'spot');
  const localSubstitutions = substitutions(j.local_substitutions, 'local');
  const bodySubstitutions = new Map(Object.entries(isObj(j.body_substitutions) ? j.body_substitutions : {}).map(([body, raw]) => [body, substitutions(raw, body)]));
  const bundles = new Map<string, CapabilityBundle>();
  const capabilityAge = new Map<string, number>();
  for (const [id, age] of Object.entries(isObj(j.capability_age_s) ? j.capability_age_s : {})) {
    if (!checks.has(id) || typeof age !== 'number' || !Number.isFinite(age)) errors.push(`Invalid capability age for ${id}`);
    else capabilityAge.set(id, age);
  }
  for (const [name, b] of Object.entries(isObj(j.bundles) ? j.bundles : {})) {
    if (!isObj(b) || !strs(b.requires).length) { errors.push(`Invalid bundle ${name}`); continue; }
    const requires = strs(b.requires), alternative = strs(b.alternative);
    for (const id of [...requires, ...alternative])
      if (id !== 'repo_fresh' && !checks.has(id)) errors.push(`${name}: unknown capability ${id}`);
    if (b.max_repo_lag_h !== undefined && !Number.isSafeInteger(b.max_repo_lag_h)) errors.push(`${name}: invalid repository lag`);
    if (b.spot_alternative_only !== undefined && (typeof b.spot_alternative_only !== 'boolean' || !alternative.length))
      errors.push(`${name}: spot_alternative_only needs an alternative`);
    bundles.set(name, { spotAlternativeOnly: b.spot_alternative_only === true, maxRepoLagH: b.max_repo_lag_h as number | undefined, requires, alternative, roles: strs(b.roles), pending: strs(b.pending), enforced: b.enforced !== false });
  }
  let bodies: BodyRules | undefined;
  if (j.bodies !== undefined) {
    const b = isObj(j.bodies) ? j.bodies : {};
    const kinds = new Map<string, BodyRule>();
    for (const [name, k] of Object.entries(isObj(b.kinds) ? b.kinds : {})) {
      const rule = isObj(k) ? k : {};
      const ship = Object.fromEntries(Object.entries(isObj(rule.ship) ? rule.ship : {}).map(([path, ids]) => [path, strs(ids)]));
      const relay = typeof rule.relay === 'string' ? rule.relay : undefined;
      const body: BodyRule = { requires: strs(rule.requires), brains: strs(rule.brains), ...(relay && { relay }), ship };
      if (!body.requires.length || !body.brains.length || !Object.keys(ship).length || Object.values(ship).some(ids => !ids.length))
        errors.push(`bodies.${name}: requires, brains and ship paths required`);
      for (const id of [...body.requires, ...(relay ? [relay] : []), ...Object.values(ship).flat()])
        if (!checks.has(id)) errors.push(`bodies.${name}: unknown capability ${id}`);
      kinds.set(name, body);
    }
    const since = Date.parse(String(b.applies_since));
    if (!Number.isFinite(since)) errors.push('bodies.applies_since: a time is required');
    const hours = (key: string): number => { const v = b[key]; if (typeof v !== 'number' || !(v >= 0)) errors.push(`bodies.${key}: a number is required`); return v as number; };
    if (!kinds.size) errors.push('bodies.kinds: at least one body');
    bodies = { signedInPassesUntilMs: since + hours('login_grace_h') * 3_600_000, graceNoticeH: hours('grace_notice_h'), missedSweepS: hours('missed_sweep_min') * 60, missedBrainCheckS: hours('missed_brain_check_min') * 60, unmeasuredPassesBeforeMs: since, kinds,
      neverAccounts: Object.fromEntries(Object.entries(isObj(b.never_accounts) ? b.never_accounts : {}).map(([p, a]) => [p, strs(a)])) };
  }
  const hostLanes = new Map<string, string[]>();
  const established = isObj(j.canary) && isObj(j.canary.established)
    ? Object.fromEntries(Object.entries(j.canary.established).map(([key, ids]) => [key, strs(ids)])) : {};
  const hostChecks = new Map<string, string[]>();
  const roles: Record<string, string[]> = {};
  const lanes = new Map<string, Set<string>>();
  const lifecycle = new Map<string, KindLifecycle>();
  for (const [kind, k] of Object.entries(j.kinds)) {
    if (!isObj(k)) { errors.push(`kinds.${kind}: mapping required`); continue; }
    const requires = strs(k.requires);
    for (const id of requires) if (!checks.has(id)) errors.push(`kinds.${kind}.requires: unknown check ${id}`);
    if (k.enforced !== true) continue;
    if (k.lifecycle !== undefined) {
      const l = k.lifecycle;
      if (!isObj(l)) { errors.push(`kinds.${kind}.lifecycle: mapping required`); continue; }
      const age = l.verdict_max_age_s;
      if (typeof age !== 'number' || !Number.isInteger(age) || age < 60) errors.push(`kinds.${kind}.lifecycle.verdict_max_age_s: integer ≥ 60`);
      if (l.on_not_ready !== 'replace' && l.on_not_ready !== 'repair') errors.push(`kinds.${kind}.lifecycle.on_not_ready: replace | repair`);
      if (l.reclaim_health !== undefined && !Array.isArray(l.reclaim_health)) errors.push(`kinds.${kind}.lifecycle.reclaim_health: list`);
      lifecycle.set(kind, { verdictMaxAgeS: age as number, reclaimHealth: strs(l.reclaim_health), onNotReady: l.on_not_ready as NotReadyRemedy,
        ...(typeof l.replace_via === 'string' && l.replace_via ? { replaceVia: l.replace_via } : {}),
        ...(typeof l.replace_after_min === 'number' ? { replaceAfterMin: l.replace_after_min } : {}) });
      if (l.replace_after_min !== undefined && (typeof l.replace_after_min !== 'number' || !Number.isInteger(l.replace_after_min) || l.replace_after_min < 1))
        errors.push(`kinds.${kind}.lifecycle.replace_after_min: integer ≥ 1`);
    }
    for (const id of requires) if (checks.has(id) && !PROBES[checks.get(id)!]) errors.push(`kinds.${kind}: enforced but ${id} has no probe function (${checks.get(id)})`);
    for (const role of strs(k.roles)) (roles[role] ??= []).push(...requires);
    // Machine requirements follow the actual host kind. Unioning VM disk layout into every lane would exclude Macs.
    if (k.lifecycle) hostLanes.set(kind, strs(k.lanes));
    if (k.lifecycle) hostChecks.set(kind, requires.filter(id => id !== 'base'));
    for (const lane of strs(k.lanes)) { const s = lanes.get(lane) ?? new Set<string>(); (k.lifecycle ? requires.filter(id => id === 'base') : requires).forEach(id => s.add(id)); lanes.set(lane, s); }
  }
  const placement = j.placement;
  if (placement !== undefined) {
    if (!isObj(placement) || !Number.isSafeInteger(placement.max_lead) || Number(placement.max_lead) < 1 || !isObj(placement.actions))
      errors.push('placement: positive max_lead and actions required');
    else if (!isObj(placement.fixed_fallback) || placement.fixed_fallback.pad !== 'hand' || placement.fixed_fallback.gate !== 'gate')
      errors.push('placement.fixed_fallback: hand pad and gate required');
    else for (const key of ['fixed_pads_max', 'fixed_gates_max'] as const)
      if (placement[key] !== undefined && (!Number.isSafeInteger(placement[key]) || Number(placement[key]) < 1)) errors.push(`placement.${key}: positive integer required`);
    else for (const [name, a] of Object.entries(placement.actions)) {
      if (isObj(a) && (a.bundle !== undefined || a.owner_cell !== undefined)
        && (typeof a.bundle !== 'string' || !bundles.get(a.bundle)?.enforced
          || typeof a.owner_cell !== 'string' || !/^[A-Z][A-Z0-9-]+$/u.test(a.owner_cell)))
        errors.push(`placement.actions.${name}: expected an enforced bundle and owner cell`);
      if (name === 'fleet-goal' && isObj(a) && [a.batches_max, a.cores_per_batch].some(n => !Number.isSafeInteger(n) || Number(n) < 1))
        errors.push('placement.actions.fleet-goal: positive batch limits required');
      if (name === 'fleet-goal' && isObj(a) && a.spot_gib_per_batch !== undefined && (!Number.isSafeInteger(a.spot_gib_per_batch) || Number(a.spot_gib_per_batch) < 1))
        errors.push('placement.actions.fleet-goal: spot_gib_per_batch must be a positive integer');
      if (isObj(a) && a.body_cores !== undefined && !(typeof a.body_cores === 'number' && a.body_cores > 0)) errors.push('placement.actions: body_cores must be a positive number');
      if (isObj(a) && a.check_gib !== undefined && !(typeof a.check_gib === 'number' && a.check_gib > 0)) errors.push('placement.actions: check_gib must be a positive number');
      for (const key of ['body_gib', 'body_disk_gib'] as const) if (isObj(a) && a[key] !== undefined && (!isObj(a[key]) || Object.values(a[key]).some(n => typeof n !== 'number' || !Number.isFinite(n) || n <= 0)))
        errors.push(`placement.actions: ${key} must contain positive numbers`);
      if (name === 'fleet-goal' && isObj(a) && a.gate_reserve_cores !== undefined && (!Number.isSafeInteger(a.gate_reserve_cores) || Number(a.gate_reserve_cores) < 0))
        errors.push('placement.actions.fleet-goal: gate_reserve_cores must be a non-negative integer');
      if (!isObj(a) || a.cpu !== 'capacity' || a.disk_gb !== 'readiness' || typeof a.brain !== 'boolean'
        || typeof a.runtime !== 'string' || !lanes.has(a.runtime) || !['tsc', 'shard', 'capacity'].includes(String(a.mem_gb)))
        errors.push(`placement.actions.${name}: invalid resource profile`);
    }
  }
  const podMinGb = typeof j.pod_min_gb === 'number' ? Math.max(1, j.pod_min_gb) : NaN;
  if (checks.has('pod_capacity') && (!Number.isSafeInteger(podMinGb) || podMinGb < 1)) errors.push('pod_min_gb: positive integer');
  const lag = isObj(j.eln_version) ? j.eln_version.max_patch_lag : undefined;
  if (typeof lag !== 'number' || !Number.isInteger(lag) || lag < 0) errors.push('eln_version.max_patch_lag: integer ≥ 0');
  return errors.length ? { contract: null, errors } : { contract: { ...(bodies && { bodies }), spotSubstitutions, localSubstitutions, bodySubstitutions, established, hostLanes, checks, mirrorMaxMainAgeS: mirrorMaxMainAgeS as number, bundles, capabilityAge, roles, registryChecks, hostChecks, podMinGb, lanes, placement: placement as ReadinessContract['placement'], maxPatchLag: lag as number, lifecycle }, errors };
}

/** Pure: the resource kind of a host fact — relay (onboard.done relay_host_when · the disposable spot) = spot-vm · a paid permanent
 *  VM = fixed-vm · anything else = host. The relay rule is the caller's (onboardKindOf) so the two never disagree. */
export function resourceKindOf(relay: boolean, paid: boolean | undefined): HostKind {
  return relay ? 'spot-vm' : paid === true ? 'fixed-vm' : 'host';
}

/** Pure: why the lifecycle of `kind` voids this ready verdict now · null = still trusted (or no lifecycle declared). Like laneBlocks,
 *  only a row the contract-aware sweep wrote (`passed` present) is judged — a transition row is left to base. */
export function lifecycleBlocks(kind: HostKind, row: { readonly verdict: string; readonly at: string; readonly passed?: readonly string[] } | undefined,
  registryHealth: string | undefined, c: ReadinessContract | null, nowMs: number): string | null {
  const l = c?.lifecycle?.get(kind);
  if (!l || !row?.passed || row.verdict !== 'ready') return null;
  if (registryHealth && l.reclaimHealth.includes(registryHealth))
    return `readiness void (${kind} registry health ${registryHealth} — reclaimed or going away · ${l.onNotReady})`;
  const at = Date.parse(row.at);
  const ageS = Number.isFinite(at) ? Math.floor((nowMs - at) / 1000) : Infinity;
  return ageS > l.verdictMaxAgeS
    ? `readiness stale (${kind} verdict ${Number.isFinite(ageS) ? `${ageS}s` : 'unreadable'} old > ${l.verdictMaxAgeS}s — resource-readiness.yaml lifecycle · a fresh sweep decides)`
    : null;
}

/** Pure: what a not-ready (or voided) host of `kind` asks for — spot = replace (return it · launch a new one) · fixed/host = repair
 *  first, replacement only through `replaceVia` (the machine life graph). No lifecycle = repair (the pre-contract default). */
export function notReadyRemedy(kind: HostKind, c: ReadinessContract | null): { remedy: NotReadyRemedy; via?: string } {
  const l = c?.lifecycle?.get(kind);
  return l ? { remedy: l.onNotReady, ...(l.replaceVia ? { via: l.replaceVia } : {}) } : { remedy: 'repair' };
}

/** Pure: the checks a lane requires (empty = the contract says nothing of this lane). */
export const laneRequires = (c: ReadinessContract | null, lane: string): ReadonlySet<string> => c?.lanes.get(lane) ?? new Set<string>();

/** Pure: why the contract keeps this readiness row out of `lane` · null = every role check the lane requires passed.
 *  Base (row presence · verdict · require_row) is judged by readinessBlocks; here only the named role checks of a row the
 *  contract-aware sweep wrote (`passed` present) — a missing id = failed or unmeasured, both hold. A row written before the contract
 *  (no `passed`) is a transition row: the next sweep (≤ 5 min · rowFor rewrites when `passed` differs) replaces it. */
export function laneBlocks(row: { readonly passed?: readonly string[] } | undefined, lane: string, c: ReadinessContract | null): string | null {
  const need = [...laneRequires(c, lane)].filter(id => id !== 'base');
  if (!need.length || !row?.passed) return null;
  const missing = need.filter(id => !row.passed!.includes(id));
  return missing.length ? `readiness ${lane}: ${missing.join(',')} not passed (resource-readiness.yaml)` : null;
}

const REPO = resolve(import.meta.dir, '../../..');
export const readinessContractPath = (repo = REPO): string => join(repo, 'graphs', 'policies', 'resource-readiness.yaml');
let contractMemo: { text: string; registry: ReturnType<typeof loadOpsRegistry>['reg']; contract: ReadinessContract } | undefined;
/** The live contract · a broken file throws (the caller logs it and keeps the base gate). */
export function loadReadinessContract(path = process.env.ELANOUS_RESOURCE_READINESS_POLICY || readinessContractPath()): ReadinessContract {
  // Read the overlay and registry on every call: changes and expired values must not be hidden by the memo.
  const text = withOpsValuesText('resource-readiness.yaml', readFileSync(path, 'utf8'));
  const registry = loadOpsRegistry().reg;
  if (contractMemo && contractMemo.text === text && contractMemo.registry === registry) return structuredClone(contractMemo.contract);
  const { contract, errors } = parseReadinessContract(text);
  if (!contract) throw new Error(`resource-readiness.yaml ${errors.join(' · ')}`);
  for (const b of contract.bundles?.values() ?? [])
    if (b.maxRepoLagH !== undefined) b.maxRepoLagH = clampOpsNumber('resource-readiness.yaml#bundles.*.max_repo_lag_h', b.maxRepoLagH);
  for (const [id, age] of contract.capabilityAge ?? [])
    contract.capabilityAge!.set(id, clampOpsNumber('resource-readiness.yaml#capability_age_s.*', age));
  const placement = contract.placement;
  if (placement) {
    placement.max_lead = clampOpsNumber('resource-readiness.yaml#placement.max_lead', placement.max_lead);
    for (const key of ['fixed_pads_max', 'fixed_gates_max'] as const)
      if (placement[key] !== undefined) placement[key] = clampOpsNumber('resource-readiness.yaml#placement.' + key, placement[key]);
    const fleet = placement.actions['fleet-goal'];
    if (fleet) for (const key of ['batches_max', 'cores_per_batch'] as const)
      fleet[key] = clampOpsNumber('resource-readiness.yaml#placement.actions.fleet-goal.' + key, fleet[key]!);
    for (const key of ['body_gib', 'body_disk_gib'] as const) for (const [body, gib] of Object.entries(fleet?.[key] ?? {}))
      fleet![key]![body] = clampOpsNumber(`resource-readiness.yaml#placement.actions.fleet-goal.${key}.*`, gib);
    if (fleet?.spot_gib_per_batch !== undefined)
      fleet.spot_gib_per_batch = clampOpsNumber('resource-readiness.yaml#placement.actions.fleet-goal.spot_gib_per_batch', fleet.spot_gib_per_batch);
    if (fleet?.check_gib !== undefined)
      fleet.check_gib = clampOpsNumber('resource-readiness.yaml#placement.actions.fleet-goal.check_gib', fleet.check_gib);
    if (fleet?.body_cores !== undefined)
      fleet.body_cores = clampOpsNumber('resource-readiness.yaml#placement.actions.fleet-goal.body_cores', fleet.body_cores);
    if (fleet?.gate_reserve_cores !== undefined)
      fleet.gate_reserve_cores = clampOpsNumber('resource-readiness.yaml#placement.actions.fleet-goal.gate_reserve_cores', fleet.gate_reserve_cores);
  }
  contractMemo = { text, registry, contract: structuredClone(contract) };
  return contract;
}

/** A substitution is an AND of fresh checks, scoped to the ledger market or to one body, never a hostname. */
export function missingCapabilities(ids: readonly string[], passed: readonly string[], market: boolean | 'local' | 'spot' | 'fixed', c?: ReadinessContract | null, body?: string): string[] {
  const tier = market === true ? 'spot' : market === false ? 'fixed' : market;
  const subs = tier === 'spot' ? c?.spotSubstitutions : tier === 'local' ? c?.localSubstitutions : undefined;
  const met = (alt?: readonly string[]) => alt?.every(v => passed.includes(v)) ?? false;
  return ids.filter(id => !passed.includes(id) && !met(subs?.get(id)) && !(body && met(c?.bodySubstitutions?.get(body)?.get(id))));
}
