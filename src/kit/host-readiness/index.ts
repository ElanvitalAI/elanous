import { isWindowsHost } from './windows.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT, discoverSimWorldIds, diskPackFiles, type PackFiles } from '../../ux-sim/sim-world/world-registry.js';
import { sceneToolsField } from '../../ux-sim/sim-world/scene-tools.js';
import { isOfficePc, officeBlocks, parseOfficePolicy, type OfficeCheckId, type OfficeReadinessPolicy } from './office.js';
import { grokLoginProbe } from '../../grok/cli-policy.js';
import { brainLoginProbe } from '../../secret/codex-cli-mirror.js';
import { GATE_POOL_MIRROR_PATH } from '../../task-orchestrator/surfaces/pod-mirror-seed.js';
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
import { rollout } from './rollout.js';
import type { HostFact } from '../resource-facts/types.js';
import { missionLaunchProbe, resourceProbes } from './resource-probes.js';
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { installedBuildMetadata, runsFromCheckout } from '../../version/code-revision.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { readGraphFile } from '../../graph-v2/graph-document.js';
import { onboardKindOf, parseOnboardDone, type OnboardDone, type OnboardKind } from '../onboard-done/index.js';
import { billingTier, isSpotFact, workerMarket } from '../resource-facts/spot-fact.js';
import { WORK_DISK_FREE_KB } from '../resource-facts/capacity.js';
import { NOT_READY } from '../resource-facts/host-tags.js';
import { loadRoomPolicy, stopGb, type RoomPolicy } from '../../guardian/host-room-table.js';
import { missingCapabilities, laneBlocks, laneRequires, lifecycleBlocks, loadReadinessContract, notReadyRemedy, PROBES, resourceKindOf, type HostKind, type NotReadyRemedy, type ReadinessContract, type RoleCheckId } from './contract.js';
import { missionScratchProbe } from '../../agent-mission/mission-scratch.js';
import { clampOpsNumber, withOpsValuesText } from '../ops-values/reader.js';
import { behindMain, mainCopyProbe, type MainCopyPolicy, type MainLine } from './main-copy.js';
import { SOURCE_MANAGED_DIR_CHECK, SOURCE_MANAGED_MARK_CHECK } from '../remote-hand/cloud-vm-ready.js';
import { serverBunPolicy } from '../server-bun/index.js';

export const READINESS_CHECKS = ['tailnet', 'bun', 'server_bun', 'node', 'git', 'repo', 'repo_fresh', 'node_modules', 'disk', 'memory', 'clock', 'mirror_clean', 'source_managed', 'source_whole', 'history_whole'] as const;
export type ReadinessCheckId = typeof READINESS_CHECKS[number] | OfficeCheckId | 'ssh' | RoleCheckId | 'gh' | 'codex' | 'platform' | 'defender' | 'long_paths' | 'claude' | 'agy';
export type ReadinessVerdict = 'ready' | 'not-ready';
export type ReadinessMoment = 'bake' | 'start' | 'sweep';

export interface ReadinessPolicy {
  /** OFFICE-PC-READINESS · absent = an older policy file: no host is an office PC. */
  readonly office?: OfficeReadinessPolicy;
  readonly windows?: { readonly required: ReadonlySet<ReadinessCheckId>; readonly purposes: readonly string[] };
  readonly gate: { readonly on: boolean; readonly purposes: readonly string[]; readonly requireRow: { readonly relay: boolean; readonly permanent: boolean; readonly registryHealth: readonly string[] } };
  readonly sweep: { readonly alarmFile?: string; readonly recoveryDebounceS: number; readonly concurrency: number; readonly probeTimeoutS: number; readonly startWithinS: number; readonly endsWithinS: number; readonly askAgainAfterS: number; readonly cleanupTimeoutS: number; readonly pathPrefix: string; readonly verdictHoldS?: number };
  readonly capabilityAge?: ReadinessContract['capabilityAge'];
  readonly lifecycle?: ReadinessContract['lifecycle'];
  readonly sweepIntervalMs?: number;
  readonly podMinGb?: number;
  readonly roleChecks?: Record<string, string[]>;
  readonly required: ReadonlySet<ReadinessCheckId>;
  readonly when?: Readonly<Partial<Record<ReadinessCheckId, readonly ReadinessMoment[]>>>;
  readonly serverBunVersion: string;
  readonly serverBunRepairFailuresBeforeReplace: number;
  readonly nodeMinMajor: number;
  readonly maxRepoLagH: number;
  /** The copy of main on a rented worker: brought up to date past the first two numbers, no work past the last. */
  readonly mainCopy?: MainCopyPolicy;
  readonly repoPaths: readonly string[];
  readonly native: readonly string[];
  /** RESOURCE-READINESS-CONTRACT gate_runtime: files (HOME-relative) the RES pregate runtime binding executes */
  readonly gateRuntimeFiles: readonly string[];
  readonly toolchainBinaries: readonly string[];
  readonly sceneToolsUnreadable?: readonly string[];
  readonly scratchHours: number;
  readonly scratchMaxMiB: number;
  /** the line of a machine nobody has classed yet: an image, a new server. A known host has its own (`withDiskLine`). */
  readonly minFreeGb: number;
  /** A machine of our own that starts no terminal still takes the work that needs none (NO-TERMINAL-IS-NOT-NO-WORK). A rented one is replaced. */
  readonly terminalByLane?: boolean;
  readonly room: RoomPolicy;
  readonly dataMount?: string;
  readonly minTotalGb: number;
  readonly maxSkewS: number;
}

export interface ToolchainFacts {
  readonly tools: Readonly<Record<string, boolean>>;
  readonly errors?: Readonly<Record<string, string>>;
}

/** The readiness row GUARDIAN writes on a host (world registry meta.readiness). */
export interface ReadinessRow {
  readonly repoLagH?: number;
  /** Consecutive failed server Bun repair rounds, on the existing readiness row. */
  readonly serverBunRepairFailures?: number;
  readonly probeHealthRevision?: number;
  readonly verdict: ReadinessVerdict;
  readonly at: string;
  /** First measurement time of the current continuous not-ready streak (cleared when ready). */
  readonly notReadySince?: string;
  readonly failed: readonly string[];
  /** RESOURCE-READINESS-CONTRACT: every check id that passed (base ⊕ role checks) — a lane admits only rows naming its checks */
  readonly passed?: readonly string[];
  readonly kind?: OnboardKind;
  readonly reason?: string;
  readonly toolchain?: ToolchainFacts;
  /** The highest HQ generation the host had seen when it was measured · 0 = never · absent = not asked. */
  readonly hqGeneration?: number;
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
export function parseReadinessPolicy(text: string, room: RoomPolicy = loadRoomPolicy()): { policy: ReadinessPolicy | null; errors: string[] } {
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
  const when: Partial<Record<ReadinessCheckId, ReadinessMoment[]>> = {};
  for (const [id, value] of Object.entries(c)) {
    if (!isObj(value) || value.when === undefined) continue;
    if (!Array.isArray(value.when) || value.when.some(m => !['bake', 'start', 'sweep'].includes(m))) {
      errors.push(`checks.${id}.when: list of bake, start or sweep required`); continue;
    }
    when[id as ReadinessCheckId] = value.when as ReadinessMoment[];
  }
  const repoPaths = strs(ck('repo').paths);
  const native = strs(ck('node_modules').native);
  const gateRuntimeFiles = strs(ck('gate_runtime').files);
  if (gateRuntimeFiles.some(p => !/^[A-Za-z0-9._][A-Za-z0-9._/@+-]*$/u.test(p) || p.split('/').includes('..'))) errors.push('checks.gate_runtime.files: HOME-relative paths only');
  const tc = isObj(j.toolchain) ? j.toolchain : {};
  const toolchainBinaries = strs(tc.binaries);
  if (toolchainBinaries.some(b => !/^[A-Za-z0-9_.-]+$/u.test(b))) errors.push('toolchain.binaries: binary names only');
  const pathPrefix = typeof sw.path_prefix === 'string' && sw.path_prefix.split(':').every(p => PATHISH.test(p)) ? sw.path_prefix : (errors.push('sweep.path_prefix: PATH entries'), '');
  if (repoPaths.some(p => !WORD.test(p) || p.includes('..'))) errors.push('checks.repo.paths: relative words only');
  if (native.some(p => !WORD.test(p))) errors.push('checks.node_modules.native: module names only');
  const scratch = (key: string) => clampOpsNumber('host-readiness.yaml#checks.disk.' + key, num(ck('disk')[key], key, errors, -Infinity));
  const rawDataMount = ck('disk').data_mount;
  if (rawDataMount !== undefined && (typeof rawDataMount !== 'string' || !/^\/[A-Za-z0-9._/-]*$/u.test(rawDataMount) || rawDataMount.split('/').includes('..')))
    errors.push('checks.disk.data_mount: absolute path required');
  const dataMount = typeof rawDataMount === 'string' ? rawDataMount : '/data';
  const platforms = isObj(j.platforms) ? j.platforms : {};
  const win = isObj(platforms.windows) ? platforms.windows : {};
  const winChecks = strs(win.required);
  const winPurposes = strs(win.purposes);
  const allowed = [...READINESS_CHECKS, 'ssh', 'platform', 'codex', 'claude', 'agy', 'defender', 'long_paths'];
  if (!winChecks.length || winChecks.some(id => !allowed.includes(id as typeof allowed[number]))) errors.push('platforms.windows.required: known checks required');
  if (!winPurposes.length || winPurposes.some(id => ['pregate', 'tsc', 'full-gate'].includes(id))) errors.push('platforms.windows.purposes: Windows lanes only');
  let office: OfficeReadinessPolicy | undefined;
  if (platforms.office !== undefined) try { office = parseOfficePolicy(platforms.office); } catch (e) { errors.push((e as Error).message); }
  const policy: ReadinessPolicy = {
    ...(office && { office }),
    windows: { required: new Set(winChecks as ReadinessCheckId[]), purposes: winPurposes },
    scratchHours: scratch('mission_scratch_stale_hours'), scratchMaxMiB: scratch('mission_scratch_max_mib'),
    gate: { on: g.on === true, purposes: strs(g.purposes), requireRow: { relay: rr.relay === true, permanent: rr.permanent === true, registryHealth: strs(rr.registry_health) } },
    sweep: {
      ...(typeof sw.alarm_file === 'string' && /^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_.-]+)*$/u.test(sw.alarm_file) && !sw.alarm_file.split('/').includes('..') && { alarmFile: sw.alarm_file }),
      recoveryDebounceS: sw.recovery_debounce_s === undefined ? 120
        : Math.min(3600, Math.max(1, Math.floor(num(sw.recovery_debounce_s, 'sweep.recovery_debounce_s', errors)))),
      concurrency: Math.max(1, Math.floor(num(sw.concurrency, 'sweep.concurrency', errors, 1))), probeTimeoutS: num(sw.probe_timeout_s, 'sweep.probe_timeout_s', errors, 1), askAgainAfterS: num(sw.ask_again_after_s, 'sweep.ask_again_after_s', errors, 1), verdictHoldS: num(sw.verdict_hold_s, 'sweep.verdict_hold_s', errors, 1), endsWithinS: num(sw.ends_within_s, 'sweep.ends_within_s', errors, 1), startWithinS: num(sw.start_within_s, 'sweep.start_within_s', errors, 1), cleanupTimeoutS: num(sw.cleanup_timeout_s, 'sweep.cleanup_timeout_s', errors, 1), pathPrefix },
    required, when,
    serverBunVersion: serverBunPolicy().version,
    serverBunRepairFailuresBeforeReplace: serverBunPolicy().repairFailuresBeforeReplace,
    nodeMinMajor: num(ck('node').min_major, 'checks.node.min_major', errors, 1),
    maxRepoLagH: required.has('repo_fresh')
      ? Math.min(8760, Math.max(1, num(ck('repo_fresh').max_lag_h, 'checks.repo_fresh.max_lag_h', errors, -Infinity))) : Infinity,
    ...(ck('repo_fresh').stop_min !== undefined && { mainCopy: {
      refreshMin: num(ck('repo_fresh').refresh_min, 'checks.repo_fresh.refresh_min', errors, 1), refreshMerges: num(ck('repo_fresh').refresh_merges, 'checks.repo_fresh.refresh_merges', errors, 1),
      stopMin: num(ck('repo_fresh').stop_min, 'checks.repo_fresh.stop_min', errors, 1) } }),
    repoPaths, native, gateRuntimeFiles, toolchainBinaries,
    minFreeGb: room.classes.fixed.stop_gb, room,
    dataMount,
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

/** Starting `eln` takes 2 to 11 s on a busy spot. Asked one after another, four starts used most of the probe's time limit (12-23: 14 to 32 s of 40).
 *  Lines started this way run at the same time, and `wait` stands before the last line, so the probe still reports everything it asked. */
const aside = (script: string): string => `{\n${script}\n} &`;

/** The probe — ONE ssh command run by the host's own shell (zsh on macOS · bash on Linux), with the pregate PATH prefix. Every line
 *  `key=value`. Only policy words are spliced in (parseReadinessPolicy refused anything else). Pure.
 *  `also` = further lines that start `eln` (a spot's relay check). */
export function probeScript(p: ReadinessPolicy, tags: readonly string[] = [], also: readonly string[] = []): string {
  // SPOT-IMAGE-NODE-PTY-MISSING: one node per module — a fail names the modules that did not load (native=fail:a,b)
  const native = p.native.map(m => `(cd "$M" && node -e "require('${m}');" >/dev/null 2>&1) || X="$X,${m}"`).join('; ');
  return [
    `PATH="${p.sweep.pathPrefix}:$PATH"; export PATH`,
    // zsh ends the whole probe at a pattern that matches no file; bash keeps the pattern. 12-29: no Mac answered past such a line for two days.
    '[ -z "$ZSH_VERSION" ] || setopt nonomatch',
    'echo "os=$(uname -s)"; echo "arch=$(uname -m)"',
    'echo "bun=$(bun --version 2>/dev/null | head -1)"',
    'echo "server_bun=$("$HOME/.bun/bin/bun" --version 2>/dev/null | head -1)"',
    'echo "node=$(node --version 2>/dev/null | head -1)"',
    'echo "git=$(git --version 2>/dev/null | head -1)"',
    'if command -v tailscale >/dev/null 2>&1; then tailscale status >/dev/null 2>&1 && echo tailnet=ok || echo tailnet=down; elif [ -x /Applications/Tailscale.app/Contents/MacOS/Tailscale ]; then /Applications/Tailscale.app/Contents/MacOS/Tailscale status >/dev/null 2>&1 && echo tailnet=ok || echo tailnet=down; else echo tailnet=absent; fi',
    `${checkoutScript(p.repoPaths)}; echo "repo=$R"`,
    `mirror="$HOME/${GATE_POOL_MIRROR_PATH}"; ` + 'if [ ! -e "$mirror" ] && [ ! -L "$mirror" ]; then echo mirror_clean=ok; elif [ -f "$mirror/HEAD" ] && [ -d "$mirror/objects" ] && [ -d "$mirror/refs" ] && [ "$(git -C "$mirror" rev-parse --is-bare-repository 2>/dev/null)" = true ]; then echo mirror_clean=ok; else echo mirror_clean=invalid; fi',
    `repo="$R"; if [ -n "$repo" ] && ${SOURCE_MANAGED_DIR_CHECK} && ${SOURCE_MANAGED_MARK_CHECK}; then echo source_managed=ok; else echo source_managed=unmanaged-or-worktree; fi`,
    // zsh on the Macs keeps `history` for itself: setting it ends the whole probe.
    'whole=ok; hist=ok; if [ -z "$R" ]; then whole=unknown; hist=unknown; else G=$(git -C "$R" rev-parse --absolute-git-dir 2>/dev/null) || { whole=unknown; hist=unknown; }; if [ -n "$G" ]; then for D in "$G" "$mirror"; do if [ "$D" = "$mirror" ] && [ ! -e "$D" ]; then continue; fi; if [ ! -d "$D/objects/pack" ]; then whole=unknown; else stale=$(find "$D/objects/pack" -type f \\( -name "tmp_pack_*" -o -name "*.lock" \\) -mmin +10 -print 2>/dev/null) || whole=unknown; [ -z "$stale" ] || whole=unfinished-pack; fi; done; if [ -d "$mirror" ]; then main=$(git -C "$mirror" rev-parse --verify refs/heads/main 2>/dev/null) && git -C "$mirror" cat-file -e "$main^{commit}" 2>/dev/null || whole=missing-main; else main=$(git -C "$R" rev-parse --verify refs/remotes/origin/main 2>/dev/null) && git -C "$R" cat-file -e "$main^{commit}" 2>/dev/null || whole=missing-main; fi; if [ -e "$G/shallow" ]; then [ -r "$G/shallow" ] || hist=unknown; while IFS= read -r commit; do git -C "$R" cat-file -e "$commit^{commit}" 2>/dev/null || hist=missing-commit; done < "$G/shallow" || hist=unknown; fi; fi; fi; echo "source_whole=$whole"; echo "history_whole=$hist"',
    mainCopyProbe,
    'if [ -n "$R" ] && [ -n "$(git -C "$R" config user.name)" ] && [ -n "$(git -C "$R" config user.email)" ]; then echo git_identity=ok; else echo git_identity=missing; fi',
    'for tool in gh codex; do if command -v "$tool" >/dev/null 2>&1; then echo "$tool=ok"; else echo "$tool=missing"; fi; done',
    ...(p.toolchainBinaries.filter(b => b !== 'node' && b !== 'bun' && b !== 'git').length
      ? [`for tool in ${p.toolchainBinaries.filter(b => b !== 'node' && b !== 'bun' && b !== 'git').join(' ')}; do if command -v "$tool" >/dev/null 2>&1; then echo "tool_\${tool}=ok"; else echo "tool_\${tool}=missing"; fi; done`]
      : []),
    // node_modules are judged in the SAME checkout the work runs in (the first one found) — never borrowed from another directory
    'if [ -n "$R" ]; then echo "head_epoch=$(git -C "$R" show -s --format=%ct HEAD 2>/dev/null)"; fi',
    'M=; if [ -n "$R" ] && [ -d "$R/node_modules" ]; then M="$R"; fi; echo "modules=$M"',
    // RESOURCE-READINESS-CONTRACT role checks (judged by the contract's probe registry · a lane asks for them by name)
    'if [ -n "$R" ]; then echo "work_tree=$(git -C "$R" rev-parse --is-inside-work-tree 2>/dev/null)"; echo "origin_url=$(git -C "$R" remote get-url origin 2>/dev/null | head -1)"; echo "git_name=$(git -C "$R" config user.name 2>/dev/null | head -1)"; echo "git_email=$(git -C "$R" config user.email 2>/dev/null | head -1)"; fi',
    // Values that belong to one tree but sit in the config every worktree shares: something wrote there from outside its own repository
    // A separate git directory has no reliable reverse pointer: only a configured checkout proves it is not a bare hub.
    `if [ -n "$R" ]; then C="$(git -C "$R" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)/config"; P=; [ -n "$(git config --file "$C" --get core.worktree 2>/dev/null)" ] && P="$P,core.worktree"; if [ "$(git config --file "$C" --type=bool --get core.bare 2>/dev/null)" = true ]; then case "$C" in */.git/config) B=1;; *) B=; { [ -e "$R/.git" ] && [ "$(git -C "$R" rev-parse --path-format=absolute --git-dir 2>/dev/null)/config" = "$C" ]; } && B=1; for d in ${p.repoPaths.map(d => `"$HOME/${d}"`).join(' ')}; do [ -e "$d/.git" ] && [ "$(git -C "$d" rev-parse --path-format=absolute --git-dir 2>/dev/null)/config" = "$C" ] && B=1; done;; esac; { [ -n "$B" ] || [ "$(git config --file "$C" --type=bool --get extensions.worktreeConfig 2>/dev/null)" = true ]; } && P="$P,core.bare"; fi; echo "git_shared_stray=\${P#,}"; fi`,
    ...[missionLaunchProbe, ...also,
      // A spot's relay is measured with its brain login (normalize.ts brainProbe). A fixed host can hold a relay session too.
      ...(tags.includes('billing:spot') ? [] : ['eln brain relay status --json >/dev/null 2>&1 && echo relay_session=ok']),
    ].map(aside),
    // read by itself, so it is one line of its own
    '{', 'eln_line=$( (eln --version || elanous --version) 2>/dev/null | head -1); echo "eln_version=${eln_line%% *}"; echo "eln_sha=${eln_line##* }"', '} &',
    // gate_runtime: every file present → ok · else the missing ones (policy words only · validated above)
    `G=; for f in ${p.gateRuntimeFiles.map(f => `"$HOME/${f}"`).join(' ') || '""'}; do [ -n "$f" ] && [ ! -f "$f" ] && G="$G,\${f#$HOME/}"; done; if [ ${p.gateRuntimeFiles.length} -gt 0 ] && [ -z "$G" ]; then echo gate_runtime=ok; else echo "gate_runtime=missing:\${G#,}"; fi`,
    `if [ -n "$M" ] && command -v node >/dev/null 2>&1; then X=; ${native || ':'}; if [ -z "$X" ]; then echo native=ok; else echo "native=fail:\${X#,}"; fi; else echo native=skip; fi`,
    ...resourceProbes.filter(probe => probe !== missionLaunchProbe).map(probe => probe === brainLoginProbe && tags.includes('brain:grok') ? grokLoginProbe() : probe),
    missionScratchProbe(p.scratchHours),
    'echo "disk_percent=$(df -Pk "$HOME" 2>/dev/null | awk \'NR==2 {print int($5)}\')"',
    `echo "disk_free_kb=$(${WORK_DISK_FREE_KB})"`,
    'if [ -r /proc/meminfo ]; then echo "mem_total_kb=$(awk \'/^MemTotal:/ {print $2}\' /proc/meminfo)"; else echo "mem_total_kb=$(( $(sysctl -n hw.memsize 2>/dev/null || echo 0) / 1024 ))"; fi',
    'echo "sudo=$(sudo -n true 2>/dev/null && echo yes || echo no)"',
    'wait',
    'echo "epoch=$(date +%s)"',
  ].join('\n');
}

/** Pure: the probe's `key=value` lines. */
export function parseProbe(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) { const m = /^([A-Za-z0-9_.+-]+(?::[a-z0-9_-]+)?)=(.*)$/u.exec(line.trim()); if (m) out[m[1]!] = m[2]!.trim(); }
  return out;
}

export interface CheckResult { readonly id: ReadinessCheckId; readonly ok: boolean; readonly value: string; readonly required: boolean }

/** Pure: judge one probe. `answered` = the ssh probe ran (a transport failure is the liveness pulse's, not a readiness verdict).
 *  `skewS` = |remote epoch − the HQ's clock at the probe midpoint| · null = unmeasured. */
export function judgeReadiness(probe: Record<string, string>, p: ReadinessPolicy, skewS: number | null, tipEpoch: number | null = null,
  role: { hqVersion: string | null; maxPatchLag: number; mirrorMaxMainAgeS?: number; missedBuild?: string; main?: MainLine | null; mostFresh?: boolean } = { hqVersion: null, maxPatchLag: 0 }, moment: ReadinessMoment = 'sweep'): { verdict: 'ready' | 'not-ready'; checks: CheckResult[]; failed: string[]; passed: string[]; repoLagH?: number; toolchain?: ToolchainFacts } {
  const requiredAt = (id: ReadinessCheckId) => p.required.has(id) && (p.when?.[id]?.includes(moment) ?? true);
  const r = (id: ReadinessCheckId, ok: boolean, value: string): CheckResult => ({ id, ok, value, required: requiredAt(id) });
  const kb = (k: string): number | null => { const v = Number(probe[k]); return probe[k] !== undefined && probe[k] !== '' && Number.isFinite(v) ? v : null; };
  const major = nodeMajor(probe.node);
  const free = kb('disk_free_kb'); const mem = kb('mem_total_kb');
  const head = kb('head_epoch');
  const behind = p.mainCopy ? behindMain(probe, role.main) : null;
  const lag = tipEpoch && head && head > 0 ? Math.max(0, tipEpoch - head) / 3600 : null;
  const readings = { ...probe,
    root_disk: (kb('root_free_kb') ?? -1) >= p.minFreeGb * 1048576 ? 'ok' : 'low or unmeasured',
    pod_capacity: probe.pod_host === 'ok' && (kb('docker_bytes') ?? -1) >= (p.podMinGb ?? Infinity) * 1073741824 ? 'ok' : 'missing or undersized',
  };
  const checks: CheckResult[] = [
    r('ssh', probe.epoch !== undefined, probe.epoch !== undefined ? 'answered' : 'no probe answer'),
    r('tailnet', probe.tailnet === 'ok', probe.tailnet || 'unmeasured'),
    r('bun', !!probe.bun, probe.bun || 'missing'),
    // Only a measured other version closes a server. An unread one is neither passed nor failed: a server is not taken out of work for a gap in a reading.
    { ...r('server_bun', probe.server_bun === p.serverBunVersion, `${probe.server_bun || 'unmeasured'} (required ${p.serverBunVersion})`), required: requiredAt('server_bun') && !!probe.server_bun },
    r('node', major !== null && major >= p.nodeMinMajor, probe.node ? `${probe.node} (min ${p.nodeMinMajor})` : 'missing'),
    r('git', !!probe.git, probe.git || 'missing'),
    r('mirror_clean', probe.mirror_clean === 'ok', probe.mirror_clean || 'unknown'),
    r('source_managed', probe.source_managed === 'ok', probe.source_managed || 'unknown'),
    r('source_whole', probe.source_whole === 'ok', probe.source_whole || 'unknown'),
    r('history_whole', probe.history_whole === 'ok', probe.history_whole || 'unknown'),
    r('repo', !!probe.repo, probe.repo || `none of ${p.repoPaths.join(' · ')}`),
    ...(!p.required.has('repo') || !probe.repo ? [] : [
      // Closed only when most other copies are fresh: when all are old the fault is HQ's sending, and old work is better than none.
      behind && p.mainCopy ? { ...r('repo_fresh', behind.merges === 0 || behind.minutes <= p.mainCopy.stopMin, `its main is ${behind.minutes} min and ${behind.merges} merges behind (max ${p.mainCopy.stopMin} min)`), ...(role.mostFresh === false && { required: false }) }
        : tipEpoch === null ? { ...r('repo_fresh', false, 'unmeasured — HQ origin/main tip unavailable'), required: !!p.windows && p.required === p.windows.required && requiredAt('repo_fresh') }
        : r('repo_fresh', lag !== null && lag <= p.maxRepoLagH,
          lag === null ? 'checkout HEAD unavailable' : `${lag.toFixed(1)} h behind origin/main (max ${p.maxRepoLagH} h)`),
    ]),
    r('node_modules', probe.native === 'ok' || (!p.native.length && !!probe.modules), probe.modules ? `${probe.modules} native ${probe.native ?? '?'}` : 'no node_modules'),
    // SPOT-READY-REQUIRES-DEPS-INSTALLED: native modules are required, so a missing pty_spawn line is a failed check
    // (the probe used to print nothing when node_modules was absent, and the lane then treated it as unmeasured).
    // The native list is for POSIX gate hosts, not the separate Windows base policy.
    // Require the PTY probe only when native dependencies are required by the policy.
    ...(p.required.has('node_modules') && p.native.includes('node-pty') && (!p.windows || p.required !== p.windows.required) ? [{ ...r('pty_spawn', probe.pty_spawn === 'ok', probe.pty_spawn || 'unmeasured (node_modules or node-pty missing)'), required: !p.terminalByLane }] : []),
    r('disk', free !== null && free / 1048576 >= p.minFreeGb, free !== null ? `${Math.round(free / 1048576)} GB free (min ${p.minFreeGb})` : 'unmeasured'),
    r('memory', mem !== null && mem / 1048576 >= p.minTotalGb, mem !== null ? `${Math.round(mem / 1048576)} GB (min ${p.minTotalGb})` : 'unmeasured'),
    r('clock', skewS !== null && skewS <= p.maxSkewS, skewS !== null ? `${Math.round(skewS)} s skew (max ${p.maxSkewS})` : 'unmeasured'),
    // role checks: the contract's probe registry judges them · never part of the base verdict (required false)
    ...Object.values(PROBES).flatMap(fn => (fn === 'base' ? [] : [fn(readings, role)])).map(c => ({ ...c, required: requiredAt(c.id) })),
  ];
  if (p.windows && p.required === p.windows.required) {
    checks.push(r('platform', probe.os === 'Windows' && !!probe.arch && probe.platform_tag === 'ok', probe.platform_tag === 'missing' ? 'Add os:windows tag and remeasure' : probe.os || 'unmeasured'));
    if (probe.pty_spawn !== undefined) checks.push({ ...r('pty_spawn', probe.pty_spawn === 'ok', probe.pty_spawn || 'unmeasured'), required: true });
    for (const id of ['claude', 'agy', 'defender', 'long_paths'] as const)
      checks.push(r(id, probe[id] === 'ok', probe[id] || 'unmeasured'));
  }
  const failed = checks.filter(c => c.required && !c.ok).map(c => c.id);
  const verdict = failed.length ? 'not-ready' : 'ready';
  const passed = [...(verdict === 'ready' ? ['base'] : []), ...checks.filter(c => c.ok).map(c => c.id)];
  const toolchain = judgeToolchain(probe, p, major);
  return { verdict, checks, failed, passed, ...(behind ? { repoLagH: Number.isFinite(behind.minutes) ? Math.floor(behind.minutes / 30) / 2 : 8760 } : lag !== null && { repoLagH: lag }), ...(toolchain ? { toolchain } : {}) };
}

function judgeToolchain(probe: Record<string, string>, p: ReadinessPolicy, nodeMaj: number | null): ToolchainFacts | undefined {
  if (!p.toolchainBinaries.length && !p.sceneToolsUnreadable?.length) return undefined;
  const tools: Record<string, boolean> = {};
  const errors: Record<string, string> = {};
  if (p.sceneToolsUnreadable?.length) errors.sceneToolInventory = p.sceneToolsUnreadable.join(', ');
  for (const bin of p.toolchainBinaries) {
    if (bin === 'node') {
      tools.node = nodeMaj !== null && nodeMaj >= p.nodeMinMajor;
      if (probe.node && nodeMaj === null) errors.node = probe.node;
    } else if (bin === 'bun' || bin === 'git') {
      const raw = probe[bin];
      const err = !!raw && /^(?:error:|unknown$)/iu.test(raw);
      tools[bin] = !!raw && !err;
      if (err) errors[bin] = raw;
    } else {
      const raw = probe[`tool_${bin}`];
      if (raw === 'ok') tools[bin] = true;
      else if (raw === 'missing') tools[bin] = false;
      else {
        tools[bin] = false;
        errors[bin] = raw || 'unmeasured';
      }
    }
  }
  return { tools, ...(Object.keys(errors).length ? { errors } : {}) };
}

/** What a placement reader knows of a host (resource fact fields). */
export interface ReadinessHostFact {
  readonly host: string;
  readonly preemptible?: boolean;
  /** a paid cloud VM (resource fact) — with a non-relay kind it is a fixed-vm (resource-readiness.yaml) */
  readonly paid?: boolean;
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

/** DISK-LADDER-ONE-TABLE: a host needs the free disk its class needs (host-room.yaml), not one number for all. 12-24: a Mac with 22 GB left was
 *  judged against 30 GB while its class stops at 50. A host that failed on it passes again a little above the line. */
export const withDiskLine = (p: ReadinessPolicy, f: ReadinessHostFact): ReadinessPolicy =>
  ({ ...p, terminalByLane: !f.paid && !f.preemptible && !isSpotFact(f), minFreeGb: stopGb({ paid: f.paid ?? false, preemptible: f.preemptible, tags: f.tags }, p.room, !!f.readiness?.failed.includes('disk')) });

/** What a host's row says about its health while its current readiness is «not-ready» · null = nothing. The row said «healthy» for an hour on
 *  12-24 while the same row's readiness said «not-ready: disk». Read back by its first words, so only this reason is lifted. */
export function notReadyNote(meta: Readonly<Record<string, unknown>> | undefined): string | null {
  const row = readinessCurrent({ readiness: readinessRowOf(meta?.readiness),
    ...(typeof meta?.registryHealthAt === 'string' && { registryHealthAt: meta.registryHealthAt }), ...(typeof meta?.registryHealthRevision === 'number' && { registryHealthRevision: meta.registryHealthRevision }) });
  return row?.verdict === 'not-ready' && meta?.hq !== true ? `${NOT_READY}${row.failed.join(', ') || 'unknown'}`.slice(0, 160) : null;
}

/** THE admission check (resource-facts eligibility): why this host may not take `purpose` work yet · null = admitted. Pure. */
export function readinessBlocks(f: ReadinessHostFact, purpose: string, p: ReadinessPolicy | null, done: OnboardDone | null, contract: ReadinessContract | null = null, nowMs = Date.now()): string | null {
  if (p && !p.gate.on) return null;
  if (p?.office && isOfficePc(f.tags, p.office)) return officeBlocks(f, readinessCurrent(f), purpose, p.office, p.gate.requireRow.registryHealth, nowMs);
  if (!isWindowsHost(f.tags) && f.readiness?.failed.includes('platform')) return 'readiness platform tag required: os:windows';
  if (isWindowsHost(f.tags)) {
    const win = p?.windows;
    if (!win || !win.purposes.includes(purpose) || ['pregate', 'tsc', 'full-gate'].includes(purpose)) return 'readiness Windows purpose not allowed: ' + purpose;
    const row = readinessCurrent(f);
    const base = baseBlocks(f, purpose, p!, done, true);
    return base ?? (!row ? 'readiness Windows unmeasured' : null)
      ?? (win.required.size && [...win.required].some(id => !row?.passed?.includes(id)) ? 'readiness Windows checks unmeasured' : null)
      ?? lifecycleBlocks(hostKindOf(f, done), row, f.registryHealth, contract, nowMs);
  }
  // RESOURCE-READINESS-CONTRACT: a lane the contract names requires base (when listed) ⊕ its role checks, gate purposes or not
  if (workerMarket(f) === 'spot') {
    // A relay body receives work from HQ. It never needs the account host's local logins.
    if (purpose === 'review' && readinessCurrent(f)?.passed?.includes('relay_status')) {
      purpose = 'relay-review';
    }
    const extra = purpose === 'ta-launch' ? 'spot-fleet'
      : ['test-run', 'tsc', 'pregate', 'full-gate'].includes(purpose) ? 'spot-shard' : null;
    // READINESS-NEW-CHECK-CANARY: a spot lane the rollout has not promoted yet (no live evidence) is information, not a hold.
    if (extra && laneRequires(contract, extra).size) {
      const row = readinessCurrent(f);
      if (!row?.passed) return 'readiness ' + extra + ' unmeasured';
      const why = laneBlocks(row, extra, contract);
      if (why) return why;
      if (purpose === 'ta-launch') {
        const auth = ['brain-account', 'relay'].some(lane => laneRequires(contract, lane).size && !laneBlocks(row, lane, contract));
        if (!auth) return 'readiness spot-fleet: Codex login or authenticated relay required';
        // The route verifies the hand role, including the single image-proof ticket.
        purpose = extra;
      }
    }
  }
  if (purpose === 'hand-placement' && hostKindOf(f, done) === 'spot-vm') {
    purpose = 'spot-hand';
    if (!readinessCurrent(f)?.passed || !laneRequires(contract, purpose).has('base'))
      return 'readiness spot-hand unmeasured';
  }
  const req = laneRequires(contract, purpose);
  if (!p || !p.gate.on || !(p.gate.purposes.includes(purpose) || req.has('base') || req.size > 0 || ROLE_LANES[purpose])) return null;
  const base = baseBlocks(f, purpose, p, done, req.has('base'));
  // SPOT-FIXED-READINESS-DIFF: a ready verdict is trusted only within its kind's lifecycle (spot short · reclaim voids at once)
  const kind = hostKindOf(f, done);
  const row = readinessCurrent(f);
  const missing = contract?.hostLanes?.get(kind)?.includes(purpose)
    ? missingCapabilities(contract.promoted?.get(kind) ?? [], row?.passed ?? [], kind === 'spot-vm' ? 'spot' : kind === 'host' ? 'local' : 'fixed', contract) : undefined;
  return base ?? lifecycleBlocks(kind, row, f.registryHealth, contract, nowMs)
    ?? (missing?.length ? `readiness ${kind}: ${missing.join(',')} not passed` : null)
    ?? laneBlocks(readinessCurrent(f), purpose, contract) ?? roleLaneBlocks(readinessCurrent(f), purpose, p);
}

/** Information only (never an admission refusal): the kind checks this host's current readiness row has not passed · null = none. Pure. */
export function readinessHostCheckGaps(f: ReadinessHostFact, done: OnboardDone | null, contract: ReadinessContract | null): string | null {
  const kind = hostKindOf(f, done);
  const row = readinessCurrent(f);
  const missing = row?.passed ? contract?.hostChecks?.get(kind)?.filter(id => !row.passed!.includes(id)) : undefined;
  return missing?.length ? `readiness ${kind}: ${missing.join(',')} not passed` : null;
}

/** Pure: the resource-readiness kind of a host (spot-vm · fixed-vm · host) — relay by onboard.done, else ledger facts. */
export function hostKindOf(f: ReadinessHostFact, done: OnboardDone | null): HostKind {
  const relay = done ? onboardKindOf(f, done).kind === 'relay' : isSpotFact(f);
  const tier = billingTier(f.tags);
  return resourceKindOf(tier ? tier === 'spot' : relay, tier ? tier === 'fixed' : f.paid);
}

/** Why a rented server goes only when no work runs on it: it computes well, only its Bun is another one. */
export const SERVER_BUN_REPLACE = 'server_bun repair failed';

/** SPOT-READINESS-REPLACE · pure: the hosts whose kind's lifecycle says «replace» (spot-vm) and whose CURRENT readiness says so —
 *  not-ready for ≥ replace_after_min (the row's `at` = when that verdict was first written · an unchanged verdict is not rewritten) or
 *  a reclaim registry health → host → why. guardian-spot-workers returns them and its launch side refills the demand. */
export function readinessReplaceOf(hosts: readonly ReadinessHostFact[], done: OnboardDone | null, contract: ReadinessContract | null, nowMs: number): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of hosts) {
    const kind = hostKindOf(f, done);
    const l = contract?.lifecycle?.get(kind);
    if (!l || l.onNotReady !== 'replace') continue;
    if (f.registryHealth && l.reclaimHealth.includes(f.registryHealth)) { out[f.host] = `${kind} registry health ${f.registryHealth} (reclaimed or going away)`; continue; }
    const r = readinessCurrent(f);
    if (!r || r.verdict !== 'not-ready') continue;
    if (r.failed.length === 1 && r.failed[0] === 'server_bun') { // everything else is well: it is repaired first, however long it is not ready
      if ((r.serverBunRepairFailures ?? 0) >= serverBunPolicy().repairFailuresBeforeReplace)
        out[f.host] = `${SERVER_BUN_REPLACE} ${r.serverBunRepairFailures} times (${r.reason ?? 'version mismatch'})`;
      continue;
    }
    if (l.replaceAfterMin === undefined) continue;
    const ageMin = (nowMs - Date.parse(r.notReadySince ?? r.at)) / 60_000;
    if (Number.isFinite(ageMin) && ageMin >= l.replaceAfterMin) out[f.host] = `${kind} not-ready ${Math.floor(ageMin)}m ≥ ${l.replaceAfterMin}m (${r.failed.join(',') || 'not-ready'})`;
  }
  return out;
}

/** Pure: what to do with a host that is not ready (or whose verdict its lifecycle voided) — spot-vm = replace · fixed-vm/host = repair
 *  (then the machine life graph). The repair/replace actors (HOST-READINESS-AUTO-REPAIR · SPOT-RECRUIT-REPAIR-REPLACE) read this. */
export function readinessRemedy(f: ReadinessHostFact, done: OnboardDone | null, contract: ReadinessContract | null): { kind: HostKind; remedy: NotReadyRemedy; via?: string } {
  const kind = hostKindOf(f, done);
  return { kind, ...notReadyRemedy(kind, contract) };
}

/** READINESS-ROLE-LANE-NOT-VERDICT: the lane each contract role guards (the fleet lane is the contract's fleet-worker kind — a spot
 *  fleet worker ships through HQ and needs no gh). Only rows written with `passed` are judged (a transition row is left to base). Pure. */
const ROLE_LANES: Readonly<Record<string, readonly string[]>> = { 'hand-placement': ['hand'], review: ['review'], 'release-prepare': ['release-host', 'release-absorb'] };
function roleLaneBlocks(row: ReadinessRow | undefined, purpose: string, p: ReadinessPolicy): string | null {
  if (!row?.passed) return null;
  const need = [...new Set((ROLE_LANES[purpose] ?? []).flatMap(role => p.roleChecks?.[role] ?? []))];
  const missing = need.filter(id => !row.passed!.includes(id));
  return missing.length ? `readiness ${purpose}: role check ${missing.join(',')} not passed (resource-readiness.yaml roles)` : null;
}

function baseBlocks(f: ReadinessHostFact, purpose: string, p: ReadinessPolicy, done: OnboardDone | null, contractBase: boolean): string | null {
  if (!p.gate.purposes.includes(purpose) && !contractBase) return null;
  // a returning host (registry health onboarding) is held whatever an earlier row said — a verdict from before it left is no measurement
  // of the machine that came back; the onboard door lifts the health once the fresh probe ⊕ one real job passed
  if (f.registryHealth && p.gate.requireRow.registryHealth.includes(f.registryHealth)) return `readiness held (registry health ${f.registryHealth} · earlier verdicts void until re-onboarded)`;
  const r = readinessCurrent(f);
  // A ready row from before a check was added stays ready: the next sweep measures the new check.
  if (r) return r.verdict === 'ready' ? null : `readiness ${r.verdict}${r.failed.length ? `: ${r.failed.join(',')}` : ''}${r.reason ? ` (${r.reason})` : ''}`;
  if (f.readiness) return `readiness void (measured ${f.readiness.at} · before the registry health changed at ${f.registryHealthAt} — a fresh probe decides)`;
  const kind = done ? onboardKindOf(f, done).kind : (isSpotFact(f) ? 'relay' : 'permanent');
  if (kind === 'relay' ? p.gate.requireRow.relay : p.gate.requireRow.permanent) return `readiness unmeasured (new ${kind} host · GUARDIAN readiness sweep pending)`;
  return null;
}

/** Pure: a world-registry meta.readiness value read back (anything malformed = absent). */
export function readinessRowOf(v: unknown): ReadinessRow | undefined {
  if (!isObj(v)) return undefined;
  const verdict = v.verdict === 'ready' || v.verdict === 'not-ready' ? v.verdict : null;
  if (!verdict || typeof v.at !== 'string') return undefined;
  const tcRaw = isObj(v.toolchain) ? v.toolchain : null;
  const tcTools = tcRaw && isObj(tcRaw.tools)
    ? Object.fromEntries(Object.entries(tcRaw.tools).filter((e): e is [string, boolean] => typeof e[1] === 'boolean'))
    : null;
  const tcErrors = tcRaw && isObj(tcRaw.errors)
    ? Object.fromEntries(Object.entries(tcRaw.errors).filter((e): e is [string, string] => typeof e[1] === 'string' && e[1].length > 0))
    : null;
  const toolchain = tcTools ? { tools: tcTools, ...(tcErrors && Object.keys(tcErrors).length ? { errors: tcErrors } : {}) } : undefined;
  return { verdict, ...(typeof v.repoLagH === 'number' && { repoLagH: v.repoLagH }), at: v.at,
    ...(typeof v.notReadySince === 'string' ? { notReadySince: v.notReadySince } : {}),
    ...(typeof v.serverBunRepairFailures === 'number' && Number.isSafeInteger(v.serverBunRepairFailures) && v.serverBunRepairFailures >= 0 ? { serverBunRepairFailures: v.serverBunRepairFailures } : {}),
    failed: strs(v.failed), ...(Array.isArray(v.passed) ? { passed: strs(v.passed) } : {}), ...(v.kind === 'relay' || v.kind === 'permanent' ? { kind: v.kind } : {}),
    ...(typeof v.probeHealthRevision === 'number' ? { probeHealthRevision: v.probeHealthRevision } : {}),
    ...(typeof v.reason === 'string' ? { reason: v.reason } : {}),
    ...(typeof v.hqGeneration === 'number' && Number.isSafeInteger(v.hqGeneration) && v.hqGeneration >= 0 ? { hqGeneration: v.hqGeneration } : {}),
    ...(toolchain ? { toolchain } : {}) };
}

// ── live (policy files) ───────────────────────────────────────────────────────────────────────────────────────────────────
const REPO = resolve(import.meta.dir, '../../..');
export const readinessPolicyPath = (repo = REPO): string => join(repo, 'graphs', 'policies', 'host-readiness.yaml');
let cached: { info: string[]; at: number; path: string; contractPath: string; ledgerPath: string; stateDir: string; factsGen: number; policy: ReadinessPolicy | null; done: OnboardDone | null; contract: ReadinessContract | null } | null = null;
// Use the trigger's minute step as the lookahead. An unknown schedule must not suppress refreshes.
function sweepIntervalMs(): number {
  try {
    const trigger = readGraphFile(join(REPO, 'graphs/triggers/host-readiness.yaml'));
    const step = /^\*\/(\d+) \* \* \* \*$/u.exec(trigger.loop.trigger.cron);
    if (step) return Math.min(60, Math.max(1, Number(step[1]))) * 60_000;
  } catch { /* fall through to conservative refresh */ }
  warnOnce('unknown readiness sweep cadence — refreshing every measurement');
  return Infinity;
}

/** The live policy and the one relay host definition. A broken policy throws. */
export function loadReadinessPolicy(path = readinessPolicyPath()): ReadinessPolicy {
  const gate = liveReadinessGate(Date.now(), undefined, path);
  if (!gate.policy) throw new Error(`Readiness policy unreadable: ${path}`);
  return gate.policy;
}

type SceneInventory = { tools: string[]; unreadable: string[] };
const UNREAD_RETRY_MS = 60_000; // not-policy: the gate's own memory lasts as long
const sceneToolsByFiles = new WeakMap<PackFiles, Map<string, SceneInventory & { at: number }>>();
export function sceneToolInventory(packRoot = DEFAULT_SIM_WORLD_PACK_ROOT, files: PackFiles = diskPackFiles): SceneInventory {
  const root = resolve(packRoot);
  const installedRevision = arguments.length < 2 ? installedBuildMetadata()?.commit : undefined;
  const revision = installedRevision && !runsFromCheckout() ? installedRevision : undefined;
  const state = process.env.ELANOUS_STATE_DIR?.trim() || effectiveInstanceRoot();
  const cachePath = revision ? join(state, 'scene-tool-inventory.json') : undefined;
  const key = JSON.stringify([root, revision, cachePath]);
  let memo = sceneToolsByFiles.get(files);
  if (!memo) { memo = new Map(); sceneToolsByFiles.set(files, memo); }
  const prior = memo.get(key);
  if (prior && (!prior.unreadable.length || Date.now() - prior.at < UNREAD_RETRY_MS)) return { tools: [...prior.tools], unreadable: [...prior.unreadable] };
  if (cachePath) try {
    const saved: unknown = JSON.parse(readFileSync(cachePath, 'utf8'));
    if (isObj(saved) && saved.revision === revision && saved.root === root && Array.isArray(saved.tools)
      && saved.tools.every(tool => typeof tool === 'string' && /^[A-Za-z0-9][A-Za-z0-9._+-]*$/u.test(tool))) {
      const result = { tools: saved.tools as string[], unreadable: [] }; memo.set(key, { ...result, at: Date.now() }); return result;
    }
  } catch { /* Rebuild a missing or damaged cache. */ }
  const tools = new Set<string>();
  const unreadable = new Set<string>();
  let warnedScene = false;
  const warnScene = (path: string, error: unknown) => {
    unreadable.add(path);
    if (warnedScene) return;
    warnedScene = true;
    try { (require('../../debug/log.js') as typeof import('../../debug/log.js')).debug.log('host-readiness', 'scene-unreadable', { root, error: String(error).slice(0, 300) }, { level: 'warn' }); } catch { /* observe only */ }
  };
  const readPack = (path: string, world: string) => {
    try {
      const doc: unknown = parse(files.read(path));
      if (!isObj(doc) || doc.schema !== 1 || doc.world !== world || !Array.isArray(doc.scenarios)) throw new Error(`invalid pack: ${path}`);
      for (const row of doc.scenarios) {
        if (!isObj(row)) { warnScene(path, `invalid row: ${path}`); continue; }
        const found = sceneToolsField(row.tools);
        if (!found) { warnScene(path, `invalid tools: ${path}`); continue; }
        for (const tool of found) tools.add(tool);
      }
    } catch (error) { warnScene(path, error); }
  };
  const trackingFiles: PackFiles = { ...files, list(path) { try { return files.list(path); } catch (error) { warnScene(path, error); throw error; } },
    isFile(path) { try { return files.isFile(path); } catch (error) { warnScene(path, error); throw error; } } };
  try {
    if (!files.exists(root)) throw new Error(`missing pack root: ${root}`);
    for (const world of discoverSimWorldIds(root, trackingFiles)) {
      const old = join(root, `sim-world-${world}.yaml`);
      const shards = join(root, 'packs', world);
      if (files.exists(old)) readPack(old, world);
      if (files.exists(shards)) {
        try {
          const names = trackingFiles.list(shards).filter(name => name.endsWith('.yaml')).sort();
          const lower = new Set(names.filter(name => name === name.toLowerCase()));
          for (const name of names) if (name === name.toLowerCase() || !lower.has(name.toLowerCase())) readPack(join(shards, name), world);
        } catch (error) { warnScene(shards, error); }
      }
    }
  } catch (error) { if (!unreadable.size) warnScene(root, error); }
  const result = { tools: [...tools].sort(), unreadable: [...unreadable].sort() };
  memo.set(key, { ...result, at: Date.now() });
  if (cachePath && !result.unreadable.length) {
    const temp = `${cachePath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    try { mkdirSync(state, { recursive: true }); writeFileSync(temp, JSON.stringify({ revision, root, tools: result.tools })); renameSync(temp, cachePath); }
    catch { try { unlinkSync(temp); } catch { /* Nothing to clean up. */ } }
  }
  return { tools: [...result.tools], unreadable: [...result.unreadable] };
}

function readPolicy(path: string, scenes?: { root: string; files: PackFiles }): ReadinessPolicy {
  const { policy, errors } = parseReadinessPolicy(withOpsValuesText('host-readiness.yaml', readFileSync(path, 'utf8')));
  if (!policy) throw new Error(`host-readiness.yaml ${errors.join(' · ')}`);
  const inventory = scenes ? sceneToolInventory(scenes.root, scenes.files) : sceneToolInventory();
  return { ...policy, toolchainBinaries: [...new Set([...policy.toolchainBinaries, ...inventory.tools])], sceneToolsUnreadable: inventory.unreadable };
}
/** For the admission check: the live policy ⊕ onboard.done, null when unreadable (the gate then admits as before and says so once). */
export function liveReadinessGate(nowMs = Date.now(), snapshot?: readonly HostFact[], path = process.env.ELANOUS_HOST_READINESS_POLICY || readinessPolicyPath(), scenes?: { root: string; files: PackFiles }): { info?: string[]; policy: ReadinessPolicy | null; done: OnboardDone | null; contract?: ReadinessContract | null } {
  const contractPath = process.env.ELANOUS_RESOURCE_READINESS_POLICY || '';
  const ledgerPath = process.env.RESOURCE_FACTS_LEDGER || '';
  const stateDir = process.env.ELANOUS_STATE_DIR || '';
  const factsModule = !snapshot ? (require('../resource-facts/facts.js') as typeof import('../resource-facts/facts.js')) : null;
  const factsGen = factsModule ? factsModule.resourceFactsGeneration() : 0;
  if (!scenes && !snapshot && cached && cached.path === path && cached.contractPath === contractPath && cached.ledgerPath === ledgerPath && cached.stateDir === stateDir && cached.factsGen === factsGen && nowMs >= cached.at && nowMs - cached.at < 60_000) return cached;
  let policy: ReadinessPolicy | null = null; let done: OnboardDone | null = null; let contract: ReadinessContract | null = null;
  try { policy = readPolicy(path, scenes); } catch (e) { warnOnce(`host-readiness policy unreadable — gate off: ${(e as Error).message}`); }
  try { done = parseOnboardDone(readFileSync(join(REPO, 'graphs', 'policies', 'guardian-spot-workers.yaml'), 'utf8')).done; } catch { done = null; }
  try { contract = loadReadinessContract(); } catch (e) { warnOnce(`resource-readiness contract unreadable — role lanes held to base: ${(e as Error).message}`); }
  if (policy && contract) policy = { ...policy, lifecycle: contract.lifecycle, capabilityAge: contract.capabilityAge, podMinGb: contract.podMinGb, sweepIntervalMs: sweepIntervalMs() };
  const gate = policy && contract
    ? rollout(policy, contract, done, snapshot ?? factsModule!.resourceFacts().hosts, nowMs)
    : { policy, contract, done, info: [] };
  if (!scenes && !snapshot) cached = { at: nowMs, path, contractPath, ledgerPath, stateDir, factsGen, ...gate };
  return gate;
}
let warned = false;
function warnOnce(msg: string): void {
  if (warned) return; warned = true;
  try { (require('../../debug/log.js') as typeof import('../../debug/log.js')).debug.log('host-readiness', 'policy-unreadable', { msg: msg.slice(0, 300) }, { level: 'warn' }); } catch { /* observe only */ }
}
