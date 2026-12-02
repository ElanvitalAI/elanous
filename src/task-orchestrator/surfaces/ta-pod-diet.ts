/**
 * TA-POD-MEMORY-DIET (0.4.4 · 내부 문서 `WORKER-UNIFY`):
 * Opt-in diet profile (`ELANOUS_TA_POD_DIET=1`) combining shallow `--depth 1` checkout,
 * host mirror/warm source, and shared `/bun-cache` volume to keep eligible default TA Pods <= 2GiB
 * while preserving all explicit/measured/high/PWA memory tiers.
 *
 * Includes `parseTaPodJobDietMetrics` (reading `ELANOUS_POD_STAGE`, `ELANOUS_POD_SOURCE_IO`, `ELANOUS_MEM`)
 * and `measureTaPodStartupBenchmark` executing actual `podSourceScript` shells in isolated workspaces.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { debug } from '../../debug/log.js';
import { POD_BUN_CACHE_HOST_PATH } from './pod-bun-cache.js';
import { memoryQuantityBytes } from './pod-lease.js';
import { parseSiTaskPodStages, siTaskPodStageShell } from './pod-lifecycle-stages.js';
import { podSourceScript } from './pod-source-receive.js';

export interface TaPodDietPolicy {
  readonly version: number;
  readonly baseline: {
    readonly measuredOn: string;
    readonly codexMb: number;
    readonly elnMb: number;
    readonly coldRequest: string;
    readonly coldLimitDefault: string;
    readonly coldCloneDepth: number;
  };
  readonly diet: {
    readonly memoryRequest: string;
    readonly memoryLimit: string;
    readonly shallowDepth: 1 | 50;
    readonly useSharedBunCache: boolean;
    readonly bunCacheHostPath: string;
  };
}

export interface TaPodDietPlan {
  readonly enabled: boolean;
  readonly reason: string;
  readonly memoryLimit: string;
  readonly memoryRequest: string;
  readonly shallowDepth: 1 | 50;
  readonly bunCacheHostPath?: string;
}

export interface TaPodJobLogMetrics {
  readonly cloneStageMs: number | null;
  readonly sourceIo: {
    readonly originCalls: number | null;
    readonly checkoutFiles: number | null;
    readonly sourceVia: string | null;
    readonly sourceSeconds: number | null;
    readonly sourceStatus: string | null;
  } | null;
  readonly memSamplesCount: number;
  readonly peakCgroupBytes: number | null;
  readonly peakTopProcessRssKb: number | null;
  readonly depsSkipped: boolean;
}

export interface TaPodSourceRunSample {
  readonly mode: 'cold' | 'diet-shallow' | 'diet-warm';
  readonly cloneDepth: number;
  readonly cloneWallMs: number;
  readonly repoBytes: number;
  readonly metrics: TaPodJobLogMetrics;
}

export interface TaPodStartupBenchmark {
  readonly measuredAt: string;
  readonly before: TaPodSourceRunSample;
  readonly after: TaPodSourceRunSample;
  readonly warmAfter: TaPodSourceRunSample;
  readonly repoBytesReductionPct: number;
}

const policyFileUrl = new URL('../../../graphs/policies/ta-pod-diet.yaml', import.meta.url);

export function loadTaPodDietPolicy(policyPath = fileURLToPath(policyFileUrl)): TaPodDietPolicy {
  const raw = parseYaml(readFileSync(policyPath, 'utf8')) as Record<string, any>;
  if (!raw || raw.version !== 1 || !raw.baseline || !raw.diet) {
    throw new Error('invalid ta-pod-diet.yaml policy');
  }
  const shallowDepth = raw.diet.shallow_depth === 1 ? 1 : 50;
  return {
    version: 1,
    baseline: {
      measuredOn: String(raw.baseline.measured_on),
      codexMb: Number(raw.baseline.codex_mb),
      elnMb: Number(raw.baseline.eln_mb),
      coldRequest: String(raw.baseline.cold_request),
      coldLimitDefault: String(raw.baseline.cold_limit_default),
      coldCloneDepth: Number(raw.baseline.cold_clone_depth),
    },
    diet: {
      memoryRequest: String(raw.diet.memory_request),
      memoryLimit: String(raw.diet.memory_limit),
      shallowDepth,
      useSharedBunCache: Boolean(raw.diet.use_shared_bun_cache),
      bunCacheHostPath: String(raw.diet.bun_cache_host_path),
    },
  };
}

/**
 * Decide whether a fresh Pod Job can apply the <=2GiB diet profile.
 * Requires explicit `ELANOUS_TA_POD_DIET=1` opt-in AND strictly preserves any
 * explicit (`option`, `goal-line`, `parent-goal-line`), measured (`advise`),
 * PWA (`pwa-auto`, `parent-pwa-auto`), high-tier, OOM-retry, or >2Gi custom limit.
 */
export function resolveTaPodDietPlan(input: {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly memoryLimit: string;
  readonly memoryRequest: string;
  readonly memoryTier: 'lite' | 'standard' | 'high';
  readonly memorySource: string;
  readonly oomRetried?: boolean;
  readonly policy?: TaPodDietPolicy;
}): TaPodDietPlan {
  const policy = input.policy ?? loadTaPodDietPolicy();
  const coldDepth: 1 | 50 = policy.baseline.coldCloneDepth === 1 ? 1 : 50;
  const disabled: TaPodDietPlan = {
    enabled: false,
    reason: 'diet-not-requested',
    memoryLimit: input.memoryLimit,
    memoryRequest: input.memoryRequest,
    shallowDepth: coldDepth,
  };

  if (input.env.ELANOUS_TA_POD_DIET === '0') return { ...disabled, reason: 'explicitly-disabled' };
  if (input.env.ELANOUS_TA_POD_DIET !== '1') return disabled;
  if (input.oomRetried) return { ...disabled, reason: 'oom-retry-keeps-full-tier' };
  if (input.memoryTier === 'high') return { ...disabled, reason: `high-tier-preserved:${input.memorySource}` };
  if (input.memorySource !== 'default' && input.memorySource !== 'goal-type-auto') {
    return { ...disabled, reason: `explicit-or-measured-tier-preserved:${input.memorySource}` };
  }

  const dietLimitBytes = memoryQuantityBytes(policy.diet.memoryLimit);
  if (dietLimitBytes === null) return { ...disabled, reason: 'invalid-diet-policy-limit' };
  const currentLimitBytes = memoryQuantityBytes(input.memoryLimit);
  if (currentLimitBytes !== null && currentLimitBytes < dietLimitBytes) {
    return { ...disabled, reason: 'existing-limit-below-diet-cap' };
  }
  for (const raw of [input.env.ELANOUS_POD_MEMORY, input.env.ELANOUS_POD_MEMORY_LITE]) {
    if (!raw) continue;
    const bytes = memoryQuantityBytes(raw);
    if (bytes === null || bytes > dietLimitBytes) {
      return { ...disabled, reason: 'explicit-memory-above-diet-cap' };
    }
  }

  const hostCachePath = policy.diet.useSharedBunCache
    ? (input.env[POD_BUN_CACHE_HOST_PATH]?.trim() || policy.diet.bunCacheHostPath)
    : undefined;
  return {
    enabled: true,
    reason: 'ta-pod-diet-opt-in',
    memoryLimit: policy.diet.memoryLimit,
    memoryRequest: policy.diet.memoryRequest,
    shallowDepth: policy.diet.shallowDepth,
    ...(hostCachePath ? { bunCacheHostPath: hostCachePath } : {}),
  };
}

/** Parse real Pod Job log telemetry (`ELANOUS_POD_STAGE`, `ELANOUS_POD_SOURCE_IO`, `ELANOUS_MEM`, `ELANOUS_POD_DEPS`). */
export function parseTaPodJobDietMetrics(jobLog: string): TaPodJobLogMetrics {
  const stages = parseSiTaskPodStages(jobLog);
  const cloneStart = stages['clone-start'];
  const cloneEnd = stages['clone-end'];
  const cloneStageMs = typeof cloneStart === 'number' && typeof cloneEnd === 'number' && cloneEnd >= cloneStart
    ? (cloneEnd - cloneStart) * 1000
    : null;

  const ioRaw = /^ELANOUS_POD_SOURCE_IO (\{[^\r\n]+\})\r?$/m.exec(jobLog)?.[1];
  let sourceIo: TaPodJobLogMetrics['sourceIo'] = null;
  if (ioRaw) {
    try {
      const parsed = JSON.parse(ioRaw) as Record<string, unknown>;
      sourceIo = {
        originCalls: typeof parsed.originCalls === 'number' ? parsed.originCalls : null,
        checkoutFiles: typeof parsed.checkoutFiles === 'number' ? parsed.checkoutFiles : null,
        sourceVia: typeof parsed.sourceVia === 'string' ? parsed.sourceVia : null,
        sourceSeconds: typeof parsed.sourceSeconds === 'number' ? parsed.sourceSeconds : null,
        sourceStatus: typeof parsed.sourceStatus === 'string' ? parsed.sourceStatus : null,
      };
    } catch { sourceIo = null; }
  }

  let memSamplesCount = 0;
  let peakCgroupBytes: number | null = null;
  let peakTopProcessRssKb: number | null = null;
  for (const line of jobLog.split('\n')) {
    if (!line.startsWith('ELANOUS_MEM ')) continue;
    memSamplesCount += 1;
    const parts = line.trim().split(/\s+/u);
    const cgroupRaw = parts[2];
    if (cgroupRaw && /^\d+$/u.test(cgroupRaw)) {
      const val = Number(cgroupRaw);
      peakCgroupBytes = peakCgroupBytes === null ? val : Math.max(peakCgroupBytes, val);
    }
    let rowRssKb = 0;
    let hasTop = false;
    for (const token of parts.slice(3)) {
      if (token.startsWith('stage=') || token.startsWith('rss=')) continue;
      const rssStr = token.split(':', 1)[0];
      if (rssStr && /^\d+$/u.test(rssStr)) {
        rowRssKb += Number(rssStr);
        hasTop = true;
      }
    }
    if (hasTop) {
      peakTopProcessRssKb = peakTopProcessRssKb === null ? rowRssKb : Math.max(peakTopProcessRssKb, rowRssKb);
    }
  }

  return {
    cloneStageMs,
    sourceIo,
    memSamplesCount,
    peakCgroupBytes,
    peakTopProcessRssKb,
    depsSkipped: /^ELANOUS_POD_DEPS skipped /m.test(jobLog),
  };
}

function dirSizeBytes(root: string): number {
  let total = 0;
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const p = join(root, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) total += dirSizeBytes(p);
    else total += statSync(p).size;
  }
  return total;
}

function createSyntheticMultiCommitRepo(parentDir: string): { bareDir: string; headSha: string } {
  const bareDir = join(parentDir, 'origin.git');
  execFileSync('git', ['init', '-q', '--bare', bareDir]);
  const lines: string[] = [];
  const payload = 'x'.repeat(16 * 1024);
  for (let i = 0; i < 65; i++) {
    const fileData = `${i}:${payload}\n`;
    const msg = `commit ${i}\n`;
    lines.push(
      'commit refs/heads/main',
      `mark :${i + 1}`,
      `committer bench <bench@example.test> ${1764660000 + i} +0000`,
      `data ${Buffer.byteLength(msg)}`,
      msg,
      ...(i > 0 ? [`from :${i}`] : []),
      'M 100644 inline package.json',
      'data 36',
      '{"name":"ta-bench","private":true}\n',
      `M 100644 inline history-${i}.txt`,
      `data ${Buffer.byteLength(fileData)}`,
      fileData,
    );
  }
  execFileSync('git', ['-C', bareDir, 'fast-import', '--quiet'], { input: lines.join('\n') });
  execFileSync('git', ['-C', bareDir, 'symbolic-ref', 'HEAD', 'refs/heads/main']);
  const headSha = execFileSync('git', ['-C', bareDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  return { bareDir, headSha };
}

function runMeasuredPodSource(
  runDir: string,
  script: string,
): { wallMs: number; repoBytes: number; metrics: TaPodJobLogMetrics } {
  mkdirSync(runDir, { recursive: true });
  const wrapped = [
    'set -u',
    siTaskPodStageShell('clone', 'start'),
    script,
    siTaskPodStageShell('clone', 'end'),
  ].join('\n');
  const startMs = performance.now();
  const stdout = execFileSync('bash', ['-c', wrapped], { cwd: runDir, encoding: 'utf8' });
  const wallMs = Number(Math.max(0.1, performance.now() - startMs).toFixed(2));
  const repoBytes = dirSizeBytes(join(runDir, 'repo', '.git'));
  return { wallMs, repoBytes, metrics: parseTaPodJobDietMetrics(stdout) };
}

/**
 * Execute the real `podSourceScript` checkout flows (cold --depth 50 vs diet --depth 1 vs warm --shared mirror)
 * against a multi-commit repository and parse real `ELANOUS_POD_STAGE` + `ELANOUS_POD_SOURCE_IO` log output.
 */
export function measureTaPodStartupBenchmark(opts: { readonly sourceRepoDir?: string; readonly policy?: TaPodDietPolicy } = {}): TaPodStartupBenchmark {
  const policy = opts.policy ?? loadTaPodDietPolicy();
  const scratch = mkdtempSync(join(tmpdir(), 'ta-pod-diet-bench-'));
  try {
    let bareDir: string;
    let headSha: string;
    if (opts.sourceRepoDir && existsSync(opts.sourceRepoDir)) {
      bareDir = opts.sourceRepoDir;
      headSha = execFileSync('git', ['-C', bareDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    } else {
      ({ bareDir, headSha } = createSyntheticMultiCommitRepo(scratch));
    }
    const absentMirror = join(scratch, 'absent-mirror');
    const absentImgCommit = join(scratch, 'absent-image-commit');
    const absentImgGit = join(scratch, 'absent-image.git');
    // Force `git clone --depth <N>` network-style object packing locally via file:// origin vs warm mirror.
    const originUrl = `file://${bareDir}`;
    const commonOpts = { stageMarkers: true, imageCommitFile: absentImgCommit, imageGitDir: absentImgGit };

    const coldRes = runMeasuredPodSource(
      join(scratch, 'run-cold'),
      podSourceScript({ kind: 'default' }, originUrl, absentMirror, commonOpts),
    );
    const shallowRes = runMeasuredPodSource(
      join(scratch, 'run-shallow'),
      podSourceScript({ kind: 'default' }, originUrl, absentMirror, { ...commonOpts, shallowDepth: policy.diet.shallowDepth }),
    );

    const mirrorDir = join(scratch, 'host-mirror');
    execFileSync('git', ['clone', '-q', '--bare', originUrl, mirrorDir]);
    const warmRes = runMeasuredPodSource(
      join(scratch, 'run-warm'),
      podSourceScript({ kind: 'default', baseSha: headSha }, originUrl, mirrorDir, { ...commonOpts, shallowDepth: policy.diet.shallowDepth }),
    );

    const before: TaPodSourceRunSample = {
      mode: 'cold',
      cloneDepth: policy.baseline.coldCloneDepth,
      cloneWallMs: coldRes.wallMs,
      repoBytes: coldRes.repoBytes,
      metrics: coldRes.metrics,
    };
    const after: TaPodSourceRunSample = {
      mode: 'diet-shallow',
      cloneDepth: policy.diet.shallowDepth,
      cloneWallMs: shallowRes.wallMs,
      repoBytes: shallowRes.repoBytes,
      metrics: shallowRes.metrics,
    };
    const warmAfter: TaPodSourceRunSample = {
      mode: 'diet-warm',
      cloneDepth: policy.diet.shallowDepth,
      cloneWallMs: warmRes.wallMs,
      repoBytes: warmRes.repoBytes,
      metrics: warmRes.metrics,
    };
    const reductionPct = before.repoBytes > 0
      ? Number((((before.repoBytes - after.repoBytes) / before.repoBytes) * 100).toFixed(1))
      : 0;

    debug.log('pod.diet', 'startup-measured', {
      beforeMs: before.cloneWallMs,
      afterMs: after.cloneWallMs,
      warmMs: warmAfter.cloneWallMs,
      beforeBytes: before.repoBytes,
      afterBytes: after.repoBytes,
      warmOriginCalls: warmAfter.metrics.sourceIo?.originCalls ?? null,
    });
    return {
      measuredAt: new Date().toISOString(),
      before,
      after,
      warmAfter,
      repoBytesReductionPct: reductionPct,
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
