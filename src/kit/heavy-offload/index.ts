// kit/heavy-offload — HEAVY-OFFLOAD (0.4.8 P0 · 대표 12-07 09:3x/09:4x · 내부 문서 `GATE-INTAKE` §11). Pure part.
//
// S: 12-07 night mshq load 116–178 — every cause was the HQ running a heavy thing itself (hand-tab `bun test` / `tsc` …).
// C: the gate desk already places heavy jobs off the HQ, but a shell command had no door to it.
// Q: one window: «command ⊕ snapshot in → rc ⊕ stdout ⊕ stderr out», wherever it ran?
// A: desk job kind `offload-run` (job-kinds.yaml) · clients = `eln offload run` and the PATH shims (bin/offload-shim/*) whose
//    class rules are generated from graphs/policies/heavy-offload.yaml by this module (one reader).
// 세 얼굴: 관측 = ledger rows ⊕ kpi() / 판단 근거 = the policy ⊕ the desk room / 수복과 인계 = bounded wait → rc 75 with why ·
//          runaway refused · infra → why (live.ts).
import { createHash } from 'node:crypto';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { parse as parseYaml } from 'yaml';

export const OFFLOAD_SCHEMA = 1;
/** EX_TEMPFAIL — «could not run it anywhere now» (no host in the wait · infra · runaway). Never a tool's own rc meaning. */
export const RC_TEMPFAIL = 75;
export const SHIM_ACTIVE_ENV = 'ELN_OFFLOAD_SHIM_ACTIVE';
/** Set on everything an offload runs (remote command · local fallback): a nested heavy command never offloads again. */
export const OFFLOAD_CHILD_ENV = 'ELANOUS_OFFLOAD_CHILD';

export interface OffloadClass { readonly id: string; readonly tool: string; readonly match: readonly string[]; readonly timeoutMin: number }
export interface OffloadPolicy {
  readonly enabled: boolean;
  readonly jobKind: string;
  readonly hq: { readonly roleEnv: string; readonly hosts: readonly string[] };
  readonly classes: readonly OffloadClass[];
  readonly wait: { readonly maxMin: number; readonly backoffSec: readonly number[] };
  readonly localFallbackBelowLoad1: number;
  readonly inspector: { readonly hqConcurrentMax: number; readonly runaway: { readonly sameCmdMax: number; readonly windowMin: number } };
  readonly envPass: readonly string[];
  readonly envPassPrefix: readonly string[];
  readonly stableCheckout: boolean;
  readonly paths: { readonly ledger: string; readonly slots: string; readonly shimDir: string };
  readonly kpiWindowMin: number;
}

const num = (v: unknown, at: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`heavy-offload.yaml: ${at} must be a non-negative number`);
  return v;
};
const strs = (v: unknown, at: string): string[] => {
  if (v === undefined) return [];
  if (!Array.isArray(v) || !v.every((x) => typeof x === 'string')) throw new Error(`heavy-offload.yaml: ${at} must be a list of strings`);
  return v as string[];
};
const str = (v: unknown, at: string): string => { if (typeof v !== 'string' || !v) throw new Error(`heavy-offload.yaml: ${at} required`); return v; };
const TOOL = /^[a-z][a-z0-9-]*$/u;

/** Parse graphs/policies/heavy-offload.yaml — a malformed file throws (no silent default). */
export function parseOffloadPolicy(text: string): OffloadPolicy {
  const d = parseYaml(text) as Record<string, any> | null;
  if (!d || d.version !== 1) throw new Error('heavy-offload.yaml: version 1 required');
  const classes: OffloadClass[] = [];
  for (const [id, raw] of Object.entries((d.classes ?? {}) as Record<string, Record<string, unknown>>)) {
    if (!/^[a-z][a-z0-9-]*$/u.test(id)) throw new Error(`heavy-offload.yaml: class id ${id} is not [a-z0-9-]`);
    const tool = str(raw.tool, `classes.${id}.tool`);
    if (!TOOL.test(tool)) throw new Error(`heavy-offload.yaml: classes.${id}.tool ${tool} is not a plain command name`);
    const match = strs(raw.match, `classes.${id}.match`);
    if (!match.length) throw new Error(`heavy-offload.yaml: classes.${id}.match must list globs`);
    for (const m of match) if (/['\n\\]/u.test(m)) throw new Error(`heavy-offload.yaml: classes.${id}.match ${m} may not hold quotes, backslashes or newlines`);
    classes.push({ id, tool, match, timeoutMin: Math.max(1, num(raw.timeout_min, `classes.${id}.timeout_min`)) });
  }
  const backoff = (d.wait?.backoff_sec ?? []) as unknown[];
  if (!Array.isArray(backoff) || !backoff.length) throw new Error('heavy-offload.yaml: wait.backoff_sec must list seconds');
  return {
    enabled: d.enabled !== false,
    jobKind: str(d.job_kind, 'job_kind'),
    hq: { roleEnv: ((v) => { if (!/^[A-Z_][A-Z0-9_]*$/u.test(v)) throw new Error('heavy-offload.yaml: hq.role_env must be an env name'); return v; })(str(d.hq?.role_env, 'hq.role_env')),
      hosts: strs(d.hq?.hosts, 'hq.hosts').map((h) => { if (!/^[A-Za-z0-9._-]+$/u.test(h)) throw new Error(`heavy-offload.yaml: hq.hosts ${h} is not a host name`); return h; }) },
    classes,
    wait: { maxMin: num(d.wait?.max_min, 'wait.max_min'), backoffSec: backoff.map((b, i) => Math.max(1, num(b, `wait.backoff_sec[${i}]`))) },
    localFallbackBelowLoad1: num(d.local_fallback?.below_load1 ?? 0, 'local_fallback.below_load1'),
    inspector: {
      hqConcurrentMax: Math.max(1, num(d.inspector?.hq_concurrent_max, 'inspector.hq_concurrent_max')),
      runaway: { sameCmdMax: Math.max(1, num(d.inspector?.runaway?.same_cmd_max, 'inspector.runaway.same_cmd_max')), windowMin: num(d.inspector?.runaway?.window_min, 'inspector.runaway.window_min') },
    },
    envPass: strs(d.env_pass, 'env_pass'),
    envPassPrefix: strs(d.env_pass_prefix, 'env_pass_prefix'),
    stableCheckout: d.remote?.stable_checkout === true,
    paths: { ledger: str(d.paths?.ledger, 'paths.ledger'), slots: str(d.paths?.slots, 'paths.slots'), shimDir: str(d.paths?.shim_dir, 'paths.shim_dir') },
    kpiWindowMin: Math.max(1, num(d.kpi?.window_min, 'kpi.window_min')),
  };
}

/** `~/x` → `<home>/x`. Pure. */
export const expandHome = (p: string, home: string): string => (p === '~' ? home : p.startsWith('~/') ? `${home}/${p.slice(2)}` : p);

/** A shell glob (only `*` and `?` are special) → an anchored RegExp with the same meaning as sh `case`. Pure. */
export function globRegex(glob: string): RegExp {
  return new RegExp(`^${[...glob].map((c) => (c === '*' ? '.*' : c === '?' ? '.' : c.replace(/[.+^${}()|[\]\\]/gu, '\\$&'))).join('')}$`, 'su');
}

/** The class a tool call belongs to (first class of that tool whose glob matches the args joined by one space) · null = light. Pure. */
export function classify(policy: OffloadPolicy, tool: string, args: readonly string[]): OffloadClass | null {
  const line = args.join(' ');
  const matched = policy.classes.find((c) => c.tool === tool && c.match.some((m) => globRegex(m).test(line))) ?? null;
  return matched?.id === 'bun-test' && args.includes('--watch') ? null : matched;
}

/** Is this the HQ? role env «hq» → yes · any other value → no · unset → the short hostname is an HQ host. Pure. */
export function isHq(policy: OffloadPolicy, env: Readonly<Record<string, string | undefined>>, host: string, factHqHosts: readonly string[]): boolean {
  const role = env[policy.hq.roleEnv];
  if (role) return role === 'hq';
  const short = host.split('.')[0] ?? host;
  return [...policy.hq.hosts, ...factHqHosts].some((h) => h === short || h === host);
}

const shq = (s: string): string => `'${s.replaceAll("'", `'\\''`)}'`;
/** sh `case` pattern for a glob: literal runs single-quoted, `*` / `?` bare. Pure. */
export function casePattern(glob: string): string {
  return glob.split(/([*?])/u).filter((p) => p !== '').map((p) => (p === '*' || p === '?' ? p : shq(p))).join('') || "''";
}

/** The shell fragment the shims source (<shim dir>/shim-rules.sh). It defines `offload_class <tool> "$*"` → prints the class id or nothing,
 *  `OFFLOAD_HQ_HOSTS` (space list) · `OFFLOAD_SELF` (this host's fleet name) and `OFFLOAD_ELN` (the argv prefix that starts `eln`). Generated — never edited. Pure. */
export function shimRules(policy: OffloadPolicy, input: { eln: readonly string[]; hqHosts: readonly string[]; self: string; digest: string }): string {
  const tools = [...new Set(policy.classes.map((c) => c.tool))];
  const lines = [
    `# HEAVY-OFFLOAD shim rules — generated by \`eln offload shims install\` from graphs/policies/heavy-offload.yaml@${input.digest}. Do not edit.`,
    `OFFLOAD_ENABLED=${policy.enabled ? 1 : 0}`,
    `OFFLOAD_ROLE_ENV=${shq(policy.hq.roleEnv)}`,
    `OFFLOAD_HQ_HOSTS=${shq([...new Set([...policy.hq.hosts, ...input.hqHosts])].join(' '))}`,
    // this machine's fleet name (kit hq hqLocalHostName at install — a Mac's `hostname -s` is not its fleet name)
    `OFFLOAD_SELF=${shq(input.self)}`,
    `OFFLOAD_ELN=${shq(input.eln.map(shq).join(' '))}`,
    'offload_class() {',
    '  case "$1" in',
  ];
  for (const tool of tools) {
    lines.push(`    ${tool})`, '      case "$2" in');
    for (const c of policy.classes.filter((x) => x.tool === tool)) lines.push(`        ${c.match.map(casePattern).join('|')}) echo ${c.id}; return 0;;`);
    lines.push('      esac;;');
  }
  lines.push('  esac', '  return 1', '}', '');
  return lines.join('\n');
}

export const policyDigest = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 12);

/** The env pairs that cross to the remote command (policy names ⊕ prefixes · values with a newline never cross). Pure. */
export function passEnv(policy: OffloadPolicy, env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined || v.includes('\n') || !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(k)) continue;
    if (policy.envPass.includes(k) || policy.envPassPrefix.some((p) => k.startsWith(p))) out[k] = v;
  }
  return out;
}

/** Absolute args inside the repo → relative to the caller's cwd (the remote checkout has the same tree at another root). Pure. */
export function relativizeToCwd(args: readonly string[], repo: string, cwd: string): string[] {
  return args.map((a) => {
    if (!isAbsolute(a)) return a;
    const inRepo = relative(repo, a);
    if (inRepo === '..' || inRepo.startsWith(`..${sep}`) || isAbsolute(inRepo)) return a; // outside: the remote run reads it as is
    return relative(cwd, resolve(a)) || '.';
  });
}

/** The remote argv: cd into the caller's subdir of the checkout, the passed env ⊕ the child marker, then the command. Pure. */
export function remoteArgv(rel: string, env: Readonly<Record<string, string>>, cmd: readonly string[]): string[] {
  const pairs = Object.entries({ ...env, [OFFLOAD_CHILD_ENV]: '1' }).map(([k, v]) => `${k}=${v}`);
  return ['sh', '-c', 'cd "$0" && exec env "$@"', rel || '.', ...pairs, ...cmd];
}

// ── ledger · inspector · KPI ────────────────────────────────────────────────────────────────────────────────────────────
/** where: remote = ran on `host` · local = ran on this host (fallback / not a repo / not HQ) · refused = ran nowhere. */
export interface OffloadRow {
  readonly schema: number;
  readonly at: string;
  readonly by: string;
  readonly cls: string;
  readonly cmdHash: string;
  readonly cmd: string;
  readonly snapshot: string | null;
  readonly where: 'remote' | 'local' | 'refused';
  readonly host: string | null;
  readonly waitSec: number;
  readonly runSec: number;
  readonly cpuSec: number | null;
  readonly rc: number | null;
  readonly why?: string;
  readonly key?: string;
}
export const cmdHashOf = (cmd: readonly string[], cwdRel: string): string => createHash('sha256').update(`${cwdRel}\0${cmd.join('\0')}`).digest('hex').slice(0, 16);

export function parseLedger(text: string): OffloadRow[] {
  const out: OffloadRow[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { const r = JSON.parse(line) as OffloadRow; if (r && r.schema === OFFLOAD_SCHEMA && typeof r.at === 'string') out.push(r); } catch { /* a torn line is skipped */ }
  }
  return out;
}

/** Runaway: this requester ran the same command at the same snapshot ≥ same_cmd_max times inside window_min → the why. Pure. */
export function runawayWhy(rows: readonly OffloadRow[], q: { by: string; cmdHash: string; snapshot: string | null }, nowMs: number, policy: OffloadPolicy): string | null {
  const since = nowMs - policy.inspector.runaway.windowMin * 60_000; // not-policy: unit conversion
  const n = rows.filter((r) => r.by === q.by && r.cmdHash === q.cmdHash && r.snapshot === q.snapshot && r.where !== 'refused' && Date.parse(r.at) >= since).length;
  return n >= policy.inspector.runaway.sameCmdMax
    ? `runaway: ${q.by} ran the same command at the same snapshot ${n}× in ${policy.inspector.runaway.windowMin} min (heavy-offload.yaml inspector.runaway) — change the code or the command first`
    : null;
}

// ── RELEASE-HEAVY-STEPS-REMOTE: mirror freshness, failover, HQ last resort ──────────────────────────────────────────────
/** A ledger host offered for a release heavy step. `mirrorAgeMin` is how old its gate mirror is; null = no mirror. */
export interface ReleaseHost {
  readonly host: string;
  readonly healthy: boolean;
  readonly mirrorAgeMin: number | null;
  readonly hq?: boolean;
}
export interface ReleaseDispatch {
  readonly host: string;
  readonly skipped: readonly { readonly host: string; readonly why: string }[];
  readonly alarm: string | null;
  readonly hqLastResort: boolean;
}
/** Skip a host whose mirror is missing or older than `maxAgeMin`, then the first healthy remote host.
 *  HQ is only the last resort, and choosing it raises an alarm. Pure. */
export function dispatchReleaseHeavyStep(
  hosts: readonly ReleaseHost[],
  opts: { readonly maxMirrorAgeMin: number },
): ReleaseDispatch {
  const skipped: { host: string; why: string }[] = [];
  const usable: ReleaseHost[] = [];
  for (const h of hosts) {
    if (!h.healthy) { skipped.push({ host: h.host, why: 'unhealthy' }); continue; }
    if (h.mirrorAgeMin === null) { skipped.push({ host: h.host, why: 'no-mirror' }); continue; }
    if (h.mirrorAgeMin > opts.maxMirrorAgeMin) { skipped.push({ host: h.host, why: `stale-mirror:${h.mirrorAgeMin}min` }); continue; }
    usable.push(h);
  }
  const remote = usable.find((h) => h.hq !== true);
  const chosen = remote ?? usable.find((h) => h.hq === true) ?? null;
  if (!chosen) {
    return { host: '', skipped, alarm: 'no healthy ledger host with a fresh mirror — release heavy step not dispatched', hqLastResort: false };
  }
  const hqLastResort = chosen.hq === true;
  return {
    host: chosen.host,
    skipped,
    alarm: hqLastResort ? `HQ last resort: remote ledger hosts skipped (${skipped.map((s) => `${s.host}:${s.why}`).join(', ') || 'none'}) — alarm` : null,
    hqLastResort,
  };
}

/** After an infra failure on `failed`, dispatch again on the remaining hosts (same freshness rule). Pure. */
export function failoverReleaseHeavyStep(
  hosts: readonly ReleaseHost[],
  failed: readonly string[],
  opts: { readonly maxMirrorAgeMin: number },
): ReleaseDispatch {
  const blocked = new Set(failed);
  const rest = hosts.filter((h) => !blocked.has(h.host));
  const skippedFailed = hosts.filter((h) => blocked.has(h.host)).map((h) => ({ host: h.host, why: 'infra-failed' }));
  const next = dispatchReleaseHeavyStep(rest, opts);
  return { ...next, skipped: [...skippedFailed, ...next.skipped] };
}

export interface OffloadKpi {
  readonly windowMin: number;
  readonly remote: { readonly n: number; readonly sec: number; readonly hosts: Readonly<Record<string, number>> };
  /** The KPI that should drop: CPU seconds heavy commands spent ON this host (local fallback · not a repo). */
  readonly hqHeavyCpuSec: number;
  readonly local: { readonly n: number; readonly why: Readonly<Record<string, number>> };
  readonly refused: { readonly n: number; readonly why: Readonly<Record<string, number>> };
  readonly waitP50Sec: number | null;
  readonly offloadShare: number | null;
}
const fold = (why: string | undefined): string => (why ?? '-').split(/[:(]/u)[0]!.trim().slice(0, 40) || '-';
export function kpi(rows: readonly OffloadRow[], nowMs: number, windowMin: number): OffloadKpi {
  const since = nowMs - windowMin * 60_000; // not-policy: unit conversion
  const w = rows.filter((r) => Date.parse(r.at) >= since);
  const remote = w.filter((r) => r.where === 'remote');
  const local = w.filter((r) => r.where === 'local');
  const refused = w.filter((r) => r.where === 'refused');
  const hosts: Record<string, number> = {};
  for (const r of remote) hosts[r.host ?? '?'] = (hosts[r.host ?? '?'] ?? 0) + 1;
  const count = (rs: readonly OffloadRow[]) => { const m: Record<string, number> = {}; for (const r of rs) m[fold(r.why)] = (m[fold(r.why)] ?? 0) + 1; return m; };
  const waits = remote.map((r) => r.waitSec).sort((a, b) => a - b);
  const round = (n: number) => Math.round(n * 10) / 10;
  return {
    windowMin,
    remote: { n: remote.length, sec: round(remote.reduce((s, r) => s + r.runSec, 0)), hosts },
    hqHeavyCpuSec: round(local.reduce((s, r) => s + (r.cpuSec ?? r.runSec), 0)),
    local: { n: local.length, why: count(local) },
    refused: { n: refused.length, why: count(refused) },
    waitP50Sec: waits.length ? waits[Math.floor((waits.length - 1) / 2)]! : null,
    offloadShare: remote.length + local.length ? round((remote.length / (remote.length + local.length)) * 100) / 100 : null,
  };
}
