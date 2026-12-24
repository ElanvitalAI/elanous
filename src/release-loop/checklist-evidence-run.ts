// CHECKLIST-E4-RUN-RECEIPT — the execution half of `release checklist evidence run <칸>`.
// HQ(임대 보유·좌석) 호스트는 bun test 를 돌리지 않는다. 시험은 넥서스 호스트 원장(#39165)에 등록된 시험 호스트로 ssh 로 보내고
// (gate-remote runOnRemote: HQ 와 같은 커밋 · 셸 없는 argv · 격리 우주), 그 호스트의 운영 logs.db 에 checklist.evidence.run 을 남긴다.
// 원장 쓰기(근거 한 줄)는 HQ 에 남는다 — 이 모듈은 실행·영수만 다룬다(OP #112782).
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { gitAt } from '../git-fs/smart-run.js';
import { spawnElanousSync } from '../instance/spawn-elanous.js';
import { gateRemoteHostCap, realGateRemoteRunner, resolveGateRemoteSettings, runOnRemote, type GateRemoteRunner, type GateRemoteSettings } from '../self-implement/gate-remote.js';
import { parseJobKinds } from '../kit/gate-desk/index.js';
import { CliUserError } from '../cli/cli-user-error.js';
import { scenePackagesAtCommit, type GitRead, type ScenePackagesAt } from '../ux-sim/sim-world/scene-packages.js';

// JUD #39237 ⓒ1: 칸 제목은 여러 자리가 쓰는 원장 텍스트다 — 셸로 돌리지 않는다. 시험 경로와 시뮬레이션 참조만 argv 로 허용한다.
const patternKeys = ['bun_test', 'test_path', 'sim_run', 'sim_elan', 'identifier', 'head_word', 'option_name'] as const;
type EvidencePatterns = Record<typeof patternKeys[number], RegExp>;
function compilePatterns(raw: unknown): EvidencePatterns {
  const patterns = {} as EvidencePatterns;
  for (const key of patternKeys) {
    const source = (raw as Record<string, unknown> | undefined)?.[key];
    if (typeof source !== 'string' || !source.trim()) throw new Error(`Missing evidence pattern: ${key}`);
    patterns[key] = new RegExp(`^(?:${source})$`, 'u');
  }
  return patterns;
}

/** JUDGE-E4-COMMAND-FROM-CONTRACT: the one spelling of a derived evidence command — the same shape SIM_RUN / the bun test branch of
 *  parseEvidenceRunCommand accept (callers still parse it: the registry and the path rules decide). */
export const simRunEvidenceCommand = (ref: string, cell: string): string => `eln sim run ${ref} --cell ${cell}`;
export const testEvidenceCommand = (paths: readonly string[]): string => `bun test ${paths.join(' ')}`;

/** JUDGE-DONEPROOF-UNSUPPORTED-FALLBACK: the options an evidence command may carry after `eln sim run <ref>` / `eln sim elan <agent>`.
 *  Each option takes one value: `identifier` = a scene/cell id token · a list = exactly one of those words. The values live in
 *  graphs/policies/judging.yaml `evidence_command` (a deterministic option is added there, not here). */
export type EvidenceOptionRule = 'identifier' | readonly string[];
/** EVIDENCE-RUN-TREE-SIM-FORM: words a sim evidence command may start with · `universe` = what the receipt records with the HEAD sha. */
export interface EvidenceSimHead { readonly head: string; readonly universe?: string }
export interface EvidenceCommandPolicy {
  readonly patterns: EvidencePatterns | null;
  readonly simRunOptions: Readonly<Record<string, EvidenceOptionRule>>; readonly simElanOptions: Readonly<Record<string, EvidenceOptionRule>>;
  /** Absent = the floor heads (`eln` only). */
  readonly simHeads?: readonly EvidenceSimHead[] }
/** The floor heads: `eln` only — a missing or malformed `sim_heads` list never admits another spelling. */
export const EVIDENCE_SIM_HEADS_FLOOR: readonly EvidenceSimHead[] = [{ head: 'eln' }];
/** Without valid policy patterns no command can run. */
export const EVIDENCE_COMMAND_POLICY_FLOOR: EvidenceCommandPolicy = { patterns: null, simRunOptions: {}, simElanOptions: { scene: 'identifier' }, simHeads: EVIDENCE_SIM_HEADS_FLOOR };
const judgingPolicyFile = fileURLToPath(new URL('../../graphs/policies/judging.yaml', import.meta.url));
const jobKindsPolicyFile = fileURLToPath(new URL('../../graphs/policies/job-kinds.yaml', import.meta.url));

/** SIM-RUNNER-WALL-CAP: the remote evidence run's wall cap = the e4-evidence kind's timeout_min (job-kinds.yaml). Before, the
 *  remote supervisor fell back to the 120-minute gate default while the desk reaped the job at 10+2 min and launched it
 *  again — 12-16 two runs of one cell overlapped on one host for 1h+ each. */
export function evidenceRunTimeoutMs(file: string = jobKindsPolicyFile): number {
  const kind = parseJobKinds(readFileSync(file, 'utf8')).kinds.get('e4-evidence');
  if (!kind) throw new Error(`job-kinds policy has no e4-evidence kind: ${file}`);
  return kind.timeoutMin * 60_000;
}
function optionRules(raw: unknown, patterns: EvidencePatterns): Record<string, EvidenceOptionRule> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out: Record<string, EvidenceOptionRule> = {};
  for (const [name, rule] of Object.entries(raw as Record<string, unknown>)) {
    if (!patterns.option_name.test(name)) return null;
    if (rule === 'identifier') out[name] = 'identifier';
    else if (Array.isArray(rule) && rule.length && rule.every(word => typeof word === 'string' && patterns.identifier.test(word))) out[name] = rule as string[];
    else return null;
  }
  return out;
}
function simHeads(raw: unknown, patterns: EvidencePatterns): EvidenceSimHead[] | null {
  if (!Array.isArray(raw) || !raw.length) return null;
  const out: EvidenceSimHead[] = [];
  for (const entry of raw as unknown[]) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
    const { head, universe, ...rest } = entry as Record<string, unknown>;
    if (Object.keys(rest).length || typeof head !== 'string' || !head.trim().split(/ +/u).every((word) => patterns.head_word.test(word))) return null;
    if (universe !== undefined && (typeof universe !== 'string' || !patterns.identifier.test(universe))) return null;
    out.push({ head: head.trim(), ...(universe !== undefined ? { universe } : {}) });
  }
  return out;
}
let policyMemo: { path: string; policy: EvidenceCommandPolicy } | null = null;
/** judging.yaml `evidence_command` · a missing, partial or malformed block falls back to the floor (never a wider allow-list). */
export function loadEvidenceCommandPolicy(path = judgingPolicyFile): EvidenceCommandPolicy {
  if (policyMemo?.path === path) return policyMemo.policy;
  let policy = EVIDENCE_COMMAND_POLICY_FLOOR;
  try {
    const block = (parse(readFileSync(path, 'utf8')) as { evidence_command?: Record<string, unknown> } | null)?.evidence_command;
    const patterns = compilePatterns(block?.patterns);
    // both maps must be declared and valid — a half block never widens the allow-list
    const simRunOptions = optionRules(block?.sim_run_options, patterns);
    const simElanOptions = optionRules(block?.sim_elan_options, patterns);
    // a missing or malformed heads list keeps `eln` only (never a wider spelling) · a malformed block is the whole floor
    if (simRunOptions && simElanOptions) policy = { patterns, simRunOptions, simElanOptions, simHeads: simHeads(block?.sim_heads, patterns) ?? EVIDENCE_SIM_HEADS_FLOOR };
  } catch { /* unreadable → floor */ }
  policyMemo = { path, policy };
  return policy;
}

/** `--name value` pairs against the rules · each option at most once · null = something outside the allow-list. */
function allowedOptions(tail: string, patterns: EvidencePatterns, rules: Readonly<Record<string, EvidenceOptionRule>>): string[] | { refused: string } {
  const tokens = tail.trim() ? tail.trim().split(/ +/u) : [];
  const argv: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < tokens.length; i += 2) {
    const flag = tokens[i]!; const raw = tokens[i + 1];
    const name = flag.startsWith('--') && patterns.option_name.test(flag.slice(2)) ? flag.slice(2) : undefined;
    const rule = name !== undefined && Object.hasOwn(rules, name) ? rules[name]! : undefined;
    if (!name || !rule) return { refused: `허용 밖 옵션: ${flag} (허용: ${Object.keys(rules).map(k => `--${k}`).join(' ') || '없음'} · graphs/policies/judging.yaml evidence_command)` };
    if (seen.has(name)) return { refused: `옵션이 두 번 나온다: ${flag}` };
    const value = raw?.replace(/^(['"])(.*)\1$/u, '$2');
    if (value === undefined || !patterns.identifier.test(value) || (rule !== 'identifier' && !rule.includes(value)))
      return { refused: `허용 밖 값: ${flag} ${raw ?? ''}`.trim() + (rule !== 'identifier' ? ` (허용: ${rule.join('|')})` : '') };
    seen.add(name);
    argv.push(flag, value);
  }
  return argv;
}

function matchSim(command: string, policy: EvidenceCommandPolicy) {
  if (!policy.patterns) return null;
  const words = command.trim().split(/ +/u);
  for (const head of policy.simHeads ?? EVIDENCE_SIM_HEADS_FLOOR) {
    const prefix = head.head.split(/ +/u);
    if (!prefix.every((word, i) => words[i] === word)) continue;
    const rest = words.slice(prefix.length).join(' ');
    const run = policy.patterns.sim_run.exec(rest)?.groups;
    if (run?.ref && run.tail !== undefined) return { head, run };
    const elan = policy.patterns.sim_elan.exec(rest)?.groups;
    if (elan?.agent && elan.tail !== undefined) return { head, elan };
  }
  return null;
}

export function simEvidenceHead(command: string, policy: EvidenceCommandPolicy = loadEvidenceCommandPolicy()): EvidenceSimHead | null {
  return matchSim(command, policy)?.head ?? null;
}

/** An allow-listed command as argv · a tree-form sim command (`bun bin/elanous.mjs sim run …`) reads as the same `eln sim run …`
 *  argv and carries the policy's `universe` word for the receipt. */
export function parseEvidenceRunCommand(command: string, policy: EvidenceCommandPolicy = loadEvidenceCommandPolicy()): { argv: string[]; universe?: string } | { refused: string } {
  // r1 must 2: the command is matched as written — one line, no control characters (a leading/trailing newline would let a
  // second command ride next to the allow-listed one once trimmed away).
  if (/[\u0000-\u001f\u007f]/u.test(command)) return { refused: '증거 명령은 한 줄이어야 한다(개행·제어 문자 0)' };
  const { patterns } = policy;
  if (!patterns) return { refused: 'Evidence command policy is missing or invalid' };
  const sim = matchSim(command, policy);
  const universe = sim?.head.universe !== undefined ? { universe: sim.head.universe } : {};
  if (sim?.run) {
    const ref = sim.run.ref!;
    const options = allowedOptions(sim.run.tail!, patterns, policy.simRunOptions);
    if ('refused' in options) return options;
    // The SimKit registry resolves both scene IDs and per-world shards from their YAML.
    try {
      const { resolveSimKitPackRef } = require('../ux-sim/simkit/pack-ref.js') as typeof import('../ux-sim/simkit/pack-ref.js');
      resolveSimKitPackRef(ref);
    } catch {
      return { refused: `등록된 시뮬레이션 장면 또는 샤드가 아니다: ${ref}` };
    }
    return { argv: ['eln', 'sim', 'run', ref, ...options], ...universe };
  }
  if (sim?.elan) {
    const agent = sim.elan.agent!;
    const options = allowedOptions(sim.elan.tail!, patterns, policy.simElanOptions);
    if ('refused' in options) return options;
    const index = options.indexOf('--scene');
    const scene = index < 0 ? undefined : options[index + 1];
    try {
      const { registeredScenes } = require('../ux-sim/elan-sim/run.js') as typeof import('../ux-sim/elan-sim/run.js');
      const files = registeredScenes(agent);
      if (!files.length) return { refused: `Unregistered Elan agent: ${agent}` };
      if (scene && !files.some(file => file.endsWith(`/${scene}.yaml`) || file.endsWith(`/${scene}.yml`)))
        return { refused: `Unregistered Elan scene: ${agent}/${scene}` };
    } catch {
      return { refused: `Cannot read Elan scene registry for ${agent}` };
    }
    return { argv: ['eln', 'sim', 'elan', agent, ...options], ...universe };
  }
  const paths = patterns.bun_test.exec(command.trim())?.groups?.paths?.split(/ +/u);
  if (!paths?.length) return { refused: 'Command does not match the evidence policy' };
  for (const path of paths) {
    if (!patterns.test_path.test(path)) return { refused: `저장소 안 상대 경로가 아니다(절대 경로·옵션 불가): ${path}` };
    if (path.split('/').includes('..')) return { refused: `«..» 경로는 허용하지 않는다: ${path}` };
  }
  return { argv: ['bun', 'test', ...paths] };
}

// ── workspace package: run a package's tests from that package directory ─────────────────────────
// 0.3.31 PWA-INTAKE-N1-N5A-N6A: apps/pwa 시험은 저장소 루트에서 돌리면 그 패키지의 의존성(apps/pwa/node_modules)을 못 찾는다.
// 경로 판정은 구조로 한다(OP #113166 ①: package.json 존재 · 문자열 정규식 0) — 경로에서 위로 올라가 루트 아래에서 처음 만나는 package.json 디렉터리.
export interface EvidencePackageFs { isFile: (path: string) => boolean; exists: (path: string) => boolean; realpath: (path: string) => string }
const nodePackageFs: EvidencePackageFs = {
  isFile: (path) => { try { return statSync(path).isFile(); } catch { return false; } },
  exists: (path) => existsSync(path),
  realpath: (path) => realpathSync(path),
};
/** The same view of `root`, read from the commit the test host will check out. A failed read throws: it is not an absent package. */
export function committedPackageFs(root: string, repo: string, commit: () => string | null): EvidencePackageFs {
  const typeOf = (path: string): string => {
    const at = relative(resolve(root), resolve(path)).split(sep).join('/');
    if (!at || at.startsWith('..')) return '';
    const r = gitAt(repo)(['--literal-pathspecs', 'ls-tree', commit() ?? '', '--', at]);
    if (r.status !== 0) throw new CliUserError(`Package folders are unreadable at the evidence commit: ${r.stderr.trim().slice(0, 200)}`);
    return r.stdout.split(' ')[1] ?? '';
  };
  return { isFile: (path) => typeOf(path) === 'blob', exists: (path) => typeOf(path) !== '', realpath: (path) => path };
}
/** The package's own lockfiles (bun text and binary forms): a package with one is installed on its own — the root has no workspaces. */
const PACKAGE_LOCKFILES = ['bun.lock', 'bun.lockb'] as const;
/** Install argv for a package whose dependencies are absent on the test host checkout (no shell · lockfile only). */
export const EVIDENCE_PACKAGE_INSTALL_ARGV = ['bun', 'install', '--frozen-lockfile'] as const;

/** Repo-relative directory of the nearest package.json at or above `path`, below the repo root (the root package.json never counts); null = root. */
export function owningPackageDir(root: string, path: string, fs: EvidencePackageFs = nodePackageFs): string | null {
  const top = resolve(root);
  for (let dir = resolve(top, path); dir !== top && dir.startsWith(`${top}${sep}`); dir = dirname(dir)) {
    if (fs.isFile(join(dir, 'package.json'))) return relative(top, dir);
  }
  return null;
}

export type EvidenceRunPlan = { packageDir: string | null; argv: string[]; install: boolean } | { refused: string };

/** One package's slice of a `bun test` argv: its repo-relative directory (null = repo root) and the paths that live there. */
export interface EvidencePackagePart { readonly packageDir: string | null; readonly argv: readonly string[] }

/**
 * CHECKLIST-PROOF-AMEND C2: a `bun test` command whose paths span packages (the repo root and a workspace package, or two
 * packages) is one part per package, in first-seen order. One package stays one part. A non-test argv (an `eln sim` scene)
 * is one part as given. A part is never a refusal — the per-package plan still refuses a symlink that leaves the repo.
 */
export function evidenceCommandParts(argv: readonly string[], root: string, fs: EvidencePackageFs = nodePackageFs): readonly EvidencePackagePart[] {
  const [binary, sub, ...paths] = argv;
  if (binary !== 'bun' || sub !== 'test') return [{ packageDir: null, argv }];
  const parts: EvidencePackagePart[] = [];
  for (const path of paths) {
    const packageDir = owningPackageDir(root, path, fs);
    const last = parts.at(-1);
    if (last && last.packageDir === packageDir) parts[parts.length - 1] = { packageDir, argv: [...last.argv, path] };
    else parts.push({ packageDir, argv: ['bun', 'test', path] });
  }
  return parts;
}

/**
 * Where an allow-listed `bun test <paths…>` runs: every path under one workspace package → cwd = that package directory and the paths
 * rewritten relative to it; every executable test path is prefixed with `./` for Bun versions that otherwise treat `src/...` as a filter.
 * Mixed packages, or root mixed with a
 * package, are refused (nothing run). The package directory must resolve (realpath) inside the repo — a symlink out of it is refused.
 * `install` = the package carries its own lockfile and its node_modules is absent.
 */
export function evidenceRunPlan(root: string, argv: readonly string[], fs: EvidencePackageFs = nodePackageFs): EvidenceRunPlan {
  const [binary, sub, ...paths] = argv;
  if (binary === 'eln' && sub === 'sim') {
    // Both CLIs also accept file arguments. A colliding file must not shadow the registered reference.
    const ref = paths[0] === 'run' ? paths[1] : paths[3];
    if (ref && fs.exists(join(root, ref))) return { refused: `시뮬레이션 참조와 같은 파일 경로가 있다: ${ref}` };
    return { packageDir: null, argv: [...argv], install: false };
  }
  const owners = [...new Set(paths.map((path) => owningPackageDir(root, path, fs)))];
  const [packageDir, ...others] = owners;
  if (others.length) return { refused: `시험 경로가 서로 다른 패키지에 걸쳐 있다(${owners.map((owner) => owner ?? '저장소 루트').join(' · ')}) — 한 명령은 한 패키지(또는 루트)의 시험만 담는다` };
  if (packageDir === undefined || packageDir === null) return { packageDir: null, argv: [binary!, sub!, ...paths.map((path) => path.startsWith('./') ? path : `./${path}`)], install: false };
  const top = resolve(root);
  const packagePath = join(top, packageDir);
  let realTop: string, realPackage: string;
  try { realTop = fs.realpath(top); realPackage = fs.realpath(packagePath); } catch { return { refused: `패키지 디렉터리의 실제 경로를 읽지 못했다: ${packageDir}` }; }
  if (!realPackage.startsWith(`${realTop}${sep}`)) return { refused: `패키지 디렉터리가 저장소 밖을 가리킨다(심볼릭 링크): ${packageDir} → ${realPackage}` };
  const rewritten = paths.map((path) => {
    const inside = relative(packagePath, resolve(top, path));
    if (!inside) return './';
    return `./${path.endsWith('/') ? `${inside}/` : inside}`;
  });
  const install = PACKAGE_LOCKFILES.some((name) => fs.isFile(join(packagePath, name))) && !fs.exists(join(packagePath, 'node_modules'));
  return { packageDir, argv: [binary!, sub!, ...rewritten], install };
}

/** Child env: allow-listed keys only — no credential, token or API-key variable reaches the evidence command. */
const EVIDENCE_ENV_PASSTHROUGH = ['PATH', 'LANG'] as const;
export function evidenceRunEnv(parent: NodeJS.ProcessEnv, universe: string): NodeJS.ProcessEnv {
  const env: Record<string, string> = {};
  for (const key of EVIDENCE_ENV_PASSTHROUGH) { const value = parent[key]; if (value !== undefined) env[key] = value; }
  return { ...env, HOME: join(universe, 'home'), TMPDIR: join(universe, 'tmp'), NODE_ENV: 'test', ELANOUS_STATE_DIR: universe, ELANOUS_STATE_DIR_SOURCE: 'explicit' };
}

/** An allow-listed `eln …` evidence command (sim scenes) rather than a test runner. */
function startsWithEln(argv: readonly string[]): boolean { return argv[0] === 'eln'; }

export type EvidenceSpawn = (command: string, args: readonly string[], options: { cwd: string; env: NodeJS.ProcessEnv }) => { status: number | null; error?: Error };
const evidenceSpawn: EvidenceSpawn = (command, args, options) => spawnSync(command, args, { ...options, shell: false, stdio: ['ignore', 2, 2] });
/** `eln …` evidence (sim scenes) starts through the one child-universe door — the run's temp universe is its state dir. */
export type EvidenceElnSpawn = (args: readonly string[], options: { cwd: string; env: NodeJS.ProcessEnv; stateDir: string }) => { status: number | null; error?: Error };
const evidenceElnSpawn: EvidenceElnSpawn = (args, options) => spawnElanousSync(args, { ...options, shell: false, stdio: ['ignore', 2, 2] });

export function runInIsolatedUniverse(argv: readonly string[], cwd: string, parentEnv: NodeJS.ProcessEnv = process.env, spawn: EvidenceSpawn = evidenceSpawn, elnSpawn: EvidenceElnSpawn = evidenceElnSpawn): { status: number | null; error?: string } {
  const universe = mkdtempSync(join(tmpdir(), 'elanous-evidence-run-'));
  try {
    mkdirSync(join(universe, 'home')); mkdirSync(join(universe, 'tmp'));
    // 셸 없이 argv 그대로 · 자식 출력은 stderr 로(영수 stdout 과 섞이지 않는다).
    const env = evidenceRunEnv(parentEnv, universe);
    const result = startsWithEln(argv)
      ? elnSpawn(['--config-dir', universe, ...argv.slice(1)], { cwd, env, stateDir: universe })
      : spawn(argv[0]!, argv.slice(1), { cwd, env });
    return { status: result.status, ...(result.error ? { error: result.error.message } : {}) };
  } finally { rmSync(universe, { recursive: true, force: true }); }
}

// ── registry: which hosts may run the test ─────────────────────────────────────────────────────
/** One nexus host registry entry as this module reads it: its key and the names it answers to. */
export interface RegistryHostEntry { key: string; host: string; aliases?: readonly string[] }

/**
 * The registry key a host name stands for — the key itself, the record's host, or one of its registry aliases
 * (so a self-reported «MacStudioB1» maps to the entry «msb1» when that entry lists it). Null when unregistered.
 * The mapping is the registry's own data, not a hardcoded table (OP #112782).
 */
export function registryHostName(name: string, registry: readonly RegistryHostEntry[]): string | null {
  return registry.find((entry) => entry.key === name || entry.host === name || (entry.aliases ?? []).includes(name))?.key ?? null;
}

/**
 * Test hosts = the nexus host registry's entries in registry order, minus the invoking HQ host and any seat host (matched through the registry).
 * The registry (HostRecord: host · aliases? · seat? · channel · installedSha · heartbeat · state) carries no role/capability field,
 * so every other registered host is a candidate and reachability decides (OP #112782: msb1 · mbp · minih are registered there).
 */
export function evidenceTestHosts(registry: readonly RegistryHostEntry[], excluded: readonly string[]): string[] {
  const skipped = new Set(excluded.map((name) => registryHostName(name, registry) ?? name));
  return registry.map((entry) => entry.key).filter((key) => !skipped.has(key));
}

/** One world host@1 row as the candidate filter reads it (kit/host-source hostList). */
export interface TestHostHealth { id: string; health: string; registryHealth: string | null; state: string }
/**
 * NEXUS-TEST-CANDIDATES-HEALTH-FILTER (12-17 live: aws2 = host@1 unhealthy · registry down, still first in the nexus registry
 * order → every userns e4 that fell back to the registry tried it first and got «push-failed rc=128 … access rights»): drop a
 * candidate the WORLD host ledger reads as down — health unhealthy, registry down, or not active. A host the world ledger does
 * not know stays (unknown ≠ down · reachability still decides). An unreadable ledger (null) filters nothing. Pure.
 */
export function healthyTestHosts(listed: readonly string[], rows: readonly TestHostHealth[] | null): string[] {
  if (!rows) return [...listed];
  const byId = new Map(rows.map((r) => [r.id, r]));
  return listed.filter((h) => {
    const r = byId.get(h);
    return !r || (r.health !== 'unhealthy' && r.registryHealth !== 'down' && r.state === 'active');
  });
}

// ── remote: the test host side ───────────────────────────────────────────────────────────────
/** Repo-relative entry the test host runs at the HQ commit (checkout root is the cwd). */
export const EVIDENCE_REMOTE_ENTRY = 'src/release-loop/checklist-evidence-remote-entry.ts';
/** The one stdout line the remote entry prints: the receipt of what it ran and logged. */
export const EVIDENCE_RECEIPT_MARKER = '__CHECKLIST_EVIDENCE_RECEIPT=';

export interface EvidenceRunRequest { runId: string; cellId: string; version: string; host: string; ledgerHost: string; commit: string; argv: readonly string[] }
export interface EvidenceRunReceipt { runId: string; cellId: string; version: string; host: string; selfReportedHost: string; ledgerHost: string; commit: string; command: string; rc: number; durationMs: number; at: string;
  /** Repo-relative package directory the test ran from (absent = repo root). */
  cwd?: string }

/** Remote argv (no shell): bun + the entry + positional request fields + the allow-listed test argv. */
export function evidenceRemoteArgv(request: EvidenceRunRequest): string[] {
  return ['bun', EVIDENCE_REMOTE_ENTRY, request.runId, request.cellId, request.version, request.host, request.ledgerHost, request.commit, ...request.argv];
}

export interface EvidenceReceiptDeps {
  execute: (argv: readonly string[], cwd: string) => { status: number | null; error?: string };
  log: (data: Record<string, unknown>) => void;
  selfReportedHost: () => string;
  now: () => Date;
  cwd: string;
  print: (line: string) => void;
  packageFs?: EvidencePackageFs;
}

/** Test host side: re-validate the argv, run it once in an isolated universe, log the event to this host's logs.db, print the receipt. */
export function runEvidenceReceipt(args: readonly string[], deps: EvidenceReceiptDeps): number {
  const [runId, cellId, version, host, ledgerHost, commit, ...argv] = args;
  if (!runId || !cellId || !version || !host || !ledgerHost || !commit || !argv.length) throw new Error('evidence receipt: runId cellId version host ledgerHost commit argv… required');
  const command = argv.join(' ');
  // Receipt argv has already been canonicalized; input spelling patterns do not describe it.
  const policy = loadEvidenceCommandPolicy();
  const canonicalPolicy: EvidenceCommandPolicy = { ...policy, simHeads: EVIDENCE_SIM_HEADS_FLOOR, patterns: policy.patterns && {
    ...policy.patterns,
    bun_test: /^bun +test +(?<paths>.+)$/u,
    sim_run: /^sim +run +(?<ref>[A-Za-z0-9][A-Za-z0-9_-]*\/[A-Za-z0-9][A-Za-z0-9_-]*)(?<tail>(?: +\S+)*)$/u,
    sim_elan: /^sim +elan +(?<agent>[A-Za-z0-9][A-Za-z0-9_-]*)(?<tail>(?: +\S+)*)$/u,
  } };
  const parsed = parseEvidenceRunCommand(command, canonicalPolicy);
  if ('refused' in parsed || parsed.argv.length !== argv.length || parsed.argv.some((arg, i) => arg !== argv[i])) throw new Error(`evidence receipt: argv is not the allow-listed form: ${command}`);
  const plan = evidenceRunPlan(deps.cwd, parsed.argv, deps.packageFs);
  if ('refused' in plan) throw new Error(`evidence receipt: ${plan.refused}: ${command}`);
  const cwd = plan.packageDir === null ? deps.cwd : join(deps.cwd, plan.packageDir);
  const started = deps.now();
  // 패키지 자체 잠금 파일이 있고 node_modules 가 없으면(루트 설치는 워크스페이스를 덮지 않는다) 그 디렉터리에서 잠금 그대로 설치한다.
  const install = plan.install ? deps.execute(EVIDENCE_PACKAGE_INSTALL_ARGV, cwd) : null;
  const installRc = install ? install.status ?? 1 : null; // Source: a signal-killed install (null status) is a failure, like the test rc below (NUMGUARD)
  const outcome = install && installRc !== 0
    ? { status: installRc, error: `${EVIDENCE_PACKAGE_INSTALL_ARGV.join(' ')} rc ${installRc}${install.error ? `: ${install.error}` : ''}` }
    : deps.execute(plan.argv, cwd);
  const durationMs = deps.now().getTime() - started.getTime();
  const rc = outcome.status ?? 1;
  const receipt: EvidenceRunReceipt = { runId, cellId, version, host, selfReportedHost: deps.selfReportedHost(), ledgerHost, commit, command, rc, durationMs, at: started.toISOString(),
    ...(plan.packageDir === null ? {} : { cwd: plan.packageDir }) };
  deps.log({ ...receipt, layer: 'test', synthetic: true, executedOn: host, ...(plan.packageDir === null ? {} : { argv: plan.argv }), ...(installRc === null ? {} : { installRc }),
    ...(outcome.error ? { error: outcome.error } : {}) });
  deps.print(`${EVIDENCE_RECEIPT_MARKER}${JSON.stringify(receipt)}`);
  return rc;
}

export function parseEvidenceReceipt(stdout: string): EvidenceRunReceipt | null {
  const line = stdout.split(/\r?\n/u).reverse().find((row) => row.startsWith(EVIDENCE_RECEIPT_MARKER));
  if (!line) return null;
  try {
    const receipt = JSON.parse(line.slice(EVIDENCE_RECEIPT_MARKER.length)) as Partial<EvidenceRunReceipt>;
    return typeof receipt.runId === 'string' && typeof receipt.cellId === 'string' && typeof receipt.rc === 'number' && typeof receipt.at === 'string'
      ? receipt as EvidenceRunReceipt : null;
  } catch { return null; }
}

// ── HQ side: dispatch over ssh at the HQ commit ──────────────────────────────────────────────
/** Lines of remote test output kept for the result (출처: 시험 실패 요약이 한 화면에 들어오는 꼬리 — bun test 실패 블록·요약 줄). */
export const EVIDENCE_OUTPUT_TAIL_LINES = 40;
export function outputTail(text: string, lines = EVIDENCE_OUTPUT_TAIL_LINES): string {
  return text.trimEnd().split(/\r?\n/u).slice(-lines).join('\n');
}

export type EvidenceDispatchOutcome =
  | { kind: 'ran'; rc: number; receipt: EvidenceRunReceipt | null; outputTail: string }
  | { kind: 'unreachable'; reason: string };

/** E4-SCENE-DESKTOP-DEPS: the workspace packages an `eln sim run <world>/<ref>` evidence command's scenes declare on their pack
 *  rows, read from the dispatched commit's own tree (a PR head may add the scene or the declaration) · any other command = none ·
 *  a declaration that cannot be read or is wrong = `{ error }` (fail closed — the caller refuses the run with the reason). */
export function evidenceScenePackages(argv: readonly string[], commit: string, git: GitRead): ScenePackagesAt {
  if (argv[0] !== 'eln' || argv[1] !== 'sim' || argv[2] !== 'run') return { packages: [] };
  return scenePackagesAtCommit(git, commit, argv[3] ?? '');
}
/** A declaration error: host-independent and not infra — the evidence run is refused with the reason (nothing run · E4 fails). */
export class ScenePackageDeclarationError extends CliUserError {}
const gitIn = (repo: string): GitRead => (args) => {
  const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', timeout: 30_000 }); // not-policy: one local object read
  return { status: r.status, stdout: r.stdout ?? '' };
};

/** Reuses gate-remote runOnRemote: pushes the exact HQ commit to the host's mirror, checks it out detached in a scratch dir, runs argv quoted (no shell interpolation). */
export function dispatchEvidenceRun(request: EvidenceRunRequest, repo: string, deps: { settings?: GateRemoteSettings; runner?: GateRemoteRunner; timeoutMs?: number } = {}): EvidenceDispatchOutcome {
  const settings = deps.settings ?? resolveGateRemoteSettings(undefined);
  const declared = evidenceScenePackages(request.argv, request.commit, gitIn(repo));
  if ('error' in declared) throw new ScenePackageDeclarationError(`장면 패키지 선언 오류 — ${declared.error} · 실행·기록·근거 0`);
  const installPackages = declared.packages;
  const outcome = runOnRemote({ repo, host: request.host, mirror: settings.mirror, commit: request.commit, argv: evidenceRemoteArgv(request), hostCap: gateRemoteHostCap(settings, request.host),
    timeoutMs: deps.timeoutMs ?? evidenceRunTimeoutMs(), ...(installPackages.length ? { installPackages } : {}) },
    deps.runner ?? realGateRemoteRunner);
  if (outcome.kind === 'busy') return { kind: 'unreachable', reason: `busy${outcome.occupied !== undefined ? ` (${outcome.occupied} slots)` : ''}` };
  if (outcome.kind === 'infra') return { kind: 'unreachable', reason: outcome.reason };
  return { kind: 'ran', rc: outcome.rc, receipt: parseEvidenceReceipt(outcome.stdout.toString('utf8')), outputTail: outputTail(outcome.stderr.toString('utf8')) };
}
