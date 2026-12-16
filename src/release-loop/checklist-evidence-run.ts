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
import { spawnElanousSync } from '../instance/spawn-elanous.js';
import { gateRemoteHostCap, realGateRemoteRunner, resolveGateRemoteSettings, runOnRemote, type GateRemoteRunner, type GateRemoteSettings } from '../self-implement/gate-remote.js';
import { parseJobKinds } from '../kit/gate-desk/index.js';

// JUD #39237 ⓒ1: 칸 제목은 여러 자리가 쓰는 원장 텍스트다 — 셸로 돌리지 않는다. 시험 경로와 시뮬레이션 참조만 argv 로 허용한다.
const EVIDENCE_PATH_ARG = /^(?:\.\/)?[A-Za-z0-9_][A-Za-z0-9._/-]*$/u;
// Only scene/shard identifiers reach the sim CLI. File paths, arbitrary options and shell syntax stay outside the allow-list.
const SIM_IDENTIFIER = '[A-Za-z0-9][A-Za-z0-9_-]*';
const SIM_IDENTIFIER_RE = new RegExp(`^${SIM_IDENTIFIER}$`, 'u');
const SIM_REF = `${SIM_IDENTIFIER}/${SIM_IDENTIFIER}`;
const SIM_RUN = new RegExp(`^eln +sim +run +(['"]?)(${SIM_REF})\\1((?: +\\S+)*)$`, 'u');
const SIM_ELAN = new RegExp(`^eln +sim +elan +(${SIM_IDENTIFIER})((?: +\\S+)*)$`, 'u');

/** JUDGE-DONEPROOF-UNSUPPORTED-FALLBACK: the options an evidence command may carry after `eln sim run <ref>` / `eln sim elan <agent>`.
 *  Each option takes one value: `identifier` = a scene/cell id token · a list = exactly one of those words. The values live in
 *  graphs/policies/judging.yaml `evidence_command` (a deterministic option is added there, not here). */
export type EvidenceOptionRule = 'identifier' | readonly string[];
export interface EvidenceCommandPolicy { readonly simRunOptions: Readonly<Record<string, EvidenceOptionRule>>; readonly simElanOptions: Readonly<Record<string, EvidenceOptionRule>> }
/** The floor when the policy file cannot be read: the allow-list before the policy existed (`eln sim elan … --scene <id>` only). */
export const EVIDENCE_COMMAND_POLICY_FLOOR: EvidenceCommandPolicy = { simRunOptions: {}, simElanOptions: { scene: 'identifier' } };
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
function optionRules(raw: unknown): Record<string, EvidenceOptionRule> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out: Record<string, EvidenceOptionRule> = {};
  for (const [name, rule] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^[a-z][a-z0-9-]*$/u.test(name)) return null;
    if (rule === 'identifier') out[name] = 'identifier';
    else if (Array.isArray(rule) && rule.length && rule.every(word => typeof word === 'string' && SIM_IDENTIFIER_RE.test(word))) out[name] = rule as string[];
    else return null;
  }
  return out;
}
let policyMemo: { path: string; policy: EvidenceCommandPolicy } | null = null;
/** judging.yaml `evidence_command` · a missing, partial or malformed block falls back to the floor (never a wider allow-list). */
export function loadEvidenceCommandPolicy(path = judgingPolicyFile): EvidenceCommandPolicy {
  if (policyMemo?.path === path) return policyMemo.policy;
  let policy = EVIDENCE_COMMAND_POLICY_FLOOR;
  try {
    const block = (parse(readFileSync(path, 'utf8')) as { evidence_command?: { sim_run_options?: unknown; sim_elan_options?: unknown } } | null)?.evidence_command;
    // both maps must be declared and valid — a half block never widens the allow-list
    const simRunOptions = optionRules(block?.sim_run_options);
    const simElanOptions = optionRules(block?.sim_elan_options);
    if (simRunOptions && simElanOptions) policy = { simRunOptions, simElanOptions };
  } catch { /* unreadable → floor */ }
  policyMemo = { path, policy };
  return policy;
}

/** `--name value` pairs against the rules · each option at most once · null = something outside the allow-list. */
function allowedOptions(tail: string, rules: Readonly<Record<string, EvidenceOptionRule>>): string[] | { refused: string } {
  const tokens = tail.trim() ? tail.trim().split(/ +/u) : [];
  const argv: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < tokens.length; i += 2) {
    const flag = tokens[i]!; const raw = tokens[i + 1];
    const name = /^--([a-z][a-z0-9-]*)$/u.exec(flag)?.[1];
    const rule = name !== undefined && Object.hasOwn(rules, name) ? rules[name]! : undefined;
    if (!name || !rule) return { refused: `허용 밖 옵션: ${flag} (허용: ${Object.keys(rules).map(k => `--${k}`).join(' ') || '없음'} · graphs/policies/judging.yaml evidence_command)` };
    if (seen.has(name)) return { refused: `옵션이 두 번 나온다: ${flag}` };
    const value = raw?.replace(/^(['"])(.*)\1$/u, '$2');
    if (value === undefined || !SIM_IDENTIFIER_RE.test(value) || (rule !== 'identifier' && !rule.includes(value)))
      return { refused: `허용 밖 값: ${flag} ${raw ?? ''}`.trim() + (rule !== 'identifier' ? ` (허용: ${rule.join('|')})` : '') };
    seen.add(name);
    argv.push(flag, value);
  }
  return argv;
}

export function parseEvidenceRunCommand(command: string, policy: EvidenceCommandPolicy = loadEvidenceCommandPolicy()): { argv: string[] } | { refused: string } {
  const simRun = SIM_RUN.exec(command.trim());
  if (simRun) {
    const ref = simRun[2]!;
    const options = allowedOptions(simRun[3] ?? '', policy.simRunOptions);
    if ('refused' in options) return options;
    // The SimKit registry resolves both scene IDs and per-world shards from their YAML.
    try {
      const { resolveSimKitPackRef } = require('../ux-sim/simkit/pack-ref.js') as typeof import('../ux-sim/simkit/pack-ref.js');
      resolveSimKitPackRef(ref);
    } catch {
      return { refused: `등록된 시뮬레이션 장면 또는 샤드가 아니다: ${ref}` };
    }
    return { argv: ['eln', 'sim', 'run', ref, ...options] };
  }
  const simElan = SIM_ELAN.exec(command.trim());
  if (simElan) {
    const options = allowedOptions(simElan[2] ?? '', policy.simElanOptions);
    if ('refused' in options) return options;
    return { argv: ['eln', 'sim', 'elan', simElan[1]!, ...options] };
  }
  if (/[^A-Za-z0-9._/\- ]/u.test(command)) return { refused: '허용 밖 문자(셸 메타문자·따옴표·변수 등)가 있다' };
  const [binary, sub, ...paths] = command.trim().split(/ +/u);
  if (binary !== 'bun' || sub !== 'test') return { refused: '허용 명령: bun test <저장소 안 상대 경로…>, eln sim run <세계/장면>, eln sim elan <에이전트> [정책 옵션 — graphs/policies/judging.yaml evidence_command]' };
  if (!paths.length) return { refused: '시험 경로가 하나 이상 있어야 한다' };
  for (const path of paths) {
    if (!EVIDENCE_PATH_ARG.test(path)) return { refused: `저장소 안 상대 경로가 아니다(절대 경로·옵션 불가): ${path}` };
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
  const parsed = parseEvidenceRunCommand(command);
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

/** Reuses gate-remote runOnRemote: pushes the exact HQ commit to the host's mirror, checks it out detached in a scratch dir, runs argv quoted (no shell interpolation). */
export function dispatchEvidenceRun(request: EvidenceRunRequest, repo: string, deps: { settings?: GateRemoteSettings; runner?: GateRemoteRunner; timeoutMs?: number } = {}): EvidenceDispatchOutcome {
  const settings = deps.settings ?? resolveGateRemoteSettings(undefined);
  const outcome = runOnRemote({ repo, host: request.host, mirror: settings.mirror, commit: request.commit, argv: evidenceRemoteArgv(request), hostCap: gateRemoteHostCap(settings, request.host),
    timeoutMs: deps.timeoutMs ?? evidenceRunTimeoutMs() },
    deps.runner ?? realGateRemoteRunner);
  if (outcome.kind === 'busy') return { kind: 'unreachable', reason: `busy${outcome.occupied !== undefined ? ` (${outcome.occupied} slots)` : ''}` };
  if (outcome.kind === 'infra') return { kind: 'unreachable', reason: outcome.reason };
  return { kind: 'ran', rc: outcome.rc, receipt: parseEvidenceReceipt(outcome.stdout.toString('utf8')), outputTail: outputTail(outcome.stderr.toString('utf8')) };
}
