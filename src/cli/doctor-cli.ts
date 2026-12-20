import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Command } from 'commander';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { discoverChromeBinary } from '../browser-cdp/client.js';
import { resolveUsableLlm, type UsableLlm } from '../llm/usable-llm.js';
import { detectLocale } from '../expression/locale.js';
import { findRetiredConfigKeysInFile, getUserConfig } from '../user-config.js';
import type { RetiredConfigKey, UserConfig } from '../user-config/types.js';
import { codeRevision } from '../version/code-revision.js';
import {
  probeClaudeDesktop,
  type ClaudeDesktopProbeDeps,
  type ClaudeDesktopProbeResult,
} from '../onboarding/claude-desktop-probe.js';
import { optionalToolsLine, windowsDoctorText, windowsRgInstalled } from './doctor-onboarding.js';
import {
  checkReadiness,
  servicePathRefs,
  detectSubstrate,
  parseDockerInfo,
  parseKubectlServerVersion,
  parseMeminfo,
  parseVmStatAvailableBytes,
  type DockerProbe,
  type KubernetesProbe,
  type MemoryProbe,
  type ReadinessDeps,
  type ReadinessReport,
  type SubstrateSignals,
} from './doctor-readiness.js';
import { debug, redactSecretText } from '../debug/log.js';
import windowsPolicy from '../../graphs/policies/desktop-win-native-fallback.yaml';
import { limitedModeLocale } from '../ui/windows-limited-mode.js';
import { doctorWinNativeCaps } from './doctor-win-native-caps.js';
import { writeStdoutJson } from './stdout-json.js';
import { resolveDaemonEndpoint, type ResolveDaemonEndpointOpts } from '../nexus/daemon-endpoint.js';
import { applyDoctorFixes, applyGitInstall, applyServiceRestart, applySetupBrewTools, applySudoFixes, doctorPermissionWarnings, planDoctorFixes, type DoctorFixDeps, type DoctorFixItem } from './doctor-fix.js';
import { ADVISABLE_DOCTOR_FIX_IDS, adviseDoctorFixes, type DoctorAdvice } from './doctor-llm-assist.js';
import { gitInstallPlan } from './git-install-plan.js';
import { detectDistroFamily, parseOsRelease } from './doctor-distro.js';
import { checkPythonEnv } from './python-cli.js';
import { describeModes, formatModeLine, type DoctorMode } from './doctor-modes.js';
import { formatDoctorLocalLlm, probeDoctorLocalLlm, type DoctorLocalLlm } from './doctor-local-llm.js';
import { formatSubscriptionBrains, probeSubscriptionBrains, type SubscriptionBrain } from './doctor-subscription-brains.js';
import { checkNodeLts, formatNodeLts, nodeInstallResultLine, runNodeInstall, type NodeLtsCheck } from './doctor-node-lts.js';
import type { LlmInventory } from '../llm/local-manager/types.js';
import { uploadDoctorBundle } from './doctor-bundle-upload.js';
import { checkNodeModules, formatNodeModulesCheck, nodeModulesTrees } from './doctor-node-modules.js';
import {
  DOCTOR_SYMPTOMS,
  DOCTOR_VISIT_SOURCES,
  doctorVisitRunExists,
  doctorReviewVisits,
  isDoctorSymptom,
  isDoctorVisitSource,
  readDoctorVisits,
  readDoctorReviewBrief,
  recordAutoLongRunVisit,
  recordDoctorVisit,
  type DoctorSymptom,
} from '../self-implement/doctor-visit.js';
import { formatHostDoctorLines, runHostDoctor, type HostDoctorExpected, type HostDoctorOptions, type HostDoctorRemote } from '../fleet/host-doctor.js';
import { listMachineResources } from './control-cli.js';
import type { ResourceView } from '../control-plane/ledger.js';
import { loadMachineLedger } from '../machines/machine-ledger.js';
import { LogStore, logsDbPath, type LogStoreRow } from '../mss/logging/log-store.js';
import { reviewBriefEvidence } from '../self-implement/review-round-brief.js';
import { recommendBackendTier, type BackendEngine } from '../nexus/apps/backend-tier.js';

function defaultCheckPythonEnv(): { status: 'ok' | 'fixable' | 'manual'; evidence: string; remedy?: string } {
  const c = checkPythonEnv(false);
  return { status: c.status, evidence: c.evidence, ...(c.remedy ? { remedy: c.remedy } : {}) };
}

const requireFromHere = createRequire(import.meta.url);

export type CredentialSource = 'env' | 'cache' | 'skill-env' | 'user-config' | 'unresolved';

export type FreeFallbackMode = 'auto' | 'manual' | 'none';

export interface DoctorCredential {
  name: string;
  resolved: boolean;
  source: CredentialSource;
  note: string;
  requiredFor?: string[];
  freeFallback?: string;
  freeFallbackMode?: FreeFallbackMode;
  satisfiedBy?: { name: string; source: Exclude<CredentialSource, 'unresolved'> };
}

interface ResourceMetadata {
  env: string[];
  requiredFor?: string[];
  freeFallback?: string;
  freeFallbackMode?: FreeFallbackMode;
}

interface ResourceMetadataLoad {
  metadata: Map<string, ResourceMetadata>;
  available: boolean;
}

export interface DoctorExternalCommand {
  name: string;
  tier: string;
  status: 'found' | 'missing' | 'broken' | 'skipped' | 'unknown-probe';
  detail?: string;
  breaks?: string;
  fix?: string;
  breaks_broken?: string;
  fix_broken?: string;
  platform?: string;
  /** Catalog `platforms:` — the only platforms where this command applies. Elsewhere it is «not applicable» (`skipped`), never «missing». */
  platforms?: string[];
}

export interface DoctorCapability {
  credential: string;
  name: string;
  freeFallback?: string;
}

export interface DoctorCapabilitySummary {
  available: DoctorCapability[];
  unavailable: DoctorCapability[];
  unknownCredentials: string[];
}

export interface DoctorReport {
  ok: boolean;
  credentials: DoctorCredential[];
  externalCommands: DoctorExternalCommand[];
  requiredMissing?: string[];
  capabilitySummary?: DoctorCapabilitySummary;
  /** Read-only configuration and chat-use status. Present on a successful report. */
  modes?: DoctorMode[];
  /** Local LLM inventory; CLI probes separately so synchronous credential reports stay read-only and unchanged. */
  localLlm?: DoctorLocalLlm;
  /** ACP-PARITY-DOCTOR — Claude / Antigravity subscription CLIs usable as the brain (CLI status only, no model call). */
  subscriptionBrains?: SubscriptionBrain[];
  /** SUB-ONBOARDING-ZERO-FRICTION — the machine's Node.js against the newest LTS (official index). */
  nodeLts?: NodeLtsCheck;
  /** F1 readiness. Present on a successful report. Absent when the report itself failed. */
  readiness?: ReadinessReport;
  warnings?: DoctorFixItem[];
  reason?: string;
  catalogMetadataUnavailable?: boolean;
  externalCommandsCatalogUnavailable?: boolean;
  externalCommandsCatalogReason?: string;
  /** 설정 파일에 남아 있는 폐기 키(설정 졸업). 로더는 값을 쓰지 않는다. 없으면 빈 배열. */
  retiredConfigKeys?: RetiredConfigKey[];
  /** Read-only backend tier advice derived from the L0 host probes. */
  backendTier?: ReturnType<typeof recommendBackendTier>;
}

export interface DoctorOptions extends Pick<DoctorFixDeps, 'home' | 'lstat'> {
  repositoryRoot?: string;
  readdir?: DoctorFixDeps['readdir'];
  /** 빌드 도구 탐침(시험 seam) — 주입 안 하면 실제 `make`·`c++ -std=gnu++20` 탐침. */
  probeBuildToolchain?: () => { make: boolean | null; cxx20: boolean | null };
  /** 파이썬 환경 판정(시험 seam) — 기본 = `elanous python check` 와 같은 함수(실제 파이썬으로 잰다). */
  checkPythonEnv?: () => { status: 'ok' | 'fixable' | 'manual'; evidence: string; remedy?: string } | null;
  /** L0 substrate·docker·kubernetes·memory 탐침(시험 seam) — 주입 안 하면 `defaultProbeHostEnvironment`. */
  probeHostEnvironment?: () => HostEnvironmentProbe | null;
  env?: NodeJS.ProcessEnv;
  cacheDir?: string;
  tavilyEnvFile?: string;
  userConfig?: UserConfig;
  getUserConfig?: () => UserConfig;
  /** 폐기 키를 찾을 설정 파일 경로(시험 주입). 없으면 기본 설정 경로. */
  configPath?: string;
  readFile?: (path: string) => string;
  exists?: (path: string) => boolean;
  commandExists?: (name: string) => boolean;
  selfRuntime?: () => string | null;
  /** Whether this process runs as root (uid 0) — git install then skips sudo. Test seam. */
  isRoot?: boolean;
  discoverChromeBinary?: () => string | null;
  loadNativeModule?: (name: string) => boolean;
  resolveNativeModuleDir?: (name: string) => string | null;
  isExecutable?: (path: string) => boolean;
  pathDelimiter?: string;
  platform?: NodeJS.Platform;
  /**
   * Injected F1 lookups. When omitted, runDoctor resolves them read-only.
   * A provided object is used as-is — omitted fields stay unmeasured (`unknown`),
   * they are not filled in from the machine.
   */
  readiness?: ReadinessDeps;
  checkReadiness?: (deps: ReadinessDeps) => ReadinessReport;
  resolveLlm?: () => UsableLlm;
  /** Legacy read-only seam; route selection no longer uses provider-name presence. */
  listAuthProviders?: () => readonly string[];
  /** Read-only `codeRevision()`. */
  codeRevision?: () => string | undefined;
  /** Read-only `GET /v1/health`. `null` means no response. */
  fetchHealth?: () => { daemonSha?: string } | null;
  /** Test seam — daemon address. `null` means this universe has no daemon (do not guess a port). */
  resolveDaemonEndpoint?: (opts?: ResolveDaemonEndpointOpts) => { healthUrl: string } | null;
  /**
   * Read-only install prefix. `null` means a checkout was confirmed.
   * Throw when the lookup itself fails — that is not a checkout.
   */
  readInstallPrefix?: () => string | null | undefined;
  /** 저장소가 시험한 bun 판(시험 seam) — 기본은 패키지 뿌리의 `.bun-version`. */
  bunPin?: () => string | null;
  /** 리눅스 TMPDIR/bun 캐시 파일시스템 비교(시험 seam). */
  tmpdirSameFsAsBunCache?: () => boolean | null;
  /** Read-only `gh auth status` exit code. `null` means it could not be run. */
  ghAuthStatus?: () => number | null;
  /** `gh --version` 의 판(예: "2.45.0") · null = 못 쟀다(시험 seam). */
  ghVersion?: () => string | null;
  /** Claude Desktop probe inputs or precomputed result (test seam). */
  claudeDesktop?: ClaudeDesktopProbeDeps | ClaudeDesktopProbeResult | null;
}

export interface DoctorCliDeps extends DoctorOptions, Pick<DoctorFixDeps, 'arch' | 'readdir' | 'appendFile' | 'writeFile' | 'mkdir' | 'chmod' | 'rename' | 'remove' | 'temporaryPath' | 'installStaticTool' | 'smokeCheck' | 'pythonSetup' | 'recheckPythonEnv' | 'runCommand' | 'verifyNodePty' | 'runWindowsPython'> {
  remedyDeps?: Pick<import('../../apps/desktop/src/doctor-remedy.js').FindDeps, 'policy' | 'fetchImpl'>;
  queryWslService?: import('../../apps/desktop/src/daemon-probe.js').ServiceQuery;
  /** NETWORK-PREFLIGHT-CHECK seam — tests inject the report. */
  networkPreflight?: () => Promise<import('./network-preflight.js').PreflightReport>;
  confirmWindowsMode?: (question: string) => Promise<boolean>;
  windowsHost?: import('../../apps/desktop/src/first-run-win-native.js').WindowsFallbackHost;
  /** WIN-ONBOARD-DOCTOR-NATIVE-WSL seams — tests inject the probe and the fix runner. */
  loadOnboarding?: () => Promise<typeof import('./doctor-onboarding.js')>;
  onboardingDeps?: import('./doctor-onboarding.js').OnboardingDeps;
  onboardingFixRunner?: (line: string) => { code: number; output: string };
  /** ONBOARD-ELEVATE-ONCE: the one elevated run (tests pass their own; default = liveAdminRunner on an interactive Windows session). */
  onboardingAdminRunner?: import('./doctor-onboarding.js').AdminRunner | null;
  /** DOCTOR-CONTRACT-REV: where doctor-contract.state.json lives (default = the Elanous config dir). */
  doctorContractDir?: string;
  /** DOCTOR-CONTRACT-CLI-TRIGGER scenes: the contract a NEWER release would ship (default = this release's policy). */
  doctorContract?: import('./doctor-contract.js').DoctorContract;
  /** DOCTOR-CONTRACT-CLI-TRIGGER scenes: the POSIX flock loader (default = libc via bun:ffi). */
  doctorContractFlock?: () => Promise<import('./doctor-contract-kick.js').FlockLib>;
  /** DOCTOR-CONTRACT-CLI-TRIGGER scenes: the lock's platform and win32 pipe listen boundary (default = this host · real listen). */
  doctorContractPipe?: { platform: NodeJS.Platform; listen: import('./doctor-contract-kick.js').PipeListen };
  /** Git install-only seams; all other doctor repairs retain their existing consent rules. */
  gitInteractive?: boolean;
  confirmGitInstall?: (display: string) => Promise<boolean>;
  runGitInstallCommand?: (command: string, args: readonly string[]) => { status: number | null };
  out?: { log: (value: string) => void };
  err?: { error: (value: string) => void };
  setExitCode?: (code: number) => void;
  /** P5 시험 seam — `--sudo` 실행기. */
  applySudoFixes?: typeof applySudoFixes;
  /** D5 시험 seam — `--restart` 실행기. */
  applyServiceRestart?: typeof applyServiceRestart;
  /** Read-only advice call; injection avoids any real LLM access in tests. */
  adviseLlm?: (prompt: string, provider: string, model: string) => Promise<string>;
  resolveAdviceProvider?: (config: UserConfig) => { provider: string; model: string; auth: string };
  confirmAdvice?: (message: string) => Promise<boolean>;
  adviceInteractive?: boolean;
  /** Local-manager inventory seam; default calls getInventory(). */
  localLlmInventory?: () => Promise<LlmInventory>;
  /** Subscription-brain probe seam; default runs the vendor CLIs' status commands (never in the test runtime). */
  probeSubscriptionBrains?: () => Promise<SubscriptionBrain[]>;
  /** Node LTS probe seam; default reads nodejs.org/dist/index.json and `node --version` (never in the test runtime). */
  probeNodeLts?: () => Promise<NodeLtsCheck>;
  /** Ask once before installing Node.js (`doctor --fix` in a terminal). */
  confirmNodeInstall?: (question: string) => Promise<boolean>;
  /** Bundle loader seam; the default import is deferred until `--bundle` runs. */
  loadDoctorBundle?: () => Promise<typeof import('./doctor-bundle.js')>;
  /** Inject the upload transport and consent for isolated CLI tests. */
  uploadFetch?: typeof globalThis.fetch;
  confirmBundleUpload?: (message: string) => Promise<boolean>;
  /** `doctor host` 원격 실행(시험 seam) — 기본 = ssh BatchMode · `local` 이면 이 기계. */
  hostDoctorRemote?: HostDoctorRemote;
  /** `doctor host` 가 대조할 HQ 실측값(설치 판 · 이미지 핀) — 없으면 해당 점검은 unmeasured. */
  hostDoctorExpected?: HostDoctorExpected;
  /** HQ membership readings; injected tests need no live Nexus. */
  hostDoctorMembership?: () => Promise<NonNullable<HostDoctorOptions['membership']>>;
  /** Nexus machine query seam; tests can exercise the default assembly without contacting a live service. */
  hostDoctorMachineResources?: () => Promise<ResourceView[]>;
  /** `doctor visit`/`doctor status` 원장 디렉터리(시험 seam) — 기본 = `runLedgerDir()`. */
  doctorVisitLedgerDir?: string;
  /** Isolated saved-review and PR metadata seams. */
  reviewResultsDir?: string;
  readReviewBriefPr?: Parameters<typeof readDoctorReviewBrief>[1];
  /** Optional isolated observation transport and status reader for CLI tests. */
  reviewBriefLog?: (event: Record<string, unknown>) => void;
  readReviewBriefEvents?: (runId?: string) => Array<{ timestamp?: string; sequence?: number; runId?: string; key?: string; evidence?: string }>;
  /** `doctor visit` 사고 선례 연결 루트(시험 seam) — 기본 = `doctorVisitIncidentRoot()` · `null` 이면 건너뛴다. */
  doctorVisitIncidentRoot?: string | null;
  /** Deterministic clock for `doctor auto-long-run` isolated CLI tests. */
  doctorAutoLongRunNow?: () => string;
  /** Standalone logs.db registration seam for the two run-doctor CLI emitters. */
  registerDoctorLogSink?: () => Promise<unknown>;
  /** Flush seam paired with registerDoctorLogSink. */
  flushDoctorLogs?: () => void;
}

export function parseReviewBriefLogData(raw: unknown): Record<string, unknown> {
  let data: unknown;
  try { data = typeof raw === 'string' ? JSON.parse(raw) : raw; }
  catch (error) { throw new Error(`malformed doctor.review/brief-issued event: ${error instanceof Error ? error.message : String(error)}`); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('malformed doctor.review/brief-issued event: expected object data');
  const value = data as Record<string, unknown>;
  if (typeof value.pr !== 'number' || typeof value.head !== 'string' || typeof value.round !== 'number') {
    throw new Error('malformed doctor.review/brief-issued event: required pr/head/round fields are missing');
  }
  return value;
}

function readReviewBriefEventsFromLogs(dbPath = logsDbPath(), runId?: string): Array<{ timestamp?: string; sequence?: number; runId?: string; key?: string; evidence?: string }> {
  if (!existsSync(dbPath)) return [];
  let store: LogStore | undefined;
  try {
    store = LogStore.openReadOnly(dbPath);
    return store.queryAll({ exactCategories: ['doctor.review'], events: ['brief-issued'] }).flatMap((row: LogStoreRow) => {
      const data = parseReviewBriefLogData(row.data);
      const rowRunId = typeof data.runId === 'string' && data.runId ? data.runId : undefined;
      if (runId !== undefined && rowRunId !== runId) return [];
      return [{ timestamp: new Date(row.ts_ms).toISOString(), sequence: row.id, ...(rowRunId ? { runId: rowRunId } : {}), key: String(data.pr), evidence: `PR #${data.pr} head ${(typeof data.head === 'string' ? data.head.slice(0, 12) : 'unknown')} r${data.round} rx=${String(data.rx)}${data.source === 'pr-disposition' ? ' source=pr-disposition' : ''}` }];
    });
  } catch (error) {
    throw new Error(`review event logs could not be read: ${error instanceof Error ? error.message : String(error)}`);
  }
  finally { store?.close(); }
}

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const observationError = (error: unknown): string => redactSecretText(error instanceof Error ? error.message : String(error)).slice(0, 200);
const tavilyNames = new Set(['TAVILY_API_KEY', 'TAVILY_KEY']);

function defaultCodeRevision(): string | undefined {
  try {
    return codeRevision();
  } catch {
    return undefined;
  }
}

/** Test seam — records the curl argv `defaultFetchHealth` actually runs. */
let fetchHealthSpawn: typeof spawnSync = spawnSync;

export function setFetchHealthSpawnForTest(spawn: typeof spawnSync | null): void {
  fetchHealthSpawn = spawn ?? spawnSync;
}

function defaultFetchHealth(resolveEndpoint: (opts?: ResolveDaemonEndpointOpts) => { healthUrl: string } | null = resolveDaemonEndpoint): { daemonSha?: string } | null {
  const healthUrl = resolveEndpoint()?.healthUrl;
  if (!healthUrl) return null;
  const probe = fetchHealthSpawn('curl', ['-fsS', '--max-time', '2', healthUrl], {
    encoding: 'utf8',
    timeout: 3000,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  if (probe.status !== 0 || probe.error || typeof probe.stdout !== 'string' || probe.stdout.trim().length === 0) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(probe.stdout);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const daemonSha = (parsed as { daemonSha?: unknown }).daemonSha;
    return typeof daemonSha === 'string' ? { daemonSha } : {};
  } catch {
    return null;
  }
}

/** `gh --version` → "2.45.0" · 못 돌리거나 못 읽으면 null. */
export function defaultGhVersion(commandExists: (name: string) => boolean): string | null {
  if (!commandExists('gh')) return null;
  const probe = spawnSync('gh', ['--version'], { encoding: 'utf8', timeout: 8000 });
  if (probe.error || probe.status !== 0) return null;
  return /gh version (\d+\.\d+(?:\.\d+)?)/.exec(probe.stdout ?? '')?.[1] ?? null;
}

function defaultGhAuthStatus(commandExists: (name: string) => boolean): number | null {
  if (!commandExists('gh')) return null;
  const probe = spawnSync('gh', ['auth', 'status'], {
    encoding: 'utf8',
    timeout: 8000,
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  if (probe.error || probe.status === null) return null;
  return probe.status;
}

/**
 * Install prefix when this process is the installed copy.
 * `scripts/install.sh` writes `$PREFIX/install.json` and runs the package from
 * `$PREFIX/current/node_modules/elanous`. The marker is one level above
 * `current`, not beside the package. A checkout (no such file three levels
 * above the package) returns `null`. The file body is not returned.
 */
/**
 * 설치 prefix — 설치기의 세 모양을 다 안다: ⓐ 판 폴더 실경로 `$PREFIX/versions/<판>/node_modules/elanous`
 * (`import.meta.url` 은 심링크를 풀어 이 모양이 된다) ⓑ `$PREFIX/current/node_modules/elanous` ⓒ 옛 `$PREFIX/node_modules/elanous`.
 * `.git` 이 있으면 체크아웃(`null`) · 아무것도 확인 못 하면 `undefined`(모른다 — 「체크아웃」으로 읽지 않는다).
 * 🩸 2026-09-24: 종전 판은 ⓐ 에서 `versions/` 를 prefix 로 읽어 설치본 doctor 가 「running from a checkout」이라 했다.
 */
/** `TMPDIR`(없으면 os.tmpdir) 와 bun 설치 캐시(`BUN_INSTALL_CACHE_DIR` · 없으면 ~/.bun/install/cache)의 `st_dev` 비교 — 하나라도 못 재면 null. */
export function defaultTmpdirSameFsAsBunCache(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): boolean | null {
  try {
    const tmp = env.TMPDIR?.trim() || tmpdir();
    const cache = env.BUN_INSTALL_CACHE_DIR?.trim() || join(env.BUN_INSTALL?.trim() || join(home, '.bun'), 'install', 'cache');
    return statSync(tmp).dev === statSync(cache).dev;
  } catch {
    return null;
  }
}

export function defaultReadInstallPrefix(packageRoot: string, exists: (path: string) => boolean): string | null | undefined {
  const holder = resolve(packageRoot, '..', '..');      // versions/<판> | current | $PREFIX(옛)
  const parent = resolve(holder, '..');
  if (basename(parent) === 'versions') {
    const root = resolve(parent, '..');
    if (exists(join(root, 'install.json'))) return root;
  }
  if (basename(holder) === 'current' && exists(join(parent, 'install.json'))) return parent;
  if (exists(join(holder, 'install.json'))) return holder;
  if (exists(join(packageRoot, '.git'))) return null;
  return undefined;
}

interface ReadinessLookup {
  env: NodeJS.ProcessEnv;
  pathDelimiter: string;
  platform: NodeJS.Platform;
  commandExists: (name: string) => boolean;
  getConfig: () => UserConfig;
  codeRevision: () => string | undefined;
  fetchHealth: () => { daemonSha?: string } | null;
  readInstallPrefix: () => string | null | undefined;
  ghAuthStatus: () => number | null;
  ghVersion?: () => string | null;
  tmpdirSameFsAsBunCache: () => boolean | null;
  /** 경로가 git 작업 트리 안인가(시험 seam) — 기본은 위로 올라가며 `.git` 을 찾는다. */
  isInsideGitTree?: (path: string) => boolean;
  /** 저장소가 시험한 bun 판(`.bun-version`) · 지금 도는 bun 판(시험 seam). */
  bunPin?: () => string | null;
  bunVersion?: () => string | null;
  /** `/etc/os-release` 본문(시험 seam) — 못 읽으면 null. */
  readOsRelease?: () => string | null;
  /** 빌드 도구 탐침(시험 seam). */
  probeBuildToolchain?: () => { make: boolean | null; cxx20: boolean | null };
  /** 파이썬 환경 판정(시험 seam) — 기본 = `elanous python check` 와 같은 함수(실제 파이썬으로 잰다). */
  checkPythonEnv?: () => { status: 'ok' | 'fixable' | 'manual'; evidence: string; remedy?: string } | null;
  /** L0 substrate·docker·kubernetes·memory 탐침(시험 seam). `null` 을 돌려주면 네 칸 모두 «못 쟀다». */
  probeHostEnvironment?: () => HostEnvironmentProbe | null;
  /** node-pty 외부 명령 탐침 결과(보고서에서). */
  nodePty?: 'found' | 'missing' | 'broken' | null;
  /** 서비스 파일(시험 seam) — 없으면 null. */
  readServiceFile?: () => { path: string; text: string } | null;
  /** 첫 PATH 의 `elanous` 실경로(시험 seam). */
  elanousOnPath?: (pathEntries: readonly string[]) => string | null;
  /** Claude Desktop probe inputs or precomputed result (test seam). */
  claudeDesktop?: ClaudeDesktopProbeDeps | ClaudeDesktopProbeResult | null;
}

/** 경로(또는 그 조상)에 `.git` 이 있나 — 읽기만. */
export function defaultIsInsideGitTree(path: string, exists: (p: string) => boolean = existsSync): boolean {
  let dir = resolve(path);
  for (;;) {
    if (exists(join(dir, '.git'))) return true;
    const parent = dirname(dir);
    if (parent === dir) return false;
    dir = parent;
  }
}

function safe(read: () => string | null): string | null {
  try { return read(); } catch { return null; }
}

/** 저장소가 시험한 bun 판 — 패키지 뿌리의 `.bun-version`(설치기·Pod 이미지와 같은 한 칸). 못 읽으면 null. */
export function readBunPin(root: string, read: (path: string) => string = (path) => readFileSync(path, 'utf8')): string | null {
  try {
    const value = read(join(root, '.bun-version')).trim();
    return /^\d+\.\d+\.\d+$/.test(value) ? value : null;
  } catch {
    return null;
  }
}

/** PATH 를 앞에서부터 보고 처음 만나는 `elanous` 의 실경로(링크를 끝까지 푼 것). 없으면 null. */
export function defaultElanousOnPath(pathEntries: readonly string[]): string | null {
  for (const entry of pathEntries) {
    const candidate = join(entry, 'elanous');
    if (!existsSync(candidate)) continue;
    try { return realpathSync(candidate); } catch { return null; }
  }
  return null;
}

/** Read-only F1 lookups. A failed probe stays `null` (unmeasured), never a guessed absence. */
function resolveReadinessDeps(lookup: ReadinessLookup): ReadinessDeps {
  let provider: string | null = null;
  try {
    const configured = lookup.getConfig().llm?.provider;
    provider = typeof configured === 'string' && configured.trim().length > 0 ? configured.trim() : 'auto';
  } catch {
    provider = null;
  }
  if (provider !== null && provider !== 'auto' && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(provider)) {
    provider = null;
  }
  const pathEntries = (lookup.env.PATH ?? '').split(lookup.pathDelimiter).filter((entry) => entry.length > 0);
  let ghOnPath: boolean | null = null;
  let ghAuthStatus: number | null = null;
  let ghVersion: string | null = null;
  try {
    ghOnPath = lookup.commandExists('gh');
    ghAuthStatus = ghOnPath ? lookup.ghAuthStatus() : null;
    ghVersion = ghOnPath && lookup.ghVersion ? lookup.ghVersion() : null;
  } catch {
    ghOnPath = null;
    ghAuthStatus = null;
  }
  const commandOnPath = (name: string): boolean | null => {
    try { return lookup.commandExists(name); } catch { return null; }
  };
  const rgOnPath = commandOnPath('rg');
  const codexOnPath = commandOnPath('codex');
  const nodeOnPath = commandOnPath('node');
  // codex 가 npm 스크립트(`#!/usr/bin/env node`)인가, 정적 바이너리인가 — 바이너리면 node 가 필요 없다
  // (📏 2026-09-25 amazonlinux:2: doctor --fix 가 정적 codex 를 넣었는데 「codex requires node」로 남았다).
  const codexNeedsNode = codexOnPath === true ? codexIsNodeScript(pathEntries) : null;
  const codexCodeModeHost = codexNeedsNode === false ? codexHasCodeModeHost(pathEntries) : null;
  let installPrefix: string | null | undefined;
  try {
    installPrefix = lookup.readInstallPrefix();
  } catch {
    installPrefix = undefined;
  }
  let elanousOnPath: string | null | undefined;
  try {
    elanousOnPath = (lookup.elanousOnPath ?? defaultElanousOnPath)(pathEntries);
  } catch {
    elanousOnPath = undefined;
  }
  let health: { daemonSha?: string } | null = null;
  try {
    health = lookup.fetchHealth();
  } catch {
    health = null;
  }
  let revision: string | null = null;
  try {
    const value = lookup.codeRevision();
    revision = typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
  } catch {
    revision = null;
  }
  let serviceFile: { path: string; text: string } | null | undefined;
  try {
    serviceFile = (lookup.readServiceFile ?? (() => defaultReadServiceFile(lookup.platform)))();
  } catch {
    serviceFile = undefined;
  }
  // 서비스 파일이 가리키는 경로 중 git 작업 트리 안인 것(읽기만) — 못 읽으면 undefined(못 쟀다).
  let serviceGitTreeRefs: string[] | undefined;
  if (serviceFile) {
    try {
      serviceGitTreeRefs = servicePathRefs(serviceFile.text).filter((ref) => (lookup.isInsideGitTree ?? defaultIsInsideGitTree)(ref));
    } catch {
      serviceGitTreeRefs = undefined;
    }
  }
  let host: HostEnvironmentProbe | null = null;
  try {
    host = (lookup.probeHostEnvironment ?? (() => defaultProbeHostEnvironment({ env: lookup.env, platform: lookup.platform, commandExists: lookup.commandExists, pathEntries })))();
  } catch {
    host = null;
  }
  const detected = host?.substrate ? detectSubstrate(host.substrate) : null;
  debug.log('doctor.substrate', 'probed', {
    substrate: detected?.substrate ?? null,
    signal: detected?.signal ?? null,
    docker: host?.docker ? { onPath: host.docker.onPath, info: host.docker.info?.kind ?? null, serverVersion: host.docker.info?.kind === 'engine' ? host.docker.info.engine.serverVersion ?? null : null } : null,
    kubernetes: host?.kubernetes ? { onPath: host.kubernetes.onPath, hasContext: host.kubernetes.context === undefined ? null : host.kubernetes.context !== null, server: host.kubernetes.server?.kind ?? null } : null,
    memory: host?.memory ?? null,
  });
  let tmpdirSameFsAsBunCache: boolean | null = null;
  if (lookup.platform === 'linux') {
    try { tmpdirSameFsAsBunCache = lookup.tmpdirSameFsAsBunCache(); } catch { tmpdirSameFsAsBunCache = null; }
  }
  return {
    provider,
    ghOnPath,
    ghAuthStatus,
    ghVersion,
    rgOnPath,
    codexOnPath,
    nodeOnPath,
    codexNeedsNode,
    codexCodeModeHost,
    installPrefix,
    pathEntries,
    elanousOnPath,
    health,
    codeRevision: revision,
    platform: lookup.platform,
    tmpdirSameFsAsBunCache,
    ...(serviceGitTreeRefs !== undefined ? { serviceGitTreeRefs } : {}),
    bunVersion: safe(lookup.bunVersion ?? (() => (typeof Bun !== 'undefined' ? Bun.version : null))),
    bunPin: safe(lookup.bunPin ?? (() => null)),
    serviceFile,
    buildToolchain: lookup.platform === 'win32' ? null : (() => { try { return (lookup.probeBuildToolchain ?? (() => defaultProbeBuildToolchain(lookup.commandExists, pathEntries)))(); } catch { return null; } })(),
    pythonEnv: (() => { try { return (lookup.checkPythonEnv ?? defaultCheckPythonEnv)(); } catch { return null; } })(),
    nodePty: lookup.nodePty ?? null,
    substrate: host?.substrate ?? null,
    docker: host?.docker ?? null,
    kubernetes: host?.kubernetes ?? null,
    memory: host?.memory ?? null,
    backendTier: recommendBackendTier({ memory: host?.memory ?? null, engines: host?.engines ?? [] }),
    distro: detectDistroFamily(lookup.platform, lookup.platform === 'linux' ? readOsReleaseSafely(lookup) : null),
    claudeDesktop: (() => {
      try {
        return lookup.claudeDesktop !== undefined
          ? lookup.claudeDesktop
          : probeClaudeDesktop({ platform: lookup.platform, env: lookup.env });
      } catch {
        return null;
      }
    })(),
  };
}

/** `make` 가 있나 · C++ 컴파일러가 `-std=gnu++20` 한 줄을 받나(버전 문자열로 추측하지 않는다). 못 돌리면 null. */
export function defaultProbeBuildToolchain(commandExists: (name: string) => boolean, pathEntries: readonly string[] = []): { make: boolean | null; cxx20: boolean | null } {
  let make: boolean | null = null;
  try { make = commandExists('make'); } catch { make = null; }
  // 🩸 2026-09-25 amazonlinux:2 컨테이너: 기본 `c++` 는 gcc7(C++20 불가)이고 gcc10 은 `gcc10-g++` 로 따로 깔린다 —
  //   «처음 찾은 하나»만 재면 gcc10 을 깔아도 영영 manual 이었다. ⇒ 후보를 차례로 재고 «하나라도» 받으면 통과.
  //   (node-pty 재빌드는 amzn2 에서 CXX=gcc10-g++ 로 한다 — doctor-fix nodePtyRebuildPlan.)
  const names = ['c++', 'g++', 'clang++', 'gcc10-g++'].filter((candidate) => { try { return commandExists(candidate); } catch { return false; } });
  if (!names.length) return { make, cxx20: false };
  let sawNull = false;
  for (const name of names) {
    // 존재를 확인한 «같은» PATH 에서 절대 경로를 찾아 실행한다 — 이름으로 부르면 실행 PATH 가 달라 못 찾을 수 있다(2026-09-24 실측).
    const compiler = pathEntries.map((dir) => join(dir, name)).find((path) => existsSync(path)) ?? name;
    try {
      const probe = spawnSync(compiler, ['-std=gnu++20', '-x', 'c++', '-fsyntax-only', '-'], { input: 'int main() { return 0; }\n', encoding: 'utf8', timeout: 20_000 });
      if (probe.error) { sawNull = true; continue; }
      if (probe.status === 0) return { make, cxx20: true };
    } catch {
      sawNull = true;
    }
  }
  return { make, cxx20: sawNull ? null : false };
}

export interface HostEnvironmentProbe {
  substrate: SubstrateSignals | null;
  docker: DockerProbe | null;
  kubernetes: KubernetesProbe | null;
  memory: MemoryProbe | null;
  engines?: BackendEngine[];
}

/** 탐침 한 발의 결과. `timedOut` = 제한 시간에 걸렸다 · `error` = 돌리지 못했다(둘 다 «못 쟀다»). */
export interface ProbeRun { status: number | null; stdout: string; stderr: string; timedOut: boolean; error: boolean }

function defaultRunProbe(command: string, args: readonly string[], timeoutMs: number): ProbeRun {
  const probe = spawnSync(command, [...args], { encoding: 'utf8', timeout: timeoutMs, stdio: ['ignore', 'pipe', 'pipe'] });
  const code = (probe.error as NodeJS.ErrnoException | undefined)?.code;
  return {
    status: probe.status,
    stdout: probe.stdout ?? '',
    stderr: probe.stderr ?? '',
    timedOut: code === 'ETIMEDOUT' || (probe.status === null && probe.signal === 'SIGTERM'),
    error: probe.error !== undefined && code !== 'ETIMEDOUT',
  };
}

/** 표시용 한 줄 — stderr 첫 비어 있지 않은 줄(160자). */
function firstLine(text: string): string | undefined {
  const line = text.split('\n').map((entry) => entry.trim()).find((entry) => entry.length > 0);
  return line === undefined ? undefined : line.slice(0, 160);
}

export interface HostEnvironmentProbeOptions {
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  commandExists: (name: string) => boolean;
  pathEntries: readonly string[];
  exists?: (path: string) => boolean;
  /** 파일 본문 — 없거나 못 읽으면 null. */
  readText?: (path: string) => string | null;
  run?: (command: string, args: readonly string[], timeoutMs: number) => ProbeRun;
}

/**
 * L0(RFC docker·k8s 사다리) — 어디서 도나 · docker 엔진 · k8s API · 시스템 RAM. 읽기 전용.
 * ⛔ 컨테이너를 띄우거나 이미지를 받는 탐침은 없다 — `docker info`·`kubectl version` 까지만.
 * 못 잰 칸은 «없음»이 아니라 null/unknown 으로 남긴다.
 */
export function defaultProbeHostEnvironment(options: HostEnvironmentProbeOptions): HostEnvironmentProbe {
  const exists = options.exists ?? ((path: string) => existsSync(path));
  const readText = options.readText ?? ((path: string) => { try { return existsSync(path) ? readFileSync(path, 'utf8') : null; } catch { return null; } });
  const run = options.run ?? defaultRunProbe;
  const safeExists = (path: string): boolean | null => { try { return exists(path); } catch { return null; } };
  const onPath = (name: string): boolean | null => { try { return options.commandExists(name); } catch { return null; } };
  // 존재를 확인한 «같은» PATH 에서 절대 경로를 찾는다(defaultProbeBuildToolchain 과 같은 이유).
  const resolveBin = (name: string): string => options.pathEntries.map((dir) => join(dir, name)).find((path) => existsSync(path)) ?? name;

  const substrate: SubstrateSignals = {
    kubernetesServiceHost: Boolean(options.env.KUBERNETES_SERVICE_HOST?.trim()),
    serviceAccountNamespace: safeExists('/var/run/secrets/kubernetes.io/serviceaccount/namespace'),
    dockerenv: safeExists('/.dockerenv'),
    containerenv: safeExists('/run/.containerenv'),
    cgroup: options.platform === 'linux' ? readText('/proc/1/cgroup') : null,
    containerEnv: options.env.container?.trim() || null,
  };

  const dockerOnPath = onPath('docker');
  let docker: DockerProbe = { onPath: dockerOnPath };
  if (dockerOnPath === true) {
    const result = run(resolveBin('docker'), ['info', '--format', '{{json .}}'], 5_000);
    const engine = result.timedOut || result.error ? null : parseDockerInfo(result.stdout.trim().split('\n')[0] ?? '');
    const info: DockerProbe['info'] = result.timedOut
      ? { kind: 'timeout' }
      : result.error
        ? null
        : result.status === 0 && engine
          ? { kind: 'engine', engine }
          : { kind: 'no-response', ...(firstLine(result.stderr) ? { detail: firstLine(result.stderr) } : {}) };
    docker = { onPath: true, info };
    if (options.platform === 'darwin' && info?.kind === 'no-response') {
      docker.desktopApp = safeExists('/Applications/OrbStack.app') ? 'OrbStack' : safeExists('/Applications/Docker.app') ? 'Docker' : null;
    }
  }

  const kubectlOnPath = onPath('kubectl');
  let kubernetes: KubernetesProbe = { onPath: kubectlOnPath };
  if (kubectlOnPath === true) {
    const kubectl = resolveBin('kubectl');
    const current = run(kubectl, ['config', 'current-context'], 5_000);
    if (!current.timedOut && !current.error) {
      const context = current.status === 0 ? current.stdout.trim() || null : null;
      kubernetes = { onPath: true, context };
      if (context !== null) {
        const version = run(kubectl, ['version', '--request-timeout=5s', '-o', 'json'], 8_000);
        const gitVersion = version.timedOut || version.error ? null : parseKubectlServerVersion(version.stdout);
        kubernetes.server = version.timedOut
          ? { kind: 'timeout' }
          : version.error
            ? null
            : gitVersion
              ? { kind: 'ok', gitVersion }
              : { kind: 'no-response', ...(firstLine(version.stderr) ? { detail: firstLine(version.stderr) } : {}) };
      }
    }
  }

  let memory: MemoryProbe | null = null;
  if (options.platform === 'darwin') {
    const size = run('/usr/sbin/sysctl', ['-n', 'hw.memsize'], 3_000);
    const vm = run('/usr/bin/vm_stat', [], 3_000);
    const total = size.status === 0 && /^\d+$/.test(size.stdout.trim()) ? Number(size.stdout.trim()) : null;
    memory = { totalBytes: total, availableBytes: vm.status === 0 ? parseVmStatAvailableBytes(vm.stdout) : null, source: 'sysctl hw.memsize + vm_stat free+inactive' };
  } else if (options.platform === 'linux') {
    const text = readText('/proc/meminfo');
    memory = text === null ? { totalBytes: null, availableBytes: null, source: '/proc/meminfo' } : { ...parseMeminfo(text), source: '/proc/meminfo' };
  }

  const operatingSystem = docker.info?.kind === 'engine' ? (docker.info.engine.operatingSystem ?? '').toLowerCase() : '';
  const engines: BackendEngine[] = [];
  if (operatingSystem.includes('orbstack') || docker.desktopApp === 'OrbStack' || (options.platform === 'darwin' && safeExists('/Applications/OrbStack.app') === true)) engines.push('OrbStack');
  if (operatingSystem.includes('colima') || onPath('colima') === true) engines.push('Colima');
  if (operatingSystem.includes('docker desktop') || docker.desktopApp === 'Docker' || (options.platform === 'darwin' && safeExists('/Applications/Docker.app') === true)) engines.push('Docker Desktop');
  if (onPath('podman') === true) engines.push('podman');
  return { substrate, docker, kubernetes, memory, engines };
}

function readOsReleaseSafely(lookup: ReadinessLookup): string | null {
  try {
    return (lookup.readOsRelease ?? (() => (existsSync('/etc/os-release') ? readFileSync('/etc/os-release', 'utf8') : null)))();
  } catch {
    return null;
  }
}

/** 외부 명령 보고서의 node-pty 상태(없으면 null). */
function nodePtyStatus(commands: readonly DoctorExternalCommand[]): 'found' | 'missing' | 'broken' | null {
  const status = commands.find((command) => command.name === 'node-pty')?.status;
  return status === 'found' || status === 'missing' || status === 'broken' ? status : null;
}

function windowsReadiness(snapshot: ReadinessDeps, commands: readonly DoctorExternalCommand[]): ReadinessDeps {
  if (snapshot.platform !== 'win32') return snapshot;
  const rg = commands.find(command => command.name === 'rg');
  return {
    ...snapshot,
    nodePty: snapshot.nodePty ?? nodePtyStatus(commands),
    rgOnPath: snapshot.rgOnPath ?? (rg ? rg.status === 'found' : undefined),
  };
}

/** LLM 키(`required_for: [*-llm]`)가 하나라도 풀렸나 — 직접이든 형제 이름으로든. */
export function llmKeyResolvedFrom(credentials: readonly DoctorCredential[]): boolean {
  return credentials.some((credential) => (credential.resolved || credential.satisfiedBy !== undefined)
    && (credential.requiredFor ?? []).some((use) => /llm/i.test(use)));
}

/** 빠졌거나 고장 난 외부 명령 중 처방 문면이 있는 것 — `--fix` 가 자동으로 못 고치므로 «사람 한 줄»로 싣는다(🅢 #20263 ③). */
export function manualCommandFixes(report: DoctorReport): string[] {
  if (!report.ok) return [];
  return report.externalCommands.flatMap((command) => {
    if (command.status !== 'missing' && command.status !== 'broken') return [];
    const fix = command.status === 'broken' ? command.fix_broken ?? command.fix : command.fix;
    return fix ? [`${command.name}: manual — ${fix}`] : [];
  });
}

/** The installer (scripts/install.sh) reads this prefix to decide between «completed» and «remaining». */
export const BOOTSTRAP_PENDING_PREFIX = 'Remaining fixable:';

/** First-run, non-sudo setup used by npm and the release installer. */
export function runBootstrap(deps: DoctorCliDeps = {}): { ok: boolean; marker: string; manual: string[]; pending: string[] } {
  const env = deps.env ?? process.env;
  const home = deps.home ?? homedir();
  const prefix = env.ELANOUS_INSTALL_PREFIX?.trim() || join(env.XDG_DATA_HOME?.trim() || join(home, '.local', 'share'), 'elanous');
  env.ELANOUS_INSTALL_PREFIX = prefix;
  const pathDelimiter = deps.pathDelimiter ?? delimiter;
  const commandExists = deps.commandExists ?? ((name: string) => env.PATH?.split(pathDelimiter).some((dir) => existsSync(join(dir, name))) ?? false);
  const readiness = deps.readiness ?? resolveReadinessDeps({
    env,
    pathDelimiter,
    platform: deps.platform ?? process.platform,
    commandExists,
    getConfig: () => deps.userConfig ?? (deps.getUserConfig ?? getUserConfig)(),
    codeRevision: deps.codeRevision ?? defaultCodeRevision,
    fetchHealth: deps.fetchHealth ?? (() => null),
    readInstallPrefix: deps.readInstallPrefix ?? (() => prefix),
    ghAuthStatus: deps.ghAuthStatus ?? (() => null),
    ghVersion: deps.ghVersion ?? (() => defaultGhVersion(commandExists)),
    tmpdirSameFsAsBunCache: deps.tmpdirSameFsAsBunCache ?? (() => defaultTmpdirSameFsAsBunCache(env)),
    probeHostEnvironment: () => null,
    ...(deps.claudeDesktop !== undefined ? { claudeDesktop: deps.claudeDesktop } : {}),
  });
  const fixes: DoctorFixDeps = { env, home, setupTools: true, readiness, installStaticTool: deps.installStaticTool, smokeCheck: deps.smokeCheck };
  const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const version = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')).version as string;
  const markerDir = join(home, '.local', 'share', 'elanous');
  const marker = join(markerDir, `doctor-ok-${version}`);
  const prefixMarker = join(prefix, `bootstrap-ready-${version}`);
  const plan = planDoctorFixes(fixes);
  const manual = plan.manual.map((item) => item.remedy).filter((line): line is string => Boolean(line)).slice(0, 2);
  const safeFixIds = new Set<DoctorFixItem['id']>(['install-path', 'static-tools']);
  const pendingSafeRepair = plan.items.some((item) => safeFixIds.has(item.id) && item.status !== 'skipped');
  // INSTALL-YES-PYTHON-VENV: rows bootstrap does not repair (python-env …) stay visible so the installer never claims «completed» over them.
  const pending = [...new Set(plan.items.filter((item) => item.status === 'fixable' && !safeFixIds.has(item.id)).map((item) => item.id))];
  if (existsSync(marker) && existsSync(prefixMarker) && !pendingSafeRepair) return { ok: true, marker, manual, pending };
  if (pendingSafeRepair) rmSync(prefixMarker, { force: true });
  const results = applyDoctorFixes(fixes, true, safeFixIds);
  if (results.exitCode === 0) {
    mkdirSync(markerDir, { recursive: true });
    mkdirSync(prefix, { recursive: true });
    writeFileSync(marker, `${new Date().toISOString()}\n`, { mode: 0o600 });
    writeFileSync(prefixMarker, `${new Date().toISOString()}\n`, { mode: 0o600 });
  } else rmSync(prefixMarker, { force: true });
  return { ok: results.exitCode === 0, marker, manual, pending };
}

/** 이 기계의 넥서스 서비스 파일 — macOS launchd plist · Linux systemd user unit. 없으면 null · 다른 플랫폼은 undefined(못 잼). */
/** PATH 의 첫 `codex` 가 셔뱅 스크립트(`#!`)면 true · 바이너리면 false · 못 찾음/못 읽음 = null. */
export function codexIsNodeScript(pathEntries: readonly string[], read: (path: string) => Buffer | null = readHead): boolean | null {
  for (const dir of pathEntries) {
    const head = read(join(dir, 'codex'));
    if (head === null) continue;
    return head.length >= 2 && head[0] === 0x23 && head[1] === 0x21;
  }
  return null;
}

/** PATH 의 첫 codex 의 «실제 경로» 옆에 `codex-code-mode-host` 가 있나(brew cask 는 Caskroom 옆 · 정적 설치는 같은 bin). null = 못 찾음. */
export function codexHasCodeModeHost(pathEntries: readonly string[], fsx: { exists: (p: string) => boolean; realpath: (p: string) => string } = { exists: existsSync, realpath: realpathSync }): boolean | null {
  for (const dir of pathEntries) {
    const candidate = join(dir, 'codex');
    if (!fsx.exists(candidate)) continue;
    try { return fsx.exists(join(dirname(fsx.realpath(candidate)), 'codex-code-mode-host')); } catch { return null; }
  }
  return null;
}

function readHead(path: string): Buffer | null {
  try {
    const fd = openSync(path, 'r');
    try { const buf = Buffer.alloc(2); const n = readSync(fd, buf, 0, 2, 0); return buf.subarray(0, n); } finally { closeSync(fd); }
  } catch { return null; }
}

export function defaultReadServiceFile(platform: NodeJS.Platform, home: string = homedir()): { path: string; text: string } | null | undefined {
  const path = platform === 'darwin'
    ? join(home, 'Library', 'LaunchAgents', 'com.elanous.nexus.plist')
    : platform === 'linux' ? join(home, '.config', 'systemd', 'user', 'elanous-nexus.service') : null;
  if (!path) return undefined;
  if (!existsSync(path)) return null;
  return { path, text: readFileSync(path, 'utf8') };
}

function fixKeyNames(deps: DoctorCliDeps): string[] | undefined {
  try {
    const read = deps.readFile ?? ((path: string) => readFileSync(path, 'utf8'));
    const names = credentialNames(read(join(deps.repositoryRoot ?? repositoryRoot, '.env.example'))).map((name) => name.toLowerCase());
    return names.length ? names : undefined;
  } catch {
    return undefined;
  }
}

function credentialNames(example: string): string[] {
  const names = new Set<string>();
  for (const line of example.split('\n')) {
    const match = line.match(/^\s*(?:#\s*)?([A-Z][A-Z0-9_]*)=/);
    if (match) names.add(match[1]!);
  }
  return [...names];
}

function hasValue(value: string | undefined): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

function loadResourceMetadata(path: string, readFile: (path: string) => string): ResourceMetadataLoad {
  try {
    const parsed = parseYaml(readFile(path)) as { resources?: unknown } | null;
    if (!Array.isArray(parsed?.resources)) return { metadata: new Map(), available: false };
    const metadata = new Map<string, ResourceMetadata>();
    for (const resource of parsed.resources) {
      if (typeof resource !== 'object' || resource === null) continue;
      const entry = resource as { env?: unknown; required_for?: unknown; free_fallback?: unknown; free_fallback_mode?: unknown };
      const env = Array.isArray(entry.env) && entry.env.every((value) => typeof value === 'string')
        ? entry.env as string[]
        : [];
      const requiredFor = Array.isArray(entry.required_for) && entry.required_for.every((value) => typeof value === 'string')
        ? entry.required_for as string[]
        : undefined;
      const freeFallback = typeof entry.free_fallback === 'string' ? entry.free_fallback : undefined;
      const freeFallbackMode = entry.free_fallback_mode === 'auto' || entry.free_fallback_mode === 'manual' || entry.free_fallback_mode === 'none'
        ? entry.free_fallback_mode
        : undefined;
      for (const name of env) {
        metadata.set(name, {
          env,
          ...(requiredFor !== undefined ? { requiredFor } : {}),
          ...(freeFallback !== undefined ? { freeFallback } : {}),
          ...(freeFallbackMode !== undefined ? { freeFallbackMode } : {}),
        });
      }
    }
    return { metadata, available: true };
  } catch {
    return { metadata: new Map(), available: false };
  }
}

function skillEnvHasCredential(text: string, name: string): boolean {
  return text.split('\n').some((line) => {
    const match = line.trim().match(/^([A-Z][A-Z0-9_]*)=(.*)$/);
    return match?.[1] === name && hasValue(match[2]);
  });
}

interface ExternalCommandsLoad {
  commands: DoctorExternalCommand[];
  available: boolean;
  reason?: string;
}

function defaultLoadNativeModule(name: string): boolean {
  // 🩸 2026-09-24 빈 VM: 잘못 빌드된 node-pty 를 «이 프로세스»에서 불러오자 bun 이 panic 으로 죽었다(doctor 전체가 core dump).
  //    ⇒ 위치만 여기서 풀고, 불러오기는 자식 프로세스에서 — 죽어도 «못 불러옴»으로 보고한다.
  let resolved: string;
  try { resolved = requireFromHere.resolve(name); } catch { return false; }
  const probe = spawnSync(process.execPath, ['-e', 'require(process.argv[1])', resolved], { encoding: 'utf8', timeout: 30_000 });
  return probe.status === 0;
}

function probeNativeModule(name: string, loadNativeModule: (name: string) => boolean): boolean {
  try {
    return loadNativeModule(name);
  } catch {
    return false;
  }
}

function defaultResolveNativeModuleDir(name: string): string | null {
  try {
    return dirname(requireFromHere.resolve(`${name}/package.json`));
  } catch {
    return null;
  }
}

function defaultIsExecutable(path: string): boolean {
  return (statSync(path).mode & 0o111) !== 0;
}

function nodePtySpawnHelperPath(moduleDir: string): string {
  return join(moduleDir, 'prebuilds', `darwin-${process.arch}`, 'spawn-helper');
}

function probeNativeModuleStatus(
  name: string,
  platform: NodeJS.Platform,
  loadNativeModule: (name: string) => boolean,
  resolveNativeModuleDir: (name: string) => string | null,
  isExecutable: (path: string) => boolean,
): 'found' | 'missing' | 'broken' {
  if (!probeNativeModule(name, loadNativeModule)) return 'missing';
  if (name !== 'node-pty' || platform !== 'darwin') return 'found';
  try {
    const moduleDir = resolveNativeModuleDir(name);
    if (moduleDir == null) return 'found';
    return isExecutable(nodePtySpawnHelperPath(moduleDir)) ? 'found' : 'broken';
  } catch {
    return 'found';
  }
}

function describeUnknownProbe(probe: unknown): string {
  if (typeof probe === 'string') return probe;
  if (typeof probe === 'object' && probe !== null) {
    try {
      return JSON.stringify(probe);
    } catch {
      return stringifyYaml(probe).trimEnd();
    }
  }
  return String(probe);
}

function loadExternalCommands(path: string, readFile: (path: string) => string, commandExists: (name: string) => boolean, discoverChrome: () => string | null, platform: NodeJS.Platform, loadNativeModule: (name: string) => boolean, resolveNativeModuleDir: (name: string) => string | null, isExecutable: (path: string) => boolean, selfRuntime: () => string | null): ExternalCommandsLoad {
  let source: string;
  try {
    source = readFile(path);
  } catch (error) {
    return { commands: [], available: false, reason: `could not read catalog/external-commands.yaml: ${error instanceof Error ? error.message : String(error)}` };
  }

  let parsed: { commands?: unknown } | null;
  try {
    parsed = parseYaml(source) as { commands?: unknown } | null;
  } catch (error) {
    return { commands: [], available: false, reason: `could not parse catalog/external-commands.yaml: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (!Array.isArray(parsed?.commands)) {
    return { commands: [], available: false, reason: 'catalog/external-commands.yaml has no commands array.' };
  }

  const commands: DoctorExternalCommand[] = [];
  for (const item of parsed.commands) {
    if (typeof item !== 'object' || item === null) continue;
    const entry = item as { name?: unknown; tier?: unknown; breaks?: unknown; breaks_broken?: unknown; fix?: unknown; fix_broken?: unknown; platform?: unknown; platforms?: unknown; probe?: unknown };
    if (typeof entry.name !== 'string' || typeof entry.tier !== 'string') continue;
    const platformName = typeof entry.platform === 'string' ? entry.platform : undefined;
    const platformOnly = entry.tier === 'platform' && platformName !== undefined;
    // `platforms:` (any tier) — a POSIX-only tool such as crontab is «not applicable» on win32, not «not installed» (WIN-DOCTOR-HIDE-POSIX-TOOLS)
    const platforms = Array.isArray(entry.platforms) ? entry.platforms.filter((p): p is string => typeof p === 'string') : undefined;
    const skipped = (platformOnly && platformName !== platform) || (platforms !== undefined && !platforms.includes(platform));
    const probe = entry.probe === undefined ? 'path' : entry.probe;
    let status: DoctorExternalCommand['status'] = 'skipped';
    let detail: string | undefined;
    if (!skipped) {
      if (probe === 'path' || probe === 'self-runtime') {
        status = commandExists(entry.name) ? 'found' : 'missing';
        if (status === 'missing' && probe === 'self-runtime' && selfRuntime()) {
          status = 'found';
          detail = 'running Elanous runtime (not on PATH)';
        }
      } else if (probe === 'chrome-discovery') {
        detail = discoverChrome() ?? undefined;
        status = detail === undefined ? 'missing' : 'found';
      } else if (probe === 'native-module') {
        status = probeNativeModuleStatus(entry.name, platform, loadNativeModule, resolveNativeModuleDir, isExecutable);
      } else {
        status = 'unknown-probe';
        detail = describeUnknownProbe(probe);
      }
    }
    commands.push({
      name: entry.name,
      tier: entry.tier,
      status,
      ...(detail !== undefined ? { detail } : {}),
      ...(typeof entry.breaks === 'string' && !skipped ? { breaks: entry.breaks } : {}),
      ...(typeof entry.breaks_broken === 'string' && !skipped ? { breaks_broken: entry.breaks_broken } : {}),
      ...(typeof entry.fix === 'string' && !skipped ? { fix: entry.fix } : {}),
      ...(typeof entry.fix_broken === 'string' && !skipped ? { fix_broken: entry.fix_broken } : {}),
      ...(platformName !== undefined ? { platform: platformName } : {}),
      ...(platforms !== undefined ? { platforms } : {}),
    });
  }
  return { commands, available: true };
}

function describe(source: CredentialSource): string {
  switch (source) {
    case 'env': return 'resolved from environment';
    case 'cache': return 'resolved from credential cache';
    case 'skill-env': return 'resolved from skill .env';
    case 'user-config': return 'resolved from elanous user config';
    case 'unresolved': return 'not configured in a supported source';
  }
}

function sourceFor(name: string, options: Required<Pick<DoctorOptions, 'env' | 'cacheDir' | 'tavilyEnvFile' | 'userConfig' | 'readFile' | 'exists'>>): CredentialSource {
  if (name === 'FIRECRAWL_API_KEY' && hasValue(options.userConfig.registry.discovery.firecrawl.apiKey)) return 'user-config';

  const cachePath = join(options.cacheDir, name.toLowerCase());
  if (!options.env.ELANOUS_KEEP_ENV_KEYS && options.exists(cachePath) && hasValue(options.readFile(cachePath))) return 'cache';

  if (hasValue(options.env[name])) return 'env';

  if (tavilyNames.has(name) && options.exists(options.tavilyEnvFile) && skillEnvHasCredential(options.readFile(options.tavilyEnvFile), name)) return 'skill-env';

  return 'unresolved';
}

/**
 * Partitions mapped credentials plus unresolved unmapped credentials for the
 * capability summary. Resolved unmapped credentials remain in the existing
 * per-credential detail because the catalog supplies no capability to name.
 */
function hasMappedCapabilities(credential: DoctorCredential): credential is DoctorCredential & { requiredFor: string[] } {
  return credential.requiredFor !== undefined && credential.requiredFor.length > 0;
}

export function summarizeDoctorCapabilities(credentials: readonly DoctorCredential[]): DoctorCapabilitySummary {
  const available: DoctorCapability[] = [];
  const unavailable: DoctorCapability[] = [];
  const unknownCredentials: string[] = [];
  for (const credential of credentials) {
    if (!hasMappedCapabilities(credential)) {
      // ⛔ «풀렸는지»로 거르지 않는다. 자격이 풀렸어도 지도가 그 자격의 «능력 이름»을 안 갖고 있으면
      //    「무엇을 푸는지 모른다」가 맞는 답이고, 그것을 「할 수 있다」로도 「못 한다」로도 접으면 거짓이다.
      //    📏 2026-09-21 실측: 이 가드 때문에 ANTHROPIC_API_KEY·OPENAI_API_KEY·EODHD_API_KEY·
      //       GEMINI_API_KEY 넷이 세 묶음 «어디에도» 안 들어가 조용히 사라졌다.
      //    ⇒ 먼저 「이름이 있나」로 가르고, 이름이 있을 때만 「자격이 풀렸나」로 가른다.
      unknownCredentials.push(credential.name);
      continue;
    }
    const capabilities = credential.requiredFor.map((name) => ({
      credential: credential.name,
      name,
      ...(credential.freeFallback !== undefined ? { freeFallback: credential.freeFallback } : {}),
    }));
    (credential.resolved ? available : unavailable).push(...capabilities);
  }
  return { available, unavailable, unknownCredentials };
}

function gitPlanFor(options: DoctorOptions) {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const exists = options.exists ?? existsSync;
  const has = options.commandExists ?? ((name: string) => {
    const extensions = platform === 'win32'
      ? (env.PATHEXT?.split(';').filter(Boolean).map((extension) => extension.toLowerCase()) ?? ['.com', '.exe', '.bat', '.cmd'])
      : [''];
    return (env.PATH ?? '').split(options.pathDelimiter ?? delimiter).some((dir) =>
      dir.length > 0 && extensions.some((extension) => exists(join(dir, `${name}${extension}`))));
  });
  let distro: string | undefined = options.readiness?.distro;
  if (platform === 'linux' && (!distro || distro === 'unknown')) {
    try {
      const fields = parseOsRelease((options.readFile ?? ((path) => readFileSync(path, 'utf8')))('/etc/os-release'));
      distro = fields.ID?.toLowerCase();
      if (!distro || distro === 'unknown') distro = detectDistroFamily(platform, `ID_LIKE=${fields.ID_LIKE ?? ''}`);
    } catch { distro = undefined; }
  }
  return gitInstallPlan({ platform, distro, has, isRoot: options.isRoot ?? (typeof process.getuid === 'function' && process.getuid() === 0) });
}

export function runDoctor(options: DoctorOptions = {}): DoctorReport {
  const root = options.repositoryRoot ?? repositoryRoot;
  const env = options.env ?? process.env;
  const readFile = options.readFile ?? ((path: string) => readFileSync(path, 'utf8'));
  const exists = options.exists ?? existsSync;
  const pathDelimiter = options.pathDelimiter ?? delimiter;
  const platform = options.platform ?? process.platform;
  const commandExists = options.commandExists ?? ((name: string) => {
    const hasExtension = /\.[^./\\]+$/.test(name);
    const pathExtensions = env.PATHEXT?.split(';').filter(Boolean).map((extension) => extension.toLowerCase());
    const extensions = platform === 'win32' && !hasExtension
      ? pathExtensions?.length ? pathExtensions : ['.com', '.exe', '.bat', '.cmd']
      : [''];
    return (env.PATH ?? '').split(pathDelimiter).some((directory) =>
      directory.length > 0 && extensions.some((extension) => exists(join(directory, `${name}${extension}`))),
    );
  });
  const discoverChrome = options.discoverChromeBinary ?? discoverChromeBinary;
  const loadNativeModule = options.loadNativeModule ?? defaultLoadNativeModule;
  const resolveNativeModuleDir = options.resolveNativeModuleDir ?? defaultResolveNativeModuleDir;
  const isExecutable = options.isExecutable ?? defaultIsExecutable;
  const getConfig = options.getUserConfig ?? getUserConfig;
  try {
    const names = credentialNames(readFile(join(root, '.env.example')));
    if (names.length === 0) return { ok: false, credentials: [], externalCommands: [], reason: 'Credential definitions are empty.' };
    const resourceMetadata = loadResourceMetadata(join(root, 'catalog', 'resources.yaml'), readFile);
    const selfRuntime = options.selfRuntime ?? (() => process.versions.bun ? process.execPath : null);
    const externalCommands = loadExternalCommands(join(root, 'catalog', 'external-commands.yaml'), readFile, commandExists, discoverChrome, platform, loadNativeModule, resolveNativeModuleDir, isExecutable, selfRuntime);

    const resolutionOptions = {
      env,
      cacheDir: options.cacheDir ?? (env.ELANOUS_KEY_CACHE_DIR?.trim() || join(homedir(), '.cache')),
      tavilyEnvFile: options.tavilyEnvFile ?? env.TAVILY_ENV_FILE ?? join(homedir(), '.claude', 'skills', 'omni-crawl', '.env'),
      userConfig: options.userConfig ?? getConfig(),
      readFile,
      exists,
    };
    const credentials: DoctorCredential[] = names.map((name) => {
      const source = sourceFor(name, resolutionOptions);
      const metadata = resourceMetadata.metadata.get(name);
      return {
        name,
        resolved: source !== 'unresolved',
        source,
        note: describe(source),
        ...(metadata?.requiredFor !== undefined ? { requiredFor: metadata.requiredFor } : {}),
        ...(metadata?.freeFallback !== undefined ? { freeFallback: metadata.freeFallback } : {}),
        ...(metadata?.freeFallbackMode !== undefined ? { freeFallbackMode: metadata.freeFallbackMode } : {}),
      };
    });
    for (const credential of credentials) {
      if (credential.source !== 'unresolved') continue;
      const metadata = resourceMetadata.metadata.get(credential.name);
      const sibling = metadata?.env
        .filter((name) => name !== credential.name)
        .map((name) => ({ name, source: sourceFor(name, resolutionOptions) }))
        .find((candidate): candidate is { name: string; source: Exclude<CredentialSource, 'unresolved'> } => candidate.source !== 'unresolved');
      if (sibling) credential.satisfiedBy = sibling;
    }
    const requiredMissing = externalCommands.commands
      .filter((command) => command.tier === 'required' && (command.status === 'missing' || command.status === 'broken'))
      .map((command) => command.name);
    const missingGit = externalCommands.commands.find((command) => command.name === 'git' && command.status === 'missing');
    if (missingGit) missingGit.fix = gitPlanFor(options).display;
    const evaluateReadiness = options.checkReadiness ?? checkReadiness;
    const readiness = options.readiness !== undefined
      ? windowsReadiness(options.readiness, externalCommands.commands)
      : resolveReadinessDeps({
        env,
        pathDelimiter,
        platform,
        commandExists,
        getConfig: () => resolutionOptions.userConfig,
        codeRevision: options.codeRevision ?? defaultCodeRevision,
        fetchHealth: options.fetchHealth ?? (() => defaultFetchHealth(options.resolveDaemonEndpoint ?? resolveDaemonEndpoint)),
        readInstallPrefix: options.readInstallPrefix ?? (() => defaultReadInstallPrefix(root, exists)),
        bunPin: options.bunPin ?? (() => readBunPin(root)),
        ghAuthStatus: options.ghAuthStatus ?? (() => defaultGhAuthStatus(commandExists)),
        ghVersion: options.ghVersion ?? (() => defaultGhVersion(commandExists)),
        tmpdirSameFsAsBunCache: options.tmpdirSameFsAsBunCache ?? (() => defaultTmpdirSameFsAsBunCache(env)),
        nodePty: nodePtyStatus(externalCommands.commands),
        ...(options.probeBuildToolchain ? { probeBuildToolchain: options.probeBuildToolchain } : {}),
        ...(options.checkPythonEnv ? { checkPythonEnv: options.checkPythonEnv } : {}),
        ...(options.probeHostEnvironment ? { probeHostEnvironment: options.probeHostEnvironment } : {}),
        ...(options.claudeDesktop !== undefined ? { claudeDesktop: options.claudeDesktop } : {}),
      });
    if (readiness.platform === 'win32') {
      // The catalog's Linux rebuild and macOS chmod hints do not apply to Windows.
      const pty = externalCommands.commands.find(command => command.name === 'node-pty');
      if (pty) {
        delete pty.fix;
        delete pty.fix_broken;
      }
      if (readiness.rgOnPath === false) readiness.rgInstalledOffPath = windowsRgInstalled(env, exists);
    }
    // For a real machine, measure the
    // same runtime route as `start` rather than inferring usability from key names.
    if (options.readiness === undefined && readiness.provider !== null) {
      try { readiness.usableLlm = options.resolveLlm ? options.resolveLlm() : resolveUsableLlm({ config: resolutionOptions.userConfig }); }
      catch { readiness.usableLlm = null; }
    }
    const warnings = doctorPermissionWarnings({
      env, home: options.home, cacheDir: options.cacheDir, exists, lstat: options.lstat,
      readiness: { platform: readiness.platform ?? platform },
    });
    return {
      ok: true,
      ...(warnings.length ? { warnings } : {}),
      credentials,
      externalCommands: externalCommands.commands,
      requiredMissing,
      capabilitySummary: summarizeDoctorCapabilities(credentials),
      modes: describeModes(resolutionOptions.userConfig),
      readiness: evaluateReadiness(readiness),
      backendTier: readiness.backendTier,
      retiredConfigKeys: findRetiredConfigKeysInFile(options.configPath, readFile),
      ...(resourceMetadata.available ? {} : { catalogMetadataUnavailable: true }),
      ...(externalCommands.available ? {} : {
        externalCommandsCatalogUnavailable: true,
        ...(externalCommands.reason !== undefined ? { externalCommandsCatalogReason: externalCommands.reason } : {}),
      }),
    };
  } catch {
    return { ok: false, credentials: [], externalCommands: [], reason: 'Could not build credential report from local configuration.' };
  }
}

function formatReadiness(readiness: ReadinessReport | undefined, warnings: DoctorFixItem[] = []): string[] {
  if (readiness === undefined) return [];
  const todo = [...readiness.items.filter((entry) => entry.status === 'manual' || entry.status === 'fixable'), ...warnings];
  return [
    'Readiness:',
    ...readiness.items.map((entry) => {
      const remedy = entry.remedy === undefined ? '' : ` — ${entry.remedy}`;
      return `  ${entry.id}: ${entry.status} — ${entry.evidence}${remedy}`;
    }),
    ...warnings.map(item => `  ${item.id}: ${item.status} — ${item.reason}`),
    todo.length === 0
      ? 'Nothing to do.'
      : `To do (${todo.length}): ${todo.map((entry) => entry.id).join(', ')} — each line above ends with its fix`,
  ];
}

function humanFreeFallback(value: string): string {
  return value.replace(/\s+/g, ' ')
    .split(/\b(?:MEASURED|CHANGED)\s*(?::|\d{4}-\d{2}-\d{2})/i, 1)[0]!
    .replace(/\(📏[^)]*\)/g, '')
    .replace(/\s*[—–·]\s*(?:src|skills|scripts|catalog|test)\/.*$/g, '')
    .replace(/\([^)]*\b(?:src|skills|scripts|catalog|test)\/[\w./:-]+[^)]*\)/g, '')
    .replace(/\b(?:src|skills|scripts|catalog|test)\/[\w./:-]+|\b[\w-]+\.ts(?::\d+)?/g, '')
    .replace(/\s{2,}/g, ' ').trim().replace(/[—–·;,\s]+$/, '');
}

export function humanBreaks(value: string): string | undefined {
  if (value.trim().toLowerCase() === 'unmeasured'
    || /\b\d+ test (failures|errors)\b|\bmeasured\b|\bpostmortem\b|\bquota\b/i.test(value)
    || /[가-힣ㄱ-ㅎㅏ-ㅣ]/.test(value)) return undefined;
  return humanFreeFallback(value) || undefined;
}

function formatCapabilitySummary(summary: DoctorCapabilitySummary): string[] {
  const unavailable = summary.unavailable.map((capability) =>
    `  ${capability.name} — unlock with ${capability.credential}${capability.freeFallback !== undefined && humanFreeFallback(capability.freeFallback) ? `; free alternative: ${humanFreeFallback(capability.freeFallback)}` : ''}`,
  );
  return [
    'Available:',
    ...(summary.available.length === 0 ? ['  None.'] : summary.available.map((capability) => `  ${capability.name} — unlocked by ${capability.credential}`)),
    'Unavailable:',
    ...(unavailable.length === 0 ? ['  None.'] : unavailable),
    'Unknown by credential:',
    ...(summary.unknownCredentials.length === 0 ? ['  Empty.'] : summary.unknownCredentials.map((credential) => `  ${credential}`)),
  ];
}

export function formatDoctorReport(report: DoctorReport, options: { credentials?: boolean } = {}): string {
  if (!report.ok) return `Doctor failed: ${report.reason ?? 'unknown error'}`;
  const capabilitySummary = report.capabilitySummary ?? summarizeDoctorCapabilities(report.credentials);
  const requiredMissing = report.requiredMissing ?? report.externalCommands
    .filter((command) => command.tier === 'required' && (command.status === 'missing' || command.status === 'broken'))
    .map((command) => command.name);
  const resolved = report.credentials.filter((credential) => credential.resolved).length;
  const satisfied = report.credentials.filter((credential) => !credential.resolved && credential.satisfiedBy !== undefined).length;
  return [
    ...formatReadiness(report.readiness, report.warnings),
    ...(report.backendTier ? [`Backend tier: ${report.backendTier.tier} — ${report.backendTier.reasons.join(' ')}`] : []),
    ...(report.backendTier ? [`Existing engines: ${report.backendTier.engines.length ? report.backendTier.engines.join(', ') : 'none detected'} (installation presence; running state is not implied)`] : []),
    ...(requiredMissing.length ? [`⛔ Required commands missing: ${requiredMissing.join(', ')}`] : []),
    `Credentials: ${resolved}/${report.credentials.length} resolved${satisfied ? ` · ${satisfied} satisfied by alternative names` : ''} · details: elanous doctor --credentials`,
    ...(options.credentials ? report.credentials.map((credential) => [
      `${credential.name}: ${credential.resolved ? 'resolved' : 'unresolved'} (${credential.source}) — ${credential.note}`,
      ...(credential.satisfiedBy !== undefined ? [`  Satisfied by: ${credential.satisfiedBy.name} (${credential.satisfiedBy.source})`] : []),
      ...(credential.requiredFor !== undefined ? [`  Required for: ${credential.requiredFor.join(', ')}`] : []),
      ...(credential.freeFallback !== undefined ? [`  Free fallback${credential.freeFallbackMode === 'auto' || credential.freeFallbackMode === 'manual' || credential.freeFallbackMode === 'none' ? ` [${credential.freeFallbackMode}]` : ''}: ${humanFreeFallback(credential.freeFallback)}`] : []),
    ].join('\n')) : []),
    ...(report.catalogMetadataUnavailable ? ['Catalog metadata unavailable: could not read catalog/resources.yaml.'] : []),
    ...(report.retiredConfigKeys ?? []).map(({ path, reason }) => `Retired config key: ${path} — ${reason}`),
    'External commands:',
    ...report.externalCommands.map((command) => {
      const breaks = command.status === 'broken' ? command.breaks_broken ?? command.breaks : command.breaks;
      const visibleBreaks = breaks === undefined ? undefined : humanBreaks(breaks);
      const fix = command.status === 'broken' ? command.fix_broken ?? command.fix : command.fix;
      return [
        `${command.name}: ${command.status === 'skipped' ? `skipped (${command.platforms?.join('/') ?? command.platform}-only)` : `${command.status} (${command.tier})`}${command.detail === undefined ? '' : ` — ${command.detail}`}`,
        ...((command.status === 'missing' || command.status === 'broken') && visibleBreaks !== undefined ? [`  Breaks: ${visibleBreaks}`] : []),
        ...((command.status === 'missing' || command.status === 'broken') && fix !== undefined ? [`  Fix: ${fix}`] : []),
      ].join('\n');
    }),
    ...(report.externalCommandsCatalogUnavailable ? [`External commands catalog unavailable: ${report.externalCommandsCatalogReason ?? 'catalog/external-commands.yaml is unavailable.'}`] : []),
    ...formatCapabilitySummary(capabilitySummary),
    ...(report.modes ? ['모드:', ...report.modes.map((row) => `  ${formatModeLine(row)}`)] : []),
    ...(report.localLlm ? formatDoctorLocalLlm(report.localLlm) : []),
    ...(report.subscriptionBrains?.length ? formatSubscriptionBrains(report.subscriptionBrains) : []),
    ...(report.nodeLts ? formatNodeLts(report.nodeLts) : []),
  ].join('\n');
}

/** ACP-PARITY-DOCTOR — the probe, or nothing in the test runtime without a seam (a real CLI is never run there). */
async function doctorSubscriptionBrains(deps: { probeSubscriptionBrains?: () => Promise<SubscriptionBrain[]> }): Promise<SubscriptionBrain[] | undefined> {
  if (deps.probeSubscriptionBrains) return await deps.probeSubscriptionBrains();
  if (process.env.NODE_ENV === 'test') return undefined;
  try { return await probeSubscriptionBrains(); } catch { return undefined; }
}

/** SUB-ONBOARDING-ZERO-FRICTION — the Node LTS check, or nothing in the test runtime without a seam (no network there). */
async function doctorNodeLts(deps: { probeNodeLts?: () => Promise<NodeLtsCheck> }): Promise<NodeLtsCheck | undefined> {
  if (deps.probeNodeLts) return await deps.probeNodeLts();
  if (process.env.NODE_ENV === 'test') return undefined;
  try { return await checkNodeLts(); } catch { return undefined; }
}

async function requestDoctorAdvice(report: DoctorReport, plan: ReturnType<typeof planDoctorFixes>, deps: DoctorCliDeps): Promise<DoctorAdvice & { provider: string; model: string; ms: number }> {
  const started = Date.now();
  const locale = detectLocale(process.env);
  let provider = 'auto';
  let model = '(none)';
  const failure = (reason: string) => ({ ok: false, reason, summary: '', order: [], manual: [], dropped: 0, provider, model, ms: Date.now() - started });
  const log = (event: 'requested' | 'advised' | 'failed', orderCount = 0, dropped = 0) =>
    debug.log('doctor.advise', event, { provider, model, locale, ms: Date.now() - started, orderCount, dropped, applied: 0 });
  log('requested');
  try {
    const config = deps.userConfig ?? (deps.getUserConfig ?? getUserConfig)();
    const llm = await import('../llm.js');
    const selected = (deps.resolveAdviceProvider ?? llm.decideProviderForConfig)(config);
    provider = selected.provider.replace(/^auto:/, '');
    model = selected.model;
    if (selected.auth === 'none' || provider === 'auto' || !llm.PROVIDERS[provider]) {
      log('failed');
      const remedy = report.readiness?.items.find((item) => item.id === 'provider-decision')?.remedy ?? 'elanous login openai-codex';
      return failure(`LLM 없음 — 구독이 있으면 \`elanous llm detect --probe --apply\`, 없으면 \`${remedy}\`(기기 코드) 뒤 다시 \`elanous doctor --advise\``);
    }
    const advice = await adviseDoctorFixes({
      locale,
      report: report.readiness ?? { items: [] },
      plan: { ...plan, items: plan.items.filter((item) => item.status === 'fixable' && ADVISABLE_DOCTOR_FIX_IDS.has(item.id)) },
      llm: (prompt) =>
      deps.adviseLlm ? deps.adviseLlm(prompt, provider, model) : llm.streamLLM([
        { role: 'system', content: 'Read-only diagnosis. Return JSON only. Never execute commands.' },
        { role: 'user', content: prompt },
      ], () => {}, { provider: llm.PROVIDERS[provider], model }),
    });
    log(advice.ok ? 'advised' : 'failed', advice.order.length, advice.dropped);
    return { ...advice, provider, model, ms: Date.now() - started };
  } catch {
    log('failed');
    return failure('LLM failed or timed out');
  }
}

function formatDoctorAdvice(advice: DoctorAdvice): string {
  if (!advice.ok) return advice.reason ?? 'LLM failed or timed out';
  return [
    `LLM 조언: ${advice.summary}`,
    '순서  항목  수리 id  이유',
    ...advice.order.map((entry, index) => `${index + 1}.  ${entry.readinessId}  ${entry.fixId ?? '사람 할 일'}  ${entry.why}`),
    ...advice.manual.map((entry) => `사람 할 일: ${entry}`),
    `버린 제안 ${advice.dropped}개`,
  ].join('\n');
}

function formatDoctorAdviceProposal(advice: DoctorAdvice, report: DoctorReport): { text: string; itemId: string; observedValue: string } | null {
  const proposal = advice.ok ? advice.order[0] : undefined;
  if (!proposal) return null;
  const observation = report.readiness?.items.find((item) => item.id === proposal.readinessId);
  if (!observation) return null;
  const observedValue = `${observation.status}: ${observation.evidence}`;
  return {
    itemId: proposal.readinessId,
    observedValue,
    text: [
      `LLM 제안: ${proposal.why}`,
      `운영 팩 항목 id: ${proposal.readinessId}`,
      `현재 관측값: ${observedValue}`,
    ].join('\n'),
  };
}

async function recordDoctorAdviceResponse(
  proposal: { itemId: string; observedValue: string },
  accepted: boolean,
): Promise<void> {
  debug.log('doctor.advise', accepted ? 'accepted' : 'rejected', {
    itemId: proposal.itemId,
    observedValue: proposal.observedValue,
    applied: 0,
  });
}

async function presentDoctorAdviceProposal(
  advice: DoctorAdvice,
  report: DoctorReport,
  deps: DoctorCliDeps,
  json: boolean,
  announce: (text: string) => void,
): Promise<{ proposal: { itemId: string; observedValue: string }; response: boolean | null; text: string } | null> {
  const formatted = formatDoctorAdviceProposal(advice, report);
  if (!formatted) return null;
  const proposal = { itemId: formatted.itemId, observedValue: formatted.observedValue };
  const interactive = deps.adviceInteractive ?? (process.stdin.isTTY === true && (json ? process.stderr.isTTY === true : process.stdout.isTTY === true));
  if (!interactive) return { proposal, response: null, text: formatted.text };
  announce(formatted.text);
  const accepted = await (deps.confirmAdvice ?? ((message) => confirmDoctorAdvice(message, json)))('이 제안을 수락할까요? [y/N] ');
  await recordDoctorAdviceResponse(proposal, accepted);
  return { proposal, response: accepted, text: `${formatted.text}\n응답: ${accepted ? '수락' : '거절'}` };
}

async function confirmDoctorAdvice(message: string, json: boolean): Promise<boolean> {
  const prompt = createInterface({ input: process.stdin, output: json ? process.stderr : process.stdout });
  try { return /^(y|yes)$/i.test((await prompt.question(message)).trim()); }
  catch { return false; }
  finally { prompt.close(); }
}

export function registerDoctorCommand(program: Command, deps: DoctorCliDeps = {}): void {
  const out = deps.out ?? { log: (value: string) => writeStdoutJson(`${value}\n`) };
  const err = deps.err ?? { error: (value: string) => console.error(value) };
  const setExitCode = deps.setExitCode ?? ((code: number) => { process.exitCode = code; });
  const registerDoctorLogSink = deps.registerDoctorLogSink ?? (async () =>
    (await import('../domains/standalone-log-sink.js')).registerStandaloneLogSink('cli'));
  const flushDoctorLogs = deps.flushDoctorLogs ?? (() => debug.flush());
  program.command('bootstrap')
    .description('Install safe first-run tools and add elanous to PATH')
    .action(async () => {
      try {
        const result = runBootstrap(deps);
        if (!result.ok) {
          err.error('Bootstrap could not finish all safe repairs; run `eln bootstrap` again or `eln doctor --fix --yes` for details.');
          setExitCode(1);
          return;
        }
        for (const line of result.manual) await out.log(`Manual (sudo may be needed): ${line}`);
        if (result.pending.length) await out.log(`${BOOTSTRAP_PENDING_PREFIX} ${result.pending.join(', ')} — run: elanous doctor --fix --yes`);
        await out.log(`Bootstrap ready (${result.marker})`);
      } catch (error) {
        err.error(`Bootstrap failed: ${error instanceof Error ? error.message : String(error)}`);
        setExitCode(1);
      }
    });
  const doctor = program.command('doctor')
    .description('Reports whether credentials resolve and where each resolution comes from')
    .option('--json', 'structured output');
  doctor.command('node-modules')
    .description('Check installed top-level packages against bun.lock (read-only)')
    .option('--dir <tree>', 'tree to check', process.cwd())
    .option('--all', 'also check nested package.json trees')
    .option('--json', 'structured output')
    .action(async (opts: { dir: string; all?: boolean; json?: boolean }, command: Command) => {
      const json = opts.json || command.parent?.opts().json === true;
      let dirs: string[];
      try { dirs = opts.all ? nodeModulesTrees(opts.dir) : [resolve(opts.dir)]; }
      catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        if (json) await out.log(JSON.stringify({ status: 'unreadable', reason }));
        else await out.log(`unreadable: ${reason}`);
        setExitCode(1);
        return;
      }
      const checks = dirs.map(checkNodeModules);
      await out.log(json ? JSON.stringify(opts.all ? checks : checks[0], null, 2) : checks.map(formatNodeModulesCheck).join('\n'));
      if (checks.some((check) => check.status !== 'ok')) setExitCode(1);
    });
  // DOCTOR-REMEDY-CATALOG — the doctor's door to the signed remedy catalog (the same module the desktop first run uses).
  doctor.command('remedy')
    .description('Signed remedy catalog: each mirror\'s manifest (verified or why not), or fetch a symptom\'s part into the verified store')
    .option('--symptom <code>', 'fetch this symptom\'s part (e.g. FIRSTRUN_DEPS_MISSING)')
    .option('--package <tgz>', 'the CLI package the part must fit (its sha256 selects the part)')
    .option('--app-version <v>', 'the desktop app version (default: this Elanous release)')
    .option('--store <dir>', 'verified parts store (default: the desktop app\'s parts store on Windows, else <state root>/parts)')
    .option('--json', 'structured output')
    .action(async (opts: { symptom?: string; package?: string; appVersion?: string; store?: string; json?: boolean }, command: Command) => {
      const json = opts.json || command.parent?.opts().json === true;
      const remedy = await import('../../apps/desktop/src/doctor-remedy.js');
      // review r1 ④: the app ships with the same release as this CLI — a guessed 0.0.0 would hide parts gated by min_app_version
      const appVersion = opts.appVersion ?? (JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../package.json'), 'utf8')) as { version: string }).version;
      const policy = deps.remedyDeps?.policy ?? remedy.repairPolicy();
      // the app's own store on Windows (policy store_dir under %LOCALAPPDATA%) · elsewhere under the isolated state root
      const store = opts.store ?? (process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, ...policy.storeDir.split('\\'))
        : join((await import('../autopilot/state-paths.js')).elanousStateRoot(), 'parts'));
      if (!opts.symptom) {
        const mirrors = [];
        for (const m of policy.mirrors) {
          try {
            const res = await fetch(m.base + policy.manifestName, { signal: AbortSignal.timeout(policy.manifestTimeoutMs) });
            if (!res.ok) { mirrors.push({ id: m.id, status: `http-${res.status}` }); continue; }
            const manifest = remedy.verifyManifest(await res.text(), policy.trustedKeys);
            mirrors.push({ id: m.id, status: 'verified', published_at: manifest.published_at, parts: manifest.parts.length });
          } catch (error) {
            mirrors.push({ id: m.id, status: error instanceof remedy.RepairError ? error.code : 'REPAIR_MANIFEST_UNREACHABLE' });
          }
        }
        const catalog = Object.entries(policy.catalog).map(([symptom, row]) => ({ symptom, title: row.title, remedies: row.remedies }));
        await out.log(json ? JSON.stringify({ mirrors, catalog, store }, null, 2)
          : [...mirrors.map((m) => `mirror ${m.id}: ${m.status}${'parts' in m ? ` · ${m.parts} parts · ${m.published_at}` : ''}`),
            ...catalog.map((c) => `${c.symptom}: ${c.remedies.join(' → ')}`)].join('\n'));
        if (!mirrors.some((m) => m.status === 'verified')) setExitCode(1);
        return;
      }
      const packageSha256 = opts.package ? await remedy.sha256File(resolve(opts.package)) : undefined;
      const lines: string[] = [];
      // The Windows Bun archive is keyed by the installer pin and architecture.
      const version = opts.symptom === 'BUN_RUNTIME_MISSING' && (deps.platform ?? process.platform) === 'win32'
        ? readBunPin(deps.repositoryRoot ?? repositoryRoot) : null;
      const match = version ? { version, arch: deps.arch ?? process.arch } : undefined;
      const found = await remedy.findPart({ symptom: opts.symptom, packageSha256, appVersion, match }, {
        store, policy, fetchImpl: deps.remedyDeps?.fetchImpl, onLine: (l) => lines.push(l),
      });
      await out.log(json ? JSON.stringify({ ...found, lines }, null, 2) : [...lines, found.ok ? `ok: ${found.path}` : remedy.repairMissLine(found, policy)].join('\n'));
      if (!found.ok) setExitCode(1);
    });
  // NETWORK-PREFLIGHT-CHECK — each place the app reaches: pass / blocked / slow · alternatives · the IT allow-list request.
  doctor.command('network')
    .description('Network preflight: updates, doctor-remedy mirrors, Codex trial relay, ChatGPT/OpenAI, npm, GitHub — pass/blocked/slow, alternatives and an IT allow-list request (nothing is sent)')
    .option('--json', 'structured output')
    .option('--save <dir>', 'also write network-preflight.json and network-preflight.txt (Korean summary) into this folder')
    .action(async (opts: { json?: boolean; save?: string }, command: Command) => {
      const json = opts.json === true || command.parent?.opts().json === true;
      const { runNetworkPreflight, formatPreflightKo } = await import('./network-preflight.js');
      const report = await (deps.networkPreflight ?? runNetworkPreflight)();
      const text = formatPreflightKo(report);
      if (opts.save) {
        mkdirSync(opts.save, { recursive: true });
        writeFileSync(join(opts.save, 'network-preflight.json'), `${JSON.stringify(report, null, 2)}\n`);
        writeFileSync(join(opts.save, 'network-preflight.txt'), `${text}\n`);
      }
      await out.log(json ? JSON.stringify(report, null, 2) : text);
      if (report.results.some((r) => r.required && r.status === 'blocked')) setExitCode(1);
    });
  // PREGATE-RUNTIME-DRIFT-P0: the running pregate (hand copy under ~/elanous-hq) vs main — exit 1 drift/missing · 2 unmeasured.
  doctor.command('pregate-runtime')
    .description('Pregate runtime drift: each runtime tools file (pregate.py · promise-check.py) sha256 vs the same path on main — drift · runtime-missing · unmeasured (an unread main is never ok)')
    .option('--runtime-dir <dir>', 'the running tools folder (default ${hq.root}/seat-state/RES/tools)')
    .option('--repo <dir>', 'git repo holding main (default ${hq.root}/repo.git)')
    .option('--ref <ref>', 'compare against this ref (default: origin main tip by ls-remote · fetched when absent)')
    .option('--file <name...>', 'tools files to compare (add promise-check.py once it is on main · #47238)', ['pregate.py'])
    .option('--json', 'structured output')
    .action(async (opts: { runtimeDir?: string; repo?: string; ref?: string; file: string[]; json?: boolean }, command: Command) => {
      const json = opts.json === true || command.parent?.opts().json === true;
      const { gitMainReader, originMainSha, pregateRuntimeDrift } = await import('../kit/pregate-runtime/drift.js');
      // HOST-PATH-LITERALS: the HQ root comes from the host-path roots (config paths.hqRoot ⊕ ELANOUS_HQ_ROOT), never a home literal
      const { liveHostPaths } = await import('../kit/host-paths/live.js');
      const hqRoot = liveHostPaths().roots.hqRoot;
      const repo = opts.repo ?? join(hqRoot, 'repo.git');
      const runtimeDir = opts.runtimeDir ?? join(hqRoot, 'seat-state', 'RES', 'tools');
      let readMain: (file: string) => Buffer | null;
      try { readMain = gitMainReader(repo, opts.ref ?? originMainSha(repo)); }
      catch (e) { const why = e instanceof Error ? e.message : String(e); readMain = () => { throw new Error(why); }; }
      const report = pregateRuntimeDrift({ runtimeDir, files: opts.file, readMain });
      await out.log(json ? JSON.stringify(report, null, 2) : report.line);
      if (!report.ok) setExitCode(report.rows.some((r) => r.state === 'drift' || r.state === 'runtime-missing') ? 1 : 2);
    });
  doctor.command('host')
    .description('Check fleet host readiness (membership needs a repository checkout and a named remote worker)')
    .argument('<host>', "SSH name in fleet intent; an unknown name fails membership; 'local' checks readiness without membership")
    .option('--role <role>', 'host role: worker or hq', 'worker')
    .option('--fix', 'attempt policy-controlled repair of a broken tailnet route')
    .option('--json', 'structured output')
    .action(async (host: string, opts: { role: string; json?: boolean; fix?: boolean }, command: Command) => {
      if (opts.role !== 'worker' && opts.role !== 'hq') {
        err.error('--role must be worker or hq');
        setExitCode(1);
        return;
      }
      const json = opts.json === true || command.parent?.opts().json === true;
      let membership: HostDoctorOptions['membership'];
      if (opts.role === 'worker' && host !== 'local') {
        if (deps.hostDoctorMembership) membership = await deps.hostDoctorMembership();
        else {
          let intent: NonNullable<HostDoctorOptions['membership']>['intent'] = null;
          let machines: NonNullable<HostDoctorOptions['membership']>['machines'] = null;
          let parentHosts: NonNullable<HostDoctorOptions['membership']>['parentHosts'] = null;
          let intentError: string | undefined;
          let machinesError: string | undefined;
          let parentHostsError: string | undefined;
          try { intent = loadMachineLedger(deps.repositoryRoot ?? repositoryRoot); } catch (error) { intentError = observationError(error); }
          try { machines = await (deps.hostDoctorMachineResources ?? listMachineResources)(); } catch (error) { machinesError = observationError(error); }
          try {
            // UserConfig permits one parent object or an array of parent objects, never a bare host string.
            const configured = (deps.userConfig ?? (deps.getUserConfig ?? getUserConfig)()).taskAgent?.parentHost;
            if (configured === null) parentHostsError = 'taskAgent.parentHost is null';
            else parentHosts = configured === undefined ? [] : Array.isArray(configured) ? configured : [configured];
          } catch (error) { parentHostsError = observationError(error); }
          membership = { intent, machines, parentHosts, intentError, machinesError, parentHostsError };
        }
      }
      // SPOT-ONBOARD-ONE-DEFINITION: the host's onboarding kind (relay | permanent) from the one definition · unreadable = permanent default
      const onboard = (() => {
        try {
          const od = require('../kit/onboard-done/index.js') as typeof import('../kit/onboard-done/index.js');
          const d = od.loadOnboardDone(); const k = od.liveOnboardKind(host, d);
          return { kind: k.kind, tools: od.onboardSpec(k.kind, d).tools };
        } catch { return undefined; }
      })();
      const report = await runHostDoctor({ host, role: opts.role, fix: opts.fix, remote: deps.hostDoctorRemote, expected: deps.hostDoctorExpected, membership, ...(onboard ? { onboard } : {}) });
      await out.log(json ? JSON.stringify(report, null, 2) : formatHostDoctorLines(report).join('\n'));
      if (!report.ok) setExitCode(1);
    });
  doctor.command('auto-long-run')
    .description('Record one automatic doctor visit when a running Pod crosses 60 minutes')
    .argument('<runId>', 'run id whose ledger receives the visit')
    .requiredOption('--started-at <iso>', 'Pod status.startTime as an ISO timestamp')
    .option('--json', 'structured output')
    .action(async (runId: string, opts: { startedAt: string; json?: boolean }, command: Command) => {
      const json = opts.json === true || command.parent?.opts().json === true;
      try {
        await registerDoctorLogSink();
        const result = recordAutoLongRunVisit({ runId, startedAt: opts.startedAt,
          ...(deps.doctorAutoLongRunNow ? { now: deps.doctorAutoLongRunNow() } : {}),
          ...(deps.doctorVisitLedgerDir !== undefined ? { dir: deps.doctorVisitLedgerDir } : {}) });
        await out.log(json ? JSON.stringify(result) : `doctor auto-long-run: runId=${runId} status=${result.status}`);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        const reason = `doctor visit not recorded: ${detail}`;
        if (json) await out.log(JSON.stringify({ status: 'rejected', reason }));
        else err.error(reason);
        setExitCode(1);
      } finally {
        flushDoctorLogs();
      }
    });
  doctor.command('visit')
    .description('Record a doctor visit (triage symptom) in the run ledger of that run')
    .argument('<runId>', 'run id whose ledger receives the visit')
    .requiredOption('--symptom <symptom>', `closed symptom list: ${DOCTOR_SYMPTOMS.join(', ')}`)
    .requiredOption('--from <who>', `closed sender list: ${DOCTOR_VISIT_SOURCES.join(', ')}`)
    .option('--evidence <text>', 'free-text evidence recorded with the visit')
    .option('--json', 'structured output')
    .action(async (runId: string, opts: { symptom: string; from: string; evidence?: string; json?: boolean }, command: Command) => {
      const json = opts.json === true || command.parent?.opts().json === true;
      if (!isDoctorSymptom(opts.symptom)) {
        const reason = `unknown symptom: ${opts.symptom} — closed list: ${DOCTOR_SYMPTOMS.join(', ')}`;
        if (json) await out.log(JSON.stringify({ status: 'rejected', reason }));
        else err.error(reason);
        setExitCode(1);
        return;
      }
      if (!isDoctorVisitSource(opts.from)) {
        const reason = `unknown from: ${opts.from} — closed list: ${DOCTOR_VISIT_SOURCES.join(', ')}`;
        if (json) await out.log(JSON.stringify({ status: 'rejected', reason }));
        else err.error(reason);
        setExitCode(1);
        return;
      }
      try {
        await registerDoctorLogSink();
        const visit = recordDoctorVisit({
          runId,
          from: opts.from,
          symptom: opts.symptom,
          ...(opts.evidence !== undefined ? { evidence: opts.evidence } : {}),
          ...(deps.doctorVisitLedgerDir !== undefined ? { dir: deps.doctorVisitLedgerDir } : {}),
          ...(deps.doctorVisitIncidentRoot !== undefined ? { incidentRoot: deps.doctorVisitIncidentRoot } : {}),
        });
        await out.log(json ? JSON.stringify(visit) : `doctor visit recorded: runId=${runId} from=${opts.from} symptom=${opts.symptom}${visit.evidence !== undefined ? ` evidence=${visit.evidence}` : ''}${visit.incidentPrecedents !== undefined ? ` incident-precedents=${visit.incidentPrecedents.length}` : ''}`);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        if (json) await out.log(JSON.stringify({ status: 'rejected', reason }));
        else err.error(reason);
        setExitCode(1);
      } finally {
        flushDoctorLogs();
      }
    });
  doctor.command('review-brief')
    .description('Build a review-round card from saved reviews for the current PR head')
    .requiredOption('--pr <number>', 'PR number')
    .option('--json', 'structured output')
    .action(async (opts: { pr: string; json?: boolean }, command: Command) => {
      const json = opts.json === true || command.parent?.opts().json === true;
      const pr = Number(opts.pr);
      if (!Number.isSafeInteger(pr) || pr <= 0) {
        const reason = 'PR number must be a positive integer';
        if (json) await out.log(JSON.stringify({ status: 'rejected', reason })); else err.error(reason);
        setExitCode(1);
        return;
      }
      try {
        const brief = readDoctorReviewBrief(pr, deps.readReviewBriefPr, deps.reviewResultsDir);
        const event = reviewBriefEvidence(brief);
        const intentBlock = typeof event.intentBlock === 'string' ? event.intentBlock : null;
        if (deps.reviewBriefLog) deps.reviewBriefLog(event);
        else {
          await (await import('../domains/standalone-log-sink.js')).registerStandaloneLogSink('cli');
          debug.log('doctor.review', 'brief-issued', event);
          debug.flush();
        }
        await out.log(json ? JSON.stringify({ ...brief, intentBlock }, null, 2) : [
          `PR #${pr} · ${brief.status} · rounds=${brief.rounds} · head=${brief.head.slice(0, 12)} · verdict=${brief.reviewedVerdict} · rx=${brief.rx}`,
          ...(brief.dispositionEvidence ? [`Source: PR author disposition (current head review unmeasured) · ${brief.dispositionEvidence}`] : []),
          ...(brief.goalQuestion ? [`Original question: ${brief.goalQuestion}`] : []),
          ...(brief.acceptanceSignal.length ? ['Acceptance signal:', ...brief.acceptanceSignal.map((item) => `  - ${item}`)] : []),
          `Core items (${brief.coreItems.length}/${brief.totalCoreItems}):`,
          ...brief.coreItems.map((item) => `  [${item.kind}] ${item.text}`),
          ...(brief.omittedCoreItems ? [`Core items omitted: ${brief.omittedCoreItems}; source files: ${brief.resultPaths.join(', ')}`] : []),
          `Prior findings (${brief.priorFindings.length}/${brief.totalPriorFindings}):`, ...brief.priorFindings.map((item) => `  [${item.kind} · ${item.sourceHead.slice(0, 12)}] ${item.text}`),
          ...(brief.omittedPriorFindings ? [`Prior findings omitted: ${brief.omittedPriorFindings}; source files: ${brief.resultPaths.join(', ')}`] : []),
          `Scope candidates (${brief.scopeItems.length}/${brief.totalScopeItems}):`, ...brief.scopeItems.map((item) => `  [${item.kind}] ${item.text}`),
          ...(brief.omittedScopeItems ? [`Scope candidates omitted: ${brief.omittedScopeItems}; source files: ${brief.resultPaths.join(', ')}`] : []),
          ...(brief.resultPaths.length ? [`Review source files: ${brief.resultPaths.join(', ')}`] : []),
          `Scope boundary: ${brief.scopeBoundary}`,
          ...(intentBlock ? ['R3 intent shadow output:', intentBlock] : []),
          ...(brief.reason ? [`Reason: ${brief.reason}`] : []),
        ].join('\n'));
      } catch (error) {
        const reason = observationError(error);
        if (json) await out.log(JSON.stringify({ status: 'unavailable', pr, reason })); else err.error(reason);
        setExitCode(1);
      }
    });
  doctor.command('status')
    .description('Summarize recorded doctor visits by symptom with recent visit lines')
    .option('--run <runId>', 'limit the summary to one run ledger')
    .option('--json', 'structured output')
    .action(async (opts: { run?: string; json?: boolean }, command: Command) => {
      const json = opts.json === true || command.parent?.opts().json === true;
      const ledgerScope = deps.doctorVisitLedgerDir !== undefined ? { dir: deps.doctorVisitLedgerDir } : {};
      if (opts.run !== undefined && !doctorVisitRunExists(opts.run, ledgerScope)) {
        const reason = `없음: 런 원장이 없습니다 (runId=${opts.run})`;
        if (json) await out.log(JSON.stringify({ status: 'rejected', reason }));
        else err.error(reason);
        setExitCode(1);
        return;
      }
      const visits = readDoctorVisits(opts.run, ledgerScope);
      let reviewEvents: Array<{ timestamp?: string; sequence?: number; runId?: string; key?: string; evidence?: string }>;
      try {
        reviewEvents = (deps.readReviewBriefEvents ?? ((runId?: string) => readReviewBriefEventsFromLogs(logsDbPath(), runId)))(opts.run);
      } catch (error) {
        const reason = observationError(error);
        if (json) await out.log(JSON.stringify({ status: 'unavailable', reason, recordedVisits: visits }, null, 2));
        else await out.log(`Doctor status unavailable: ${reason}\nRecorded doctor visits: ${visits.length}`);
        setExitCode(1);
        return;
      }
      const statusVisits = [...visits, ...doctorReviewVisits(reviewEvents)];
      const counts = Object.fromEntries(DOCTOR_SYMPTOMS.map((symptom: DoctorSymptom) => [symptom, 0])) as Record<DoctorSymptom, number>;
      for (const visit of statusVisits) counts[visit.symptom] += 1;
      if (json) {
        await out.log(JSON.stringify({ total: statusVisits.length, counts, visits: statusVisits }, null, 2));
        return;
      }
      await out.log([
        `Doctor visits: ${statusVisits.length}`,
        ...DOCTOR_SYMPTOMS.map((symptom: DoctorSymptom) => `  ${symptom}: ${counts[symptom]}`),
        'Recent visits:',
        ...statusVisits.map((visit) => `  ${visit.timestamp ?? 'unknown-time'}${visit.runId ? ` runId=${visit.runId}` : ''} from=${visit.from} symptom=${visit.symptom}${visit.evidence !== undefined ? ` evidence=${visit.evidence}` : ''}`),
        ...(statusVisits.length === 0 ? ['  none'] : []),
      ].join('\n'));
    });
  const env = deps.env ?? process.env;
  const locale = limitedModeLocale(env.ELANOUS_LANG ?? env.LANG ?? Intl.DateTimeFormat().resolvedOptions().locale);
  const words = windowsPolicy.windows.upgrade[locale];
  const preview = {
    ko: { wsl: '설정·좌석·금고·프로젝트를 WSL로 복사하고 Windows 원본은 유지합니다. 설치 시 관리자 승인과 재시작이 필요할 수 있습니다.',
      native: 'Windows 원본으로 돌아갑니다. WSL에서 변경한 내용은 복사하지 않습니다.', ask: '계속할까요? [y/N] ', cancel: '전환을 취소했습니다. 자동 실행 시 --yes로 확인하세요.' },
    en: { wsl: 'Copy settings, seats, vault and projects to WSL. Windows originals stay intact. Installation may need administrator approval and a restart.',
      native: 'Return to the Windows originals without copying changes from WSL.', ask: 'Continue? [y/N] ', cancel: 'Switch cancelled. Use --yes to confirm non-interactively.' },
  }[locale];
  preview.wsl += '\n' + words.sync_preview;
  const modeAction = async (mode: import('../platform/win-mode-switch.js').WindowsModeAction, opts: { yes?: boolean; json?: boolean } = {}) => {
    const confirm = deps.confirmWindowsMode ?? (process.stdin.isTTY && !opts.json ? (q: string) => confirmDoctorAdvice(q, false) : undefined);
    if (mode === 'wsl' || mode === 'native') {
      if (!opts.json) await out.log(preview[mode]);
      if (!opts.yes && !(await confirm?.(preview.ask))) {
        await out.log(opts.json ? JSON.stringify({ ok: false, status: 'cancelled', preview: preview[mode] }) : preview.cancel);
        setExitCode(1);
        return;
      }
    }
    const { applyWindowsMode } = await import('./doctor-fix.js');
    const result = await applyWindowsMode(mode, { ...deps, yes: opts.yes, continueNative: doctor.opts().continueNative, confirmWindowsMode: confirm });
    await out.log(opts.json ? JSON.stringify({ ok: result.ok, reason: 'reason' in result ? result.reason : undefined,
      backupPath: result.ok && 'backupPath' in result ? result.backupPath : undefined, status: 'status' in result ? result.status : result.ok ? mode : 'failed' }) : result.line);
    if (!result.ok) setExitCode(1);
  };
  for (const action of ['wsl-transfer', 'wsl-receive', 'wsl-resume', 'wsl-state'] as const) {
    doctor.command(action, { hidden: true }).action(() => modeAction(action, { yes: doctor.opts().yes, json: doctor.opts().json }));
  }
  doctor.option('--wsl', words.enable).option('--native', words.back).option('--continue-native', words.continue_native);
  doctor
    .option('--credentials', 'show per-credential details in human-readable output')
    .option('--bundle', 'write a redacted diagnostics archive for support')
    .option('--upload', 'send the bundle to diagnostics.uploadUrl after consent (requires --bundle)')
    .option('--out <dir>', 'output directory for --bundle')
    .option('--fix', 'show repairs; git installation asks on a TTY (other repairs require --yes)')
    .option('--add <tool>')
    .option('--user-path <dir>', 'Windows: add one directory to the user PATH (HKCU\\Environment · value kind kept · add only · WM_SETTINGCHANGE)')
    .option('--setup-tools', 'also repair missing installer prerequisites (requires --fix --yes)')
    .option('--advise', 'ask the configured LLM to rank catalog repairs (read-only advice)')
    .option('--yes', 'apply planned doctor repairs (--fix), or confirm bundle upload (--bundle --upload)')
    .option('--sudo', 'also run the planned sudo install lines — only where `sudo -n true` works (requires --fix --yes)')
    .option('--restart', 'restart the nexus service when it runs a different version than this installed copy, then verify it (requires --fix --yes · interrupts bots, terminals and running turns)')
    .option('--onboarding', 'can this machine use its AI tools now? env ⊕ one row per tool on this side (Windows native · WSL · macOS · Linux) — installed · version · signed in · fix · person step (graphs/policies/onboarding-tools.yaml) · with --fix --yes runs the fix lines')
    .option('--classroom', 'same as --onboarding')
    .option('--events', 'with --onboarding: print progress as JSON lines (step · approval waiting/approved/declined · restart) for the setup screens')
    .option('--upgrade', 'after an update: carry out only the doctor contract items that are new or moved since this installation last passed (graphs/policies/doctor-contract.yaml · user scope only · never asks for administrator)')
    .action(async (opts: { json?: boolean; credentials?: boolean; bundle?: boolean; upload?: boolean; out?: string; add?: string; fix?: boolean; setupTools?: boolean; advise?: boolean; yes?: boolean; sudo?: boolean; restart?: boolean; onboarding?: boolean; classroom?: boolean; events?: boolean; upgrade?: boolean }) => {
      // WIN-ONBOARD-USER-PATH-EXPAND-SZ — the onboarding PATH fix line, runnable by hand; the one door is ensureWinUserPathDir.
      const userPathDir = (opts as { userPath?: string }).userPath;
      if (userPathDir !== undefined) {
        const onboarding = await (deps.loadOnboarding ?? (() => import('./doctor-onboarding.js')))();
        const probe = deps.onboardingDeps ?? onboarding.liveOnboardingDeps();
        const { ensureWinUserPathDir, isWinUserPathDir } = await import('../platform/win-node-install.js');
        if (probe.platform !== 'win32' || !isWinUserPathDir(userPathDir) || Object.keys(opts).some(key => key !== 'userPath' && key !== 'json')) {
          err.error('usage: elanous doctor --user-path "<C:\\dir or \\\\server\\share\\dir>" [--json]  (Windows · one absolute directory · no ; or quotes)');
          setExitCode(1);
          return;
        }
        const added = ensureWinUserPathDir(userPathDir, { run: (cmd, args, env) => probe.run(cmd, [...args], env), env: probe.env });
        await out.log(opts.json ? JSON.stringify(added)
          : added.ok ? `user PATH ${added.updated ? '+=' : 'has'} ${userPathDir}` : `user PATH: ${added.error}`);
        if (!added.ok) setExitCode(1);
        return;
      }
      if (opts.add === 'powershell-7' || opts.add === 'git-bash') {
        // WIN-DOCTOR-SYSTEM-PWSH7-ADDITIVE — the system-wide PowerShell 7 is the person's choice (대표 12-16 · additive): this row only.
        const onboarding = await (deps.loadOnboarding ?? (() => import('./doctor-onboarding.js')))();
        const probe = deps.onboardingDeps ?? onboarding.liveOnboardingDeps();
        const added = probe.platform === 'win32' && !Object.keys(opts).some(key => key !== 'add' && key !== 'json')
          ? onboarding.addOnboardingTool(probe, opts.add, deps.onboardingFixRunner ?? onboarding.liveOnboardingFixRunner(probe.platform)) : null;
        if (!added) {
          err.error(opts.add === 'git-bash' ? 'usage: elanous doctor --add git-bash [--json] (Windows)'
            : 'usage: elanous doctor --add powershell-7 [--json]  (Windows · optional system-wide PowerShell 7 · Elanous uses its own)');
          setExitCode(1);
          return;
        }
        const { row, ran } = added;
        if (opts.json) await out.log(JSON.stringify({ tool: row.tool, status: row.status, path: row.path, version: row.version, ran }));
        else {
          for (const r of ran) await out.log(`fix ${r.id}: ${r.code === 0 ? 'ok' : `exit ${r.code}`} — ${r.line}`);
          await out.log(`${row.label}: ${row.status === 'ok' ? `${row.version ?? 'installed'} · ${row.path}` : row.status}${row.human && row.status !== 'ok' ? ` — ${row.human}` : ''}`);
        }
        if (row.status !== 'ok') setExitCode(1);
        return;
      }
      if (opts.add !== undefined) {
        const { addWindowsRust, formatRustStep, liveRustRunner, rustUsage } = await import('../platform/win-rust.js');
        const onboarding = await (deps.loadOnboarding ?? (() => import('./doctor-onboarding.js')))();
        const probe = deps.onboardingDeps ?? onboarding.liveOnboardingDeps();
        if (opts.add !== 'rust' || probe.platform !== 'win32' || Object.keys(opts).some(key => key !== 'add' && key !== 'json')) {
          err.error(rustUsage(probe.env));
          setExitCode(1);
          return;
        }
        const admin = deps.onboardingAdminRunner === undefined
          ? onboarding.liveAdminRunner(probe.env, 'cmd /c elanous doctor --add rust').runner
          : deps.onboardingAdminRunner ?? undefined;
        const row = addWindowsRust({ probe, run: deps.onboardingFixRunner ?? liveRustRunner(probe.env), admin },
          line => { if (!opts.json) void out.log(line); });
        const { summary, human, steps, firstFailure } = row;
        if (opts.json) await out.log(JSON.stringify({ status: row.status, summary, human, restartRequired: row.restartRequired, cargoPath: row.cargoPath, steps, firstFailure }));
        else await out.log([summary, human, firstFailure && formatRustStep(firstFailure)].filter(Boolean).join(' · '));
        if (firstFailure || row.status !== 'ok') setExitCode(1);
        return;
      }
      const switches = opts as typeof opts & { wsl?: boolean; native?: boolean };
      if (doctor.opts().continueNative && !switches.native) return modeAction('invalid', opts);
      if (switches.wsl || switches.native) {
        const { windowsModeRequest } = await import('./doctor-onboarding.js');
        const mode = windowsModeRequest(switches);
        if (mode) return modeAction(mode, opts);
      }
      if (opts.upgrade) {
        // DOCTOR-CONTRACT-REV (대표 12-18 08:2x): the upgrade doors (desktop first run after an update · daemon start · after `eln update`)
        // call this — only the contract items whose rev moved, each through its own onboarding row. A failure never fails the caller.
        const onboarding = await (deps.loadOnboarding ?? (() => import('./doctor-onboarding.js')))();
        const contractMod = await import('./doctor-contract.js');
        const probe = deps.onboardingDeps ?? onboarding.liveOnboardingDeps();
        const policy = onboarding.loadOnboardingPolicy();
        const contractDir = deps.doctorContractDir ?? (await import('../elanous-config-dir.js')).getElanousConfigDir();
        // DOCTOR-CONTRACT-CLI-TRIGGER: two doors at once (daemon start ⊕ after update) — the second ends as busy, never twice.
        (await import('node:fs')).mkdirSync(contractDir, { recursive: true });
        const kickMod = await import('./doctor-contract-kick.js');
        let lock: Awaited<ReturnType<typeof kickMod.takeDoctorContractLock>>;
        try { lock = await kickMod.takeDoctorContractLock(contractDir, deps.doctorContractPipe?.platform, deps.doctorContractFlock, deps.doctorContractPipe?.listen); }
        catch (error) {
          // no OS lock here (e.g. musl without libc.so.6 · FU): an honest «unavailable», never a pass without the lock · rc 0
          if (!(error instanceof kickMod.DoctorContractLockUnavailable)) throw error;
          debug.log('doctor.contract', 'lock-unavailable', { reason: error.message }, { level: 'warn' });
          // ledger row WITHOUT the lock: append-only, never the shared state file (a holder may be writing it — #47783 r1e must ②).
          // The state is untouched, so every pending item is simply pending again on the next door.
          try { (await import('./doctor-contract.js')).appendDoctorContractAttempt(contractDir, { status: 'lock-unavailable', reason: error.message }); }
          catch { /* the honest line below still goes out */ }
          await out.log(opts.json || opts.events ? JSON.stringify({ unavailable: 'lock', reason: error.message }) : `doctor --upgrade: ${error.message} — nothing was changed`);
          return;
        }
        if (!lock) { await out.log(opts.json || opts.events ? JSON.stringify({ busy: true }) : 'doctor --upgrade: another run is in progress'); return; }
        let result: import('./doctor-contract.js').DoctorUpgradeResult;
        try {
          const contract = deps.doctorContract ?? contractMod.loadDoctorContract(undefined, { toolIds: policy.tools.map(t => t.id) });
          result = contractMod.runDoctorUpgrade({
            probe, policy, contract, buildReport: onboarding.buildOnboardingReport,
            run: deps.onboardingFixRunner ?? onboarding.liveOnboardingFixRunner(probe.platform),
            statePath: contractMod.doctorContractStatePath(contractDir),
          });
        } catch (error) {
          err.error(`doctor --upgrade: ${error instanceof Error ? error.message : String(error)}`);
          setExitCode(1);
          return;
        } finally { await lock.release(); }
        debug.log('doctor.contract', 'upgrade', { rev: result.contractRev, from: result.fromRev ?? null, pending: result.pending,
          outcomes: result.outcomes.map(o => `${o.id}:${o.result}`) });
        if (opts.json || opts.events) await out.log(JSON.stringify(opts.events ? { t: 'upgrade', ...result } : result, null, opts.events ? 0 : 2));
        else for (const line of contractMod.formatDoctorUpgrade(result)) await out.log(line);
        return;
      }
      if (opts.onboarding || opts.classroom) {
        // WIN-ONBOARD-DOCTOR-NATIVE-WSL: its own report — the credential/readiness doctor is a different question.
        const onboarding = await (deps.loadOnboarding ?? (() => import('./doctor-onboarding.js')))();
        const baseProbe = deps.onboardingDeps ?? onboarding.liveOnboardingDeps();
        const probe = switches.wsl ? { ...baseProbe, wsl: true } : baseProbe;
        let report = onboarding.buildOnboardingReport(probe);
        let ran: import('./doctor-onboarding.js').OnboardingFixRan[] | undefined;
        let approval: string | undefined;
        if (opts.fix && opts.yes) {
          // ONBOARD-ELEVATE-ONCE: user-level lines first, then every administrator line in ONE elevated run (one approval)
          const live = deps.onboardingAdminRunner !== undefined ? { runner: deps.onboardingAdminRunner ?? undefined, unavailable: 'no administrator runner' }
            : onboarding.liveAdminRunner(probe.env, 'cmd /c elanous doctor --onboarding --fix --yes' + (probe.wsl ? ' --wsl' : ''));
          // MAC-ONBOARD-FIX-CONVERGE: re-check after each pass — a fix that creates a new fix line (Claude Code → ~/.local/bin off PATH) is
          // finished in the same run
          const applied = onboarding.settleOnboardingFixes(probe, deps.onboardingFixRunner ?? onboarding.liveOnboardingFixRunner(probe.platform), {
            ...(live.runner ? { runAdmin: live.runner } : {}), ...(live.unavailable ? { adminUnavailable: live.unavailable } : {}),
            ...(opts.events ? { onEvent: (e: import('./doctor-onboarding.js').OnboardingEvent) => { void out.log(JSON.stringify(e)); } } : {}),
          });
          ran = applied.ran;
          approval = applied.approval;
          report = applied.report;
          // WIN-DOCTOR-FIX-ROW-ISOLATION 후속: a failed line (threw or exited non-zero) → rc 1 — every other line still ran
          if (applied.exitCode) setExitCode(applied.exitCode);
        }
        debug.log('doctor.onboarding', 'report', { side: report.side, platform: report.platform, todo: report.todo, ran: ran?.length ?? 0,
          tools: report.tools.map((t) => `${t.tool}:${t.status}`) });
        if (opts.events) { await out.log(JSON.stringify({ t: 'report', todo: report.todo, ...(approval ? { approval } : {}), report })); return; }
        if (opts.json) await out.log(JSON.stringify({ ...report, ...(ran ? { ran } : {}), ...(approval ? { approval } : {}) }, null, 2));
        else {
          for (const r of ran ?? []) {
            await out.log(`fix ${r.id}${r.admin ? ' (approved once)' : ''}: ${r.code === 0 ? 'ok' : `exit ${r.code}`} — ${r.line}`);
            // the same cause / leftover `--events` and `--json` carry (12-18 x64: text mode showed neither)
            if (r.error) await out.log(`  reason: ${r.error}`);
            if (r.warning) await out.log(`  warning: ${r.warning}`);
          }
          if (approval === 'declined') await out.log('The Windows approval was declined — nothing changed. Run the same command again when ready.');
          if (approval === 'unavailable') await out.log('Steps that need one Windows approval were not run here (run this on the PC itself, not over a remote session).');
          for (const line of onboarding.formatOnboardingReport(report)) await out.log(line);
          if (opts.fix && !opts.yes) await out.log('Add --yes to run the fix lines above.');
        }
        return;
      }
      if (opts.upload && !opts.bundle) {
        err.error('--upload requires --bundle');
        setExitCode(1);
        return;
      }
      if (opts.bundle) {
        if (opts.fix || opts.advise || opts.sudo || opts.restart || (opts.yes && !opts.upload)) {
          err.error('--bundle cannot be combined with repair or advice options');
          setExitCode(1);
          return;
        }
        try {
          // Same report as `doctor --json`, local LLM section included, so support sees what the user saw.
          const doctorReport = runDoctor(deps);
          if (doctorReport.ok) doctorReport.localLlm = await probeDoctorLocalLlm(deps.localLlmInventory);
          if (doctorReport.ok) doctorReport.subscriptionBrains = await doctorSubscriptionBrains(deps);
          if (doctorReport.ok) doctorReport.nodeLts = await doctorNodeLts(deps);
          const { buildDoctorBundle } = await (deps.loadDoctorBundle ?? (() => import('./doctor-bundle.js')))();
          const result = buildDoctorBundle({ outDir: opts.out ?? process.cwd(), doctorOptions: deps, doctorReport });
          if (opts.upload) {
            let uploadUrl: string | undefined;
            try { uploadUrl = (deps.userConfig ?? (deps.getUserConfig ?? getUserConfig)()).diagnostics?.uploadUrl; }
            catch {
              const reason = '설정을 읽을 수 없습니다';
              debug.log('doctor.bundle', 'upload-failed', { bytes: result.bytes, reason: 'config-read-failed' });
              if (opts.json) await out.log(JSON.stringify({ path: result.path, uploaded: false, reason }));
              else err.error(`업로드 실패 (${reason}) — 파일: ${result.path} — 다시 시도해 주세요.`);
              setExitCode(1);
              return;
            }
            const uploaded = await uploadDoctorBundle({
              ...result,
              uploadUrl,
              yes: opts.yes,
              announce: (contents) => { if (opts.json) err.error(contents); else out.log(contents); },
              confirm: deps.confirmBundleUpload ?? ((message) => confirmDoctorAdvice(message, opts.json === true)),
              fetch: deps.uploadFetch ?? globalThis.fetch,
            });
            if (opts.json) await out.log(JSON.stringify({ path: uploaded.path, uploaded: uploaded.uploaded, ...(uploaded.code ? { code: uploaded.code } : {}), ...(uploaded.reason ? { reason: uploaded.reason } : {}) }));
            else await out.log(uploaded.message);
            if (uploaded.exitCode) setExitCode(uploaded.exitCode);
          } else {
            await out.log(opts.json ? JSON.stringify(result) : [`Diagnostics: ${result.path} (${result.bytes} bytes)`, 'Contents:', ...result.files.map((file) => `  ${file}`)].join('\n'));
          }
        } catch {
          err.error('Could not create diagnostics archive.');
          setExitCode(1);
        }
        return;
      }
      if (opts.out !== undefined) {
        err.error('--out requires --bundle');
        setExitCode(1);
        return;
      }
      if (opts.yes && !opts.fix) {
        err.error('--yes requires --fix');
        setExitCode(1);
        return;
      }
      if (opts.advise && (opts.sudo || opts.restart)) {
        err.error('--advise does not run --sudo or --restart; use the deterministic --fix path for those actions');
        setExitCode(1);
        return;
      }
      if (opts.setupTools && !(opts.fix && opts.yes) || opts.setupTools && opts.advise) {
        err.error('--setup-tools requires --fix --yes and cannot be combined with --advise');
        setExitCode(1);
        return;
      }
      if (opts.sudo && !(opts.fix && opts.yes)) {
        err.error('--sudo requires --fix --yes');
        setExitCode(1);
        return;
      }
      if (opts.restart && !(opts.fix && opts.yes)) {
        err.error('--restart requires --fix --yes');
        setExitCode(1);
        return;
      }
      const report = runDoctor(deps);
      if (!report.ok) {
        err.error(report.reason ?? 'Could not build credential report.');
        setExitCode(1);
        return;
      }
      report.localLlm = await probeDoctorLocalLlm(deps.localLlmInventory);
      report.subscriptionBrains = await doctorSubscriptionBrains(deps);
      report.nodeLts = await doctorNodeLts(deps);
      if (!opts.fix && !opts.advise) {
        const nativeCaps = doctorWinNativeCaps(deps);
        const output = nativeCaps?.error !== undefined
          ? { ...report, ok: false, winNativeCapsError: nativeCaps.error }
          : nativeCaps ? { ...report, winNativeCaps: nativeCaps.rows } : report;
        const human = () => [formatDoctorReport(report, { credentials: opts.credentials }), nativeCaps?.line].filter(Boolean).join('\n');
        await out.log(opts.json ? JSON.stringify(output, null, 2) : human());
        if (nativeCaps?.error !== undefined || report.requiredMissing?.length) setExitCode(1);
        return;
      }
      const makeFixes = (source: DoctorReport): DoctorFixDeps => ({
        setupTools: opts.setupTools,
        env: deps.env,
        home: deps.home,
        cacheDir: deps.cacheDir,
        readdir: deps.readdir,
        readiness: deps.readiness ? windowsReadiness(deps.readiness, source.externalCommands) : { ...resolveReadinessDeps({
          env: deps.env ?? process.env,
          pathDelimiter: deps.pathDelimiter ?? delimiter,
          platform: deps.platform ?? process.platform,
          commandExists: deps.commandExists ?? ((name) => (deps.env ?? process.env).PATH?.split(deps.pathDelimiter ?? delimiter).some((dir) => existsSync(join(dir, name))) ?? false),
          getConfig: () => deps.userConfig ?? (deps.getUserConfig ?? getUserConfig)(),
          codeRevision: deps.codeRevision ?? defaultCodeRevision,
          fetchHealth: deps.fetchHealth ?? (() => defaultFetchHealth(deps.resolveDaemonEndpoint ?? resolveDaemonEndpoint)),
          readInstallPrefix: deps.readInstallPrefix ?? (() => defaultReadInstallPrefix(deps.repositoryRoot ?? repositoryRoot, deps.exists ?? existsSync)),
          ghAuthStatus: deps.ghAuthStatus ?? (() => null),
          // gh 판은 수리 계획에 쓰인다(낡은 gh → 정적 gh) — 🩸 09-25: 여기서 안 재서 계획은 보고서에만 뜨고 적용이 안 됐다.
          ghVersion: deps.ghVersion ?? (() => defaultGhVersion((name) => (deps.env ?? process.env).PATH?.split(deps.pathDelimiter ?? delimiter).some((dir) => existsSync(join(dir, name))) ?? false)),
          tmpdirSameFsAsBunCache: deps.tmpdirSameFsAsBunCache ?? (() => defaultTmpdirSameFsAsBunCache(deps.env ?? process.env)),
          ...(source.ok ? { nodePty: nodePtyStatus(source.externalCommands) } : {}),
          // L0 칸(substrate·docker·kubernetes·memory)은 «정보성·선택 기능»이라 수리 계획에 싣지 않는다 —
          // `--sudo` 가 `sudo systemctl start docker` 를 «설치 줄»로 치지 않게 하고, docker·kubectl 탐침(최대 수 초)을 두 번 돌리지 않는다.
          // 보고서(`runDoctor`)에는 그대로 나온다.
          probeHostEnvironment: () => null,
          ...(deps.claudeDesktop !== undefined ? { claudeDesktop: deps.claudeDesktop } : {}),
        }), usableLlm: (() => {
          try { return deps.resolveLlm ? deps.resolveLlm() : resolveUsableLlm({ config: deps.userConfig ?? (deps.getUserConfig ?? getUserConfig)() }); }
          catch { return null; }
        })() },
        exists: deps.exists,
        readFile: deps.readFile,
        writeFile: deps.writeFile,
        appendFile: deps.appendFile,
        mkdir: deps.mkdir,
        lstat: deps.lstat,
        chmod: deps.chmod,
        rename: deps.rename,
        remove: deps.remove,
        temporaryPath: deps.temporaryPath,
        runCommand: deps.runCommand,
        verifyNodePty: deps.verifyNodePty,
        runWindowsPython: deps.runWindowsPython,
        installStaticTool: deps.installStaticTool,
        smokeCheck: deps.smokeCheck,
        pythonSetup: deps.pythonSetup,
        recheckPythonEnv: deps.recheckPythonEnv,
        // 키 캐시에서 다룰 이름 = doctor 가 보고하는 자격 이름(같은 `.env.example` · 소문자) — 다른 프로그램 캐시는 안 건드린다.
        keyNames: fixKeyNames(deps),
      });
      const fixes = makeFixes(report);
      // Planning never writes; existing repairs require --yes, while git alone can use affirmative TTY consent.
      const plan = planDoctorFixes(fixes);
      const advice = opts.advise ? await requestDoctorAdvice(report, plan, deps) : undefined;
      const proposal = advice && !opts.fix ? await presentDoctorAdviceProposal(advice, report, deps, opts.json === true, async (text) => {
        if (opts.json) err.error(text);
        else await out.log(text);
      }) : null;
      if (!opts.fix) {
        await out.log(opts.json
          ? JSON.stringify({ ...report, advise: advice, ...(proposal ? { adviceProposal: { itemId: proposal.proposal.itemId, observedValue: proposal.proposal.observedValue, response: proposal.response } } : {}) }, null, 2)
          : [
            formatDoctorReport(report, { credentials: opts.credentials }),
            proposal?.response === null ? proposal.text : proposal ? `응답: ${proposal.response ? '수락' : '거절'}` : formatDoctorAdvice(advice!),
          ].join('\n'));
        if (report.requiredMissing?.length) setExitCode(1);
        return;
      }
      const selected = advice?.ok
        ? new Set<DoctorFixItem['id']>(advice.order.flatMap((entry): DoctorFixItem['id'][] => entry.fixId && entry.fixId !== 'git-install' && ADVISABLE_DOCTOR_FIX_IDS.has(entry.fixId) ? [entry.fixId] : []))
        : undefined;
      const selectedGit = advice?.ok ? advice.order.some((entry) => entry.fixId === 'git-install') : true;
      const selectedCount = plan.items.filter((item) => item.status === 'fixable' && selected?.has(item.id)).length
        + (selectedGit && advice?.ok && report.externalCommands.some((command) => command.name === 'git' && command.status === 'missing') ? 1 : 0);
      const interactive = deps.adviceInteractive ?? (process.stdin.isTTY === true && (opts.json ? process.stderr.isTTY === true : process.stdout.isTTY === true));
      if (advice?.ok && !opts.yes && interactive && selectedCount > 0) {
        const preview = formatDoctorAdvice(advice);
        if (opts.json) err.error(preview);
        else await out.log(preview);
      }
      const agreed = advice?.ok && !opts.yes && interactive && selectedCount > 0
        ? await (deps.confirmAdvice ?? ((message) => confirmDoctorAdvice(message, opts.json === true)))(`위 ${selectedCount}개를 실행할까요? [y/N] `)
        : false;
      const applySelected = opts.yes || agreed;
      const gitPlan = report.externalCommands.some((command) => command.name === 'git' && command.status === 'missing') ? gitPlanFor(deps) : undefined;
      const installGit = () => applyGitInstall(gitPlan!, {
        yes: advice?.ok ? applySelected : opts.yes,
        interactive: advice?.ok ? false : deps.gitInteractive ?? (process.stdin.isTTY === true && (opts.json ? process.stderr.isTTY === true : process.stdout.isTTY === true)),
        confirm: deps.confirmGitInstall,
        run: deps.runGitInstallCommand,
        ...(gitPlan?.minGit ? { env: deps.env } : {}),
        platform: deps.platform ?? process.platform,
        json: opts.json,
      });
      // P5: sudo 설치 줄을 «먼저» 친다 — 빌드 도구가 서야 뒤의 node-pty 재빌드가 된다.
      const sudoInteractive = process.stdin.isTTY === true && process.stderr.isTTY === true;
      const sudoResult = opts.sudo
        ? (deps.applySudoFixes ? deps.applySudoFixes(plan.manual) : applySudoFixes(plan.manual, { interactive: sudoInteractive }))
        : undefined;
      // sudo 로 뭔가 깔았으면 보고서·준비 상태를 «다시 잰다» — 빌드 도구가 선 뒤에야 node-pty 재빌드가 계획에 오른다.
      const afterSudo = sudoResult?.runs.some((entry) => entry.result === 'ran') ? makeFixes(runDoctor(deps)) : fixes;
      let gitInstall: Awaited<ReturnType<typeof applyGitInstall>> | undefined;
      let results: ReturnType<typeof applyDoctorFixes> | undefined;
      if (advice?.ok && applySelected) {
        // Invoke only known catalog operations, in the vetted order (including git).
        const appliedItems: NonNullable<typeof results>['items'] = [];
        for (const entry of advice.order) {
          if (entry.fixId === 'git-install') {
            if (gitPlan) gitInstall = await installGit();
          } else if (entry.fixId && selected?.has(entry.fixId)) {
            const single = applyDoctorFixes(afterSudo, true, new Set([entry.fixId]));
            appliedItems.push(...single.items.filter((item) => item.id === entry.fixId));
          }
        }
        const remaining = applyDoctorFixes(afterSudo, false, new Set<DoctorFixItem['id']>());
        results = { items: [...appliedItems, ...remaining.items.filter((item) => !selected?.has(item.id))], exitCode: appliedItems.some((item) => item.result === 'failed') ? 1 : 0 };
      } else {
        gitInstall = gitPlan && selectedGit ? await installGit() : undefined;
        results = applySelected ? applyDoctorFixes(afterSudo, true, selected) : undefined;
      }
      if (advice?.ok && (results || gitInstall?.ran)) debug.log('doctor.advise', 'applied', {
        provider: advice.provider, model: advice.model, locale: detectLocale(process.env), ms: advice.ms, orderCount: advice.order.length,
        dropped: advice.dropped, applied: (results?.items.filter((item) => item.result === 'fixed').length ?? 0) + (gitInstall?.ran && gitInstall.ok ? 1 : 0),
      });
      // D5: 다른 수리가 다 끝난 «뒤» 재시작 — 서비스 파일을 고쳤으면 그 판으로 뜬다.
      const restartResult = opts.restart && afterSudo.readiness
        ? await (deps.applyServiceRestart ?? applyServiceRestart)({ readiness: afterSudo.readiness })
        : undefined;
      const setupBrew = opts.setupTools && afterSudo.readiness?.platform === 'darwin'
        ? applySetupBrewTools(afterSudo.readiness) : undefined;
      // PATH cannot change in this process; re-probe readiness rather than treating a saved block as PATH=ok.
      const currentReport = results || gitInstall?.ran || setupBrew ? runDoctor(deps) : report;
      if (currentReport.ok) currentReport.localLlm = report.localLlm;
      if (currentReport.ok && report.subscriptionBrains) currentReport.subscriptionBrains = report.subscriptionBrains;
      // Node.js older than the newest LTS: show the official command, ask once, run it (it asks for the admin password itself).
      if (opts.fix && !plan.items.some((item) => item.id === 'win-node' && item.status === 'fixable') && report.nodeLts?.outdated && report.nodeLts.install) {
        const nodeInteractive = process.stdin.isTTY === true && process.stdout.isTTY === true;
        const ask = deps.confirmNodeInstall ?? (nodeInteractive ? ((q: string) => confirmDoctorAdvice(q, opts.json === true)) : undefined);
        if (ask && await ask(`Node.js ${report.nodeLts.latestLts?.version ?? 'LTS'} install: ${report.nodeLts.install}\nRun it now? [y/N] `)) {
          const code = await runNodeInstall(report.nodeLts.install);
          debug.log('doctor.node-lts', 'install', { ok: code === 0, code });
          process.stderr.write(`${nodeInstallResultLine(report.nodeLts.install, code)}\n`);
          if (currentReport.ok) currentReport.nodeLts = await doctorNodeLts(deps);
        } else if (currentReport.ok) currentReport.nodeLts = report.nodeLts;
      } else if (currentReport.ok && report.nodeLts) currentReport.nodeLts = report.nodeLts;
      if (gitInstall?.ran && gitInstall.ok && currentReport.requiredMissing?.includes('git')) {
        gitInstall.detail = 'git init 성공 · 현재 doctor PATH 에서 git 을 찾지 못했습니다. 새 셸에서 다시 확인하세요.';
      }
      // Reconcile the fresh probes with the plan. Some probes (e.g. Docker) run only in the report.
      const readiness = currentReport.readiness;
      if (readiness && fixes.readiness?.platform === 'win32') {
        readiness.items = readiness.items.map(row => {
          const guidance = plan.guidance?.find(entry => entry.id === row.id);
          if (row.id === 'rg' && guidance) return guidance;
          if (row.id === 'rg' && results?.items.some(item => item.id === 'rg' && item.recheckInNewShell)) {
            return { ...row, status: 'info', evidence: windowsDoctorText().rg_recheck, remedy: undefined };
          }
          if (row.id === 'node-pty' && row.status === 'fixable' && !plan.items.some(item => item.id === 'node-pty-rebuild')) {
            return { ...row, remedy: windowsDoctorText().pty_reinstall };
          }
          if (row.status !== 'manual') return row;
          if (row.id === 'provider-decision' && guidance) return guidance;
          if (row.tier !== 'optional') return row;
          return { ...row, status: 'info' };
        });
      }
      const optional = readiness?.items.filter(row => row.tier === 'optional') ?? [];
      const visibleReport = readiness && optional.length
        ? { ...currentReport, readiness: { items: readiness.items.filter(row => row.tier !== 'optional') } }
        : currentReport;
      if (opts.json) await out.log(JSON.stringify({ report: currentReport, plan, manualCommands: manualCommandFixes(currentReport), ...(gitPlan ? { gitPlan, gitInstall } : {}), ...(sudoResult ? { sudo: sudoResult } : {}), ...(results ? { results } : {}), ...(restartResult ? { restart: restartResult } : {}), ...(advice ? { advise: advice } : {}) }, null, 2));
      else await out.log([
        formatDoctorReport(visibleReport, { credentials: opts.credentials }),
        ...(advice ? [formatDoctorAdvice(advice)] : []),
        'Fix plan:',
        ...plan.items.map((item) => `  ${item.id}: ${item.status} — ${item.path} — ${item.action}${item.reason ? ` — ${item.reason}` : ''}`),
        ...plan.manual.map((item) => `  ${item.id}: manual${item.remedy ? ` — ${item.remedy}` : ''}`),
        ...manualCommandFixes(currentReport).map((line) => `  ${line}`),
        ...(gitInstall ? [`Git installation: ${gitInstall.detail}${gitPlan?.note ? ` — ${gitPlan.note}` : ''}`] : []),
        ...(sudoResult ? [sudoResult.sudoAvailable
          ? `Sudo installation: ${sudoResult.runs.length ? sudoResult.runs.map((entry) => `${entry.result} — ${entry.command}${entry.detail ? ` — ${entry.detail}` : ''}`).join(' · ') : '칠 줄 없음'}`
          : 'Sudo installation: 건너뜀 — 이 기계는 sudo 에 암호가 필요하다(sudo -n true 실패). 위 «manual» 줄을 직접 치세요.'] : []),
        ...(results ? ['Applied:', ...results.items.map((item) => `  ${item.id}: ${item.result} — ${item.path}${item.reason ? ` — ${item.reason}` : ''}`)] : ['적용하려면 --fix --yes']),
        ...(restartResult ? [`Service restart: ${restartResult.result} — ${restartResult.reason}`] : []),
        ...(optional.length ? [optionalToolsLine(optional.length, 'elanous doctor --fix --json')] : []),
      ].join('\n'));
      const setupMissing = opts.setupTools ? ['gh', 'rg', 'codex'].filter((name) => currentReport.externalCommands.some((command) => command.name === name && command.status !== 'found')) : [];
      const exitCode = Math.max(setupMissing.length ? 1 : 0, setupBrew?.failed.length ? 1 : 0, results?.exitCode ?? 0, sudoResult?.exitCode ?? 0, restartResult?.result === 'failed' ? 1 : 0, currentReport.requiredMissing?.length ? 1 : 0, gitInstall?.ran && !gitInstall.ok ? 1 : 0);
      if (results || exitCode) setExitCode(exitCode);
    });
}
