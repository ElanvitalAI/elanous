// kit/host-readiness — HOST-READINESS-GATE (0.4.20 P0 · 대표 12-19 06:0x «신병(새 호스트) 준비가 제대로 되어 있는지 절차가 별도로»).
//
// S: 12-18 night — eight spot workers joined the gate pool with bun but no node: pregate focused «/usr/bin/env: node» and the ratchet's
//    node-pty resolve failed on every PR placed there (19 false REDs) until OP installed node by hand.
// C: nothing measured «is this new host ready to work» — the onboarding smoke ran one bun test, which never asks for node.
// Q: what does GUARDIAN measure before a host enters a placement lane, what does it fix by itself, and how is a host kept out?
// A: one policy (graphs/policies/host-readiness.yaml) read here: a probe script (one ssh · the pregate PATH) → `judgeReadiness` →
//    the registry row's meta.readiness · `readinessBlocks` = the ONE admission check resource-facts eligibility calls (route.ts).
//    Fixing what a host lacks (node tarball · node_modules · quarantine) is the repair side — EDGE cell HOST-READINESS-AUTO-REPAIR.
//
// 세 얼굴: 관측 = the probe lines ⊕ the readiness row (verdict · failed · checks) / 판단 근거 = the policy / 수복과 인계 = the host is
//   held out of every placement lane and named to OP · the repair cell (HOST-READINESS-AUTO-REPAIR) fixes it, a fresh probe lets it in.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { onboardKindOf, parseOnboardDone, type OnboardDone, type OnboardKind } from '../onboard-done/index.js';

export const READINESS_CHECKS = ['tailnet', 'bun', 'node', 'git', 'repo', 'repo_fresh', 'node_modules', 'disk', 'memory', 'clock'] as const;
export type ReadinessCheckId = typeof READINESS_CHECKS[number] | 'ssh';
export type ReadinessVerdict = 'ready' | 'not-ready';

export interface ReadinessPolicy {
  readonly gate: { readonly on: boolean; readonly purposes: readonly string[]; readonly requireRow: { readonly relay: boolean; readonly permanent: boolean; readonly registryHealth: readonly string[] } };
  readonly sweep: { readonly recoveryDebounceS: number; readonly concurrency: number; readonly probeTimeoutS: number; readonly pathPrefix: string };
  readonly required: ReadonlySet<ReadinessCheckId>;
  readonly nodeMinMajor: number;
  readonly maxRepoLagH: number;
  readonly repoPaths: readonly string[];
  readonly native: readonly string[];
  readonly minFreeGb: number;
  readonly minTotalGb: number;
  readonly maxSkewS: number;
}

/** The readiness row GUARDIAN writes on a host (world registry meta.readiness). */
export interface ReadinessRow {
  readonly probeHealthRevision?: number;
  readonly verdict: ReadinessVerdict;
  readonly at: string;
  readonly failed: readonly string[];
  readonly kind?: OnboardKind;
  readonly reason?: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length > 0) : []);
const num = (v: unknown, at: string, errors: string[], min = 0): number => {
  if (typeof v === 'number' && Number.isFinite(v) && v >= min) return v;
  errors.push(`${at}: number ≥ ${min} required`); return 0;
};
// policy words only — they are spliced into a shell script
const WORD = /^[A-Za-z0-9][A-Za-z0-9._/@+-]*$/u;
const PATHISH = /^[A-Za-z0-9$/][A-Za-z0-9$._/:-]*$/u;

/** Parse graphs/policies/host-readiness.yaml. Pure. */
export function parseReadinessPolicy(text: string): { policy: ReadinessPolicy | null; errors: string[] } {
  const errors: string[] = [];
  let j: unknown;
  try { j = parse(text); } catch (e) { return { policy: null, errors: [`yaml: ${e instanceof Error ? e.message : String(e)}`] }; }
  if (!isObj(j)) return { policy: null, errors: ['root: mapping required'] };
  const g = isObj(j.gate) ? j.gate : {};
  const rr = isObj(g.require_row) ? g.require_row : {};
  const sw = isObj(j.sweep) ? j.sweep : {};
  const c = isObj(j.checks) ? j.checks : {};
  const ck = (id: string): Record<string, unknown> => (isObj(c[id]) ? c[id] as Record<string, unknown> : {});
  const required = new Set<ReadinessCheckId>(['ssh']);
  for (const id of READINESS_CHECKS) if (ck(id).required === true) required.add(id);
  const repoPaths = strs(ck('repo').paths);
  const native = strs(ck('node_modules').native);
  const pathPrefix = typeof sw.path_prefix === 'string' && sw.path_prefix.split(':').every(p => PATHISH.test(p)) ? sw.path_prefix : (errors.push('sweep.path_prefix: PATH entries'), '');
  if (repoPaths.some(p => !WORD.test(p) || p.includes('..'))) errors.push('checks.repo.paths: relative words only');
  if (native.some(p => !WORD.test(p))) errors.push('checks.node_modules.native: module names only');
  const policy: ReadinessPolicy = {
    gate: { on: g.on === true, purposes: strs(g.purposes), requireRow: { relay: rr.relay === true, permanent: rr.permanent === true, registryHealth: strs(rr.registry_health) } },
    sweep: {
      recoveryDebounceS: sw.recovery_debounce_s === undefined ? 120
        : Math.min(3600, Math.max(1, Math.floor(num(sw.recovery_debounce_s, 'sweep.recovery_debounce_s', errors)))),
      concurrency: Math.max(1, Math.floor(num(sw.concurrency, 'sweep.concurrency', errors, 1))), probeTimeoutS: num(sw.probe_timeout_s, 'sweep.probe_timeout_s', errors, 1), pathPrefix },
    required,
    nodeMinMajor: num(ck('node').min_major, 'checks.node.min_major', errors, 1),
    maxRepoLagH: required.has('repo_fresh')
      ? Math.min(8760, Math.max(1, num(ck('repo_fresh').max_lag_h, 'checks.repo_fresh.max_lag_h', errors, -Infinity))) : Infinity,
    repoPaths, native,
    minFreeGb: num(ck('disk').min_free_gb, 'checks.disk.min_free_gb', errors),
    minTotalGb: num(ck('memory').min_total_gb, 'checks.memory.min_total_gb', errors),
    maxSkewS: num(ck('clock').max_skew_s, 'checks.clock.max_skew_s', errors, 1),
  };
  if (!repoPaths.length) errors.push('checks.repo.paths: at least one');
  return errors.length ? { policy: null, errors } : { policy, errors };
}

/** The node major a `vNN.x.y` answer names · null = none. Pure. */
export const nodeMajor = (v: string | undefined): number | null => { const m = /^v?(\d+)\./u.exec((v ?? '').trim()); return m ? Number(m[1]) : null; };

/** Select the first checkout on the remote host. Paths are validated by parseReadinessPolicy. */
export function checkoutScript(repoPaths: readonly string[]): string {
  if (!repoPaths.length || repoPaths.some(path => !WORD.test(path) || path.includes('..'))) throw new Error('Invalid checkout paths');
  const dirs = repoPaths.map(d => `"$HOME/${d}"`).join(' ');
  return `R=; for d in ${dirs}; do if [ -e "$d/.git" ]; then R="$d"; break; fi; done`;
}

/** The probe — ONE ssh command run by the host's own shell (zsh on macOS · bash on Linux), with the pregate PATH prefix. Every line
 *  `key=value`. Only policy words are spliced in (parseReadinessPolicy refused anything else). Pure. */
export function probeScript(p: ReadinessPolicy): string {
  // SPOT-IMAGE-NODE-PTY-MISSING: one node per module — a fail names the modules that did not load (native=fail:a,b)
  const native = p.native.map(m => `(cd "$M" && node -e "require('${m}');" >/dev/null 2>&1) || X="$X,${m}"`).join('; ');
  return [
    `PATH="${p.sweep.pathPrefix}:$PATH"; export PATH`,
    'echo "os=$(uname -s)"; echo "arch=$(uname -m)"',
    'echo "bun=$(bun --version 2>/dev/null | head -1)"',
    'echo "node=$(node --version 2>/dev/null | head -1)"',
    'echo "git=$(git --version 2>/dev/null | head -1)"',
    'if command -v tailscale >/dev/null 2>&1; then tailscale status >/dev/null 2>&1 && echo tailnet=ok || echo tailnet=down; elif [ -x /Applications/Tailscale.app/Contents/MacOS/Tailscale ]; then /Applications/Tailscale.app/Contents/MacOS/Tailscale status >/dev/null 2>&1 && echo tailnet=ok || echo tailnet=down; else echo tailnet=absent; fi',
    `${checkoutScript(p.repoPaths)}; echo "repo=$R"`,
    // node_modules are judged in the SAME checkout the work runs in (the first one found) — never borrowed from another directory
    'if [ -n "$R" ]; then echo "head_epoch=$(git -C "$R" show -s --format=%ct HEAD 2>/dev/null)"; fi',
    'M=; if [ -n "$R" ] && [ -d "$R/node_modules" ]; then M="$R"; fi; echo "modules=$M"',
    `if [ -n "$M" ] && command -v node >/dev/null 2>&1; then X=; ${native || ':'}; if [ -z "$X" ]; then echo native=ok; else echo "native=fail:\${X#,}"; fi; else echo native=skip; fi`,
    'echo "disk_free_kb=$(df -Pk "$HOME" 2>/dev/null | awk \'NR==2 {print $4}\')"',
    'if [ -r /proc/meminfo ]; then echo "mem_total_kb=$(awk \'/^MemTotal:/ {print $2}\' /proc/meminfo)"; else echo "mem_total_kb=$(( $(sysctl -n hw.memsize 2>/dev/null || echo 0) / 1024 ))"; fi',
    'echo "sudo=$(sudo -n true 2>/dev/null && echo yes || echo no)"',
    'echo "epoch=$(date +%s)"',
  ].join('\n');
}

/** Pure: the probe's `key=value` lines. */
export function parseProbe(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) { const m = /^([a-z_]+)=(.*)$/u.exec(line.trim()); if (m) out[m[1]!] = m[2]!.trim(); }
  return out;
}

export interface CheckResult { readonly id: ReadinessCheckId; readonly ok: boolean; readonly value: string; readonly required: boolean }

/** Pure: judge one probe. `answered` = the ssh probe ran (a transport failure is the liveness pulse's, not a readiness verdict).
 *  `skewS` = |remote epoch − the HQ's clock at the probe midpoint| · null = unmeasured. */
export function judgeReadiness(probe: Record<string, string>, p: ReadinessPolicy, skewS: number | null, tipEpoch: number | null = null): { verdict: 'ready' | 'not-ready'; checks: CheckResult[]; failed: string[] } {
  const r = (id: ReadinessCheckId, ok: boolean, value: string): CheckResult => ({ id, ok, value, required: p.required.has(id) });
  const kb = (k: string): number | null => { const v = Number(probe[k]); return probe[k] !== undefined && probe[k] !== '' && Number.isFinite(v) ? v : null; };
  const major = nodeMajor(probe.node);
  const free = kb('disk_free_kb'); const mem = kb('mem_total_kb');
  const head = kb('head_epoch');
  const lag = tipEpoch && head && head > 0 ? Math.max(0, tipEpoch - head) / 3600 : null;
  const checks: CheckResult[] = [
    r('ssh', probe.epoch !== undefined, probe.epoch !== undefined ? 'answered' : 'no probe answer'),
    r('tailnet', probe.tailnet === 'ok', probe.tailnet || 'unmeasured'),
    r('bun', !!probe.bun, probe.bun || 'missing'),
    r('node', major !== null && major >= p.nodeMinMajor, probe.node ? `${probe.node} (min ${p.nodeMinMajor})` : 'missing'),
    r('git', !!probe.git, probe.git || 'missing'),
    r('repo', !!probe.repo, probe.repo || `none of ${p.repoPaths.join(' · ')}`),
    ...(!p.required.has('repo') || !probe.repo ? [] : [
      tipEpoch === null ? { ...r('repo_fresh', false, 'unmeasured — HQ origin/main tip unavailable'), required: false }
        : r('repo_fresh', lag !== null && lag <= p.maxRepoLagH,
          lag === null ? 'checkout HEAD unavailable' : `${lag.toFixed(1)} h behind origin/main (max ${p.maxRepoLagH} h)`),
    ]),
    r('node_modules', probe.native === 'ok' || (!p.native.length && !!probe.modules), probe.modules ? `${probe.modules} native ${probe.native ?? '?'}` : 'no node_modules'),
    r('disk', free !== null && free / 1048576 >= p.minFreeGb, free !== null ? `${Math.round(free / 1048576)} GB free (min ${p.minFreeGb})` : 'unmeasured'),
    r('memory', mem !== null && mem / 1048576 >= p.minTotalGb, mem !== null ? `${Math.round(mem / 1048576)} GB (min ${p.minTotalGb})` : 'unmeasured'),
    r('clock', skewS !== null && skewS <= p.maxSkewS, skewS !== null ? `${Math.round(skewS)} s skew (max ${p.maxSkewS})` : 'unmeasured'),
  ];
  const failed = checks.filter(c => c.required && !c.ok).map(c => c.id);
  return { verdict: failed.length ? 'not-ready' : 'ready', checks, failed };
}

/** What a placement reader knows of a host (resource fact fields). */
export interface ReadinessHostFact {
  readonly host: string;
  readonly preemptible?: boolean;
  readonly tags?: readonly string[];
  readonly registryHealth?: string;
  readonly readiness?: ReadinessRow;
  readonly registryHealthAt?: string;
  readonly registryHealthRevision?: number;
}

/** OP 12-19 «전환 시각보다 새로운 측정만 유효»: the readiness row counts only when it was measured after the registry health last
 *  changed (onboarding → ready · down → ready …) · undefined = no row, or a row that is void. Pure. */
export function readinessCurrent(f: Pick<ReadinessHostFact, 'readiness' | 'registryHealthAt' | 'registryHealthRevision'>): ReadinessRow | undefined {
  const r = f.readiness;
  if (!r) return undefined;
  // A long onboarding pass may stamp both transitions with its start time.
  if (r.probeHealthRevision !== undefined && f.registryHealthRevision !== undefined
    && r.probeHealthRevision !== f.registryHealthRevision) return undefined;
  const changed = f.registryHealthAt ? Date.parse(f.registryHealthAt) : NaN;
  if (!Number.isFinite(changed)) return r;
  const measured = Date.parse(r.at);
  // Only a probe that observed this exact transition can resolve a clock tie.
  if (measured === changed && r.probeHealthRevision !== undefined && r.probeHealthRevision === f.registryHealthRevision) return r;
  return measured > changed ? r : undefined;
}

/** THE admission check (resource-facts eligibility): why this host may not take `purpose` work yet · null = admitted. Pure. */
export function readinessBlocks(f: ReadinessHostFact, purpose: string, p: ReadinessPolicy | null, done: OnboardDone | null): string | null {
  if (!p || !p.gate.on || !p.gate.purposes.includes(purpose)) return null;
  // a returning host (registry health onboarding) is held whatever an earlier row said — a verdict from before it left is no measurement
  // of the machine that came back; the onboard door lifts the health once the fresh probe ⊕ one real job passed
  if (f.registryHealth && p.gate.requireRow.registryHealth.includes(f.registryHealth)) return `readiness held (registry health ${f.registryHealth} · earlier verdicts void until re-onboarded)`;
  const r = readinessCurrent(f);
  if (r) return r.verdict === 'ready' ? null : `readiness ${r.verdict}${r.failed.length ? `: ${r.failed.join(',')}` : ''}`;
  if (f.readiness) return `readiness void (measured ${f.readiness.at} · before the registry health changed at ${f.registryHealthAt} — a fresh probe decides)`;
  const kind = done ? onboardKindOf(f, done).kind : (f.preemptible === true ? 'relay' : 'permanent');
  if (kind === 'relay' ? p.gate.requireRow.relay : p.gate.requireRow.permanent) return `readiness unmeasured (new ${kind} host · GUARDIAN readiness sweep pending)`;
  return null;
}

/** Pure: a world-registry meta.readiness value read back (anything malformed = absent). */
export function readinessRowOf(v: unknown): ReadinessRow | undefined {
  if (!isObj(v)) return undefined;
  const verdict = v.verdict === 'ready' || v.verdict === 'not-ready' ? v.verdict : null;
  if (!verdict || typeof v.at !== 'string') return undefined;
  return { verdict, at: v.at, failed: strs(v.failed), ...(v.kind === 'relay' || v.kind === 'permanent' ? { kind: v.kind } : {}),
    ...(typeof v.probeHealthRevision === 'number' ? { probeHealthRevision: v.probeHealthRevision } : {}),
    ...(typeof v.reason === 'string' ? { reason: v.reason } : {}) };
}

// ── live (policy files) ───────────────────────────────────────────────────────────────────────────────────────────────────
const REPO = resolve(import.meta.dir, '../../..');
export const readinessPolicyPath = (repo = REPO): string => join(repo, 'graphs', 'policies', 'host-readiness.yaml');
let cached: { at: number; path: string; policy: ReadinessPolicy | null; done: OnboardDone | null } | null = null;
/** The live policy and the one «relay host» definition (cached a minute) · a broken policy throws. */
export function loadReadinessPolicy(path = readinessPolicyPath()): ReadinessPolicy {
  const { policy, errors } = parseReadinessPolicy(readFileSync(path, 'utf8'));
  if (!policy) throw new Error(`host-readiness.yaml ${errors.join(' · ')}`);
  return policy;
}
/** For the admission check: the live policy ⊕ onboard.done, null when unreadable (the gate then admits as before and says so once). */
export function liveReadinessGate(nowMs = Date.now()): { policy: ReadinessPolicy | null; done: OnboardDone | null } {
  const path = process.env.ELANOUS_HOST_READINESS_POLICY || readinessPolicyPath();
  if (cached && cached.path === path && nowMs - cached.at < 60_000) return cached;
  let policy: ReadinessPolicy | null = null; let done: OnboardDone | null = null;
  try { policy = loadReadinessPolicy(path); } catch (e) { warnOnce(`host-readiness policy unreadable — gate off: ${(e as Error).message}`); }
  try { done = parseOnboardDone(readFileSync(join(REPO, 'graphs', 'policies', 'guardian-spot-workers.yaml'), 'utf8')).done; } catch { done = null; }
  cached = { at: nowMs, path, policy, done };
  return cached;
}
let warned = false;
function warnOnce(msg: string): void {
  if (warned) return; warned = true;
  try { (require('../../debug/log.js') as typeof import('../../debug/log.js')).debug.log('host-readiness', 'policy-unreadable', { msg: msg.slice(0, 300) }, { level: 'warn' }); } catch { /* observe only */ }
}
