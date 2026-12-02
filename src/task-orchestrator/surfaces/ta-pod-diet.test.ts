import { afterEach, describe, expect, test } from 'bun:test';
import { Command } from 'commander';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerPodCommands } from '../../cli/pod-cli.js';
import { POD_BUN_CACHE_HOST_PATH } from './pod-bun-cache.js';
import { podSourceScript } from './pod-source-receive.js';
import { podJobManifest, podSelfImplementSpawn, type Kubectl } from './self-implement-pod.js';
import {
  loadTaPodDietPolicy, measureTaPodStartupBenchmark, parseTaPodJobDietMetrics, resolveTaPodDietPlan,
} from './ta-pod-diet.js';

const tempDirs: string[] = [];
const originalDietEnv = process.env.ELANOUS_TA_POD_DIET;
afterEach(() => {
  if (originalDietEnv === undefined) delete process.env.ELANOUS_TA_POD_DIET;
  else process.env.ELANOUS_TA_POD_DIET = originalDietEnv;
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('TA-POD-MEMORY-DIET', () => {
  test('policy requires ELANOUS_TA_POD_DIET=1 and strictly preserves explicit, measured, PWA, high, and OOM tiers', () => {
    const policy = loadTaPodDietPolicy();
    expect(policy.diet.memoryLimit).toBe('2Gi');
    expect(policy.diet.memoryRequest).toBe('512Mi');
    expect(policy.diet.shallowDepth).toBe(1);

    // Default off when opt-in env is absent.
    expect(resolveTaPodDietPlan({
      env: {}, memoryLimit: '16Gi', memoryRequest: '3Gi', memoryTier: 'standard', memorySource: 'default', policy,
    }).enabled).toBe(false);

    // Enabled cleanly on default standard tier with shared POD_BUN_CACHE_HOST_PATH override.
    const optIn = resolveTaPodDietPlan({
      env: { ELANOUS_TA_POD_DIET: '1', [POD_BUN_CACHE_HOST_PATH]: '/srv/shared/bun-cache' },
      memoryLimit: '16Gi',
      memoryRequest: '3Gi',
      memoryTier: 'standard',
      memorySource: 'default',
      policy,
    });
    expect(optIn).toMatchObject({
      enabled: true,
      memoryLimit: '2Gi',
      memoryRequest: '512Mi',
      shallowDepth: 1,
      bunCacheHostPath: '/srv/shared/bun-cache',
    });

    // Strict preservation of explicit option, goal-line, advise, PWA, high, OOM retry, and lite > 2Gi.
    for (const [source, tier, limit, extraEnv] of [
      ['option', 'standard', '16Gi', {}],
      ['goal-line', 'standard', '16Gi', {}],
      ['parent-goal-line', 'standard', '16Gi', {}],
      ['advise', 'standard', '16Gi', {}],
      ['pwa-auto', 'high', '32Gi', {}],
      ['default', 'lite', '1Gi', {}],
      ['default', 'lite', '4Gi', { ELANOUS_POD_MEMORY_LITE: '4Gi' }],
      ['default', 'standard', '8Gi', { ELANOUS_POD_MEMORY: '8Gi' }],
    ] as const) {
      expect(resolveTaPodDietPlan({
        env: { ELANOUS_TA_POD_DIET: '1', ...extraEnv },
        memoryLimit: limit,
        memoryRequest: '3Gi',
        memoryTier: tier,
        memorySource: source,
        policy,
      }).enabled).toBe(false);
    }

    expect(resolveTaPodDietPlan({
      env: { ELANOUS_TA_POD_DIET: '1' },
      memoryLimit: '16Gi',
      memoryRequest: '6Gi',
      memoryTier: 'standard',
      memorySource: 'default',
      oomRetried: true,
      policy,
    }).enabled).toBe(false);
  });

  test('podSourceScript applies --depth 1 to default clone while preserving PR --depth 50 comparison safety', () => {
    const legacyDefault = podSourceScript({ kind: 'default' }, 'https://example.test/repo.git');
    expect(legacyDefault).toContain('git clone -q --depth 50');

    const dietDefault = podSourceScript({ kind: 'default' }, 'https://example.test/repo.git', undefined, { shallowDepth: 1 });
    expect(dietDefault).toContain('git clone -q --depth 1');
    expect(dietDefault).not.toContain('--depth 50');

    // PR ancestry checks retain depth 50 so merge-base avoids --deepen/--unshallow retries.
    const dietPr = podSourceScript({ kind: 'pr', number: 42 }, 'https://example.test/repo.git', undefined, { shallowDepth: 1 });
    expect(dietPr).toContain('git fetch --depth 50 origin pull/42/head');
    expect(dietPr).toContain('git fetch --depth 50 origin "+refs/heads/$base_branch:$base_ref"');

    const dietJob = podJobManifest({
      name: 'job-diet', namespace: 'elanous', image: 'elanous:local', repoUrl: 'https://example.test/repo.git',
      args: ['--dry-run'], passEnv: [], deadlineSeconds: 600,
      memoryLimit: '2Gi', memoryRequest: '512Mi', shallowDepth: 1, bunCacheHostPath: '/var/lib/elanous/bun-cache',
    }) as any;
    const container = dietJob.spec.template.spec.containers[0];
    expect(container.resources.limits.memory).toBe('2Gi');
    expect(container.resources.requests.memory).toBe('512Mi');
    expect(container.volumeMounts.some((m: any) => m.name === 'bun-cache' && m.mountPath === '/bun-cache')).toBe(true);
    expect(container.args[0]).toContain('BUN_INSTALL_CACHE_DIR=/bun-cache');
    expect(container.args[0]).toContain('git clone -q --depth 1');
  });

  test('podSelfImplementSpawn applies 512Mi/2Gi, --depth 1, and bun-cache on opt-in', async () => {
    const jobs: any[] = [];
    const kubectl: Kubectl = (args, input) => {
      if (args.includes('current-context')) return { status: 0, stdout: 'k3d-elanous\n', stderr: '' };
      if (args.includes('apply') && input) {
        const doc = JSON.parse(input);
        if (doc.kind === 'Job') jobs.push(doc);
        return { status: 0, stdout: 'created\n', stderr: '' };
      }
      if (args.includes('get') && args.includes('job') && args.join(' ').includes('status.conditions[*].type')) {
        return { status: 0, stdout: 'Complete', stderr: '' };
      }
      if (args.includes('logs')) {
        return { status: 0, stdout: '{"stage":"pr-opened","ok":true}\n', stderr: '' };
      }
      return { status: 0, stdout: '', stderr: '' };
    };

    const spawnDiet = podSelfImplementSpawn({
      kubectl,
      env: { ELANOUS_TA_POD_DIET: '1', [POD_BUN_CACHE_HOST_PATH]: '/custom/bun-cache', ELANOUS_TASK_CARD_ID: 'ta-diet-test' },
      memoryAdvice: () => { throw new Error('unavailable'); },
      credentials: () => ({ ghToken: 'gh', elanousAuth: '{}', codexAuth: '{}' }),
      resolveSourceHead: async () => ({ sha: 'a'.repeat(40), originCalls: 0 }),
      now: () => Date.parse('2026-12-02T07:00:00.000Z'),
    });
    expect((await spawnDiet({ spaceId: 'ta-diet-on', feature: 'Small fix', base: 'main' }).done).exitCode).toBe(0);
    const dietContainer = jobs[0].spec.template.spec.containers[0];
    expect(dietContainer.resources.limits.memory).toBe('2Gi');
    expect(dietContainer.resources.requests.memory).toBe('512Mi');
    expect(jobs[0].spec.template.spec.volumes.some((v: any) => v.name === 'bun-cache' && v.hostPath?.path === '/custom/bun-cache')).toBe(true);
    expect(dietContainer.args[0]).toContain('git clone -q --depth 1');
  });

  test('podSelfImplementSpawn never downgrades fresh Jobs to 2Gi on warmReuseConfig alone', async () => {
    const jobs: any[] = [];
    const kubectl: Kubectl = (args, input) => {
      if (args.includes('current-context')) return { status: 0, stdout: 'k3d-elanous\n', stderr: '' };
      if (args.includes('apply') && input) {
        const doc = JSON.parse(input);
        if (doc.kind === 'Job') jobs.push(doc);
        return { status: 0, stdout: 'created\n', stderr: '' };
      }
      if (args.includes('get') && args.includes('job') && args.join(' ').includes('status.conditions[*].type')) {
        return { status: 0, stdout: 'Complete', stderr: '' };
      }
      if (args.includes('logs')) {
        return { status: 0, stdout: '{"stage":"pr-opened","ok":true}\n', stderr: '' };
      }
      return { status: 0, stdout: '', stderr: '' };
    };
    const spawnCold = podSelfImplementSpawn({
      kubectl,
      env: { ELANOUS_TASK_CARD_ID: 'ta-cold-warm-flag' },
      memoryAdvice: () => { throw new Error('unavailable'); },
      warmReuseConfig: () => ({ gateRecheck: true, land: true, ta: true }),
      warmReuseEvidence: () => ({
        gateRecheck: { leaseValid: true, canaryPassed: true, consecutiveMatchSamples: 3, recentMismatchCount: 0 },
        land: { leaseValid: true, canaryPassed: true, consecutiveMatchSamples: 3, recentMismatchCount: 0 },
        ta: { leaseValid: true, canaryPassed: true, consecutiveMatchSamples: 3, recentMismatchCount: 0 },
      }),
      credentials: () => ({ ghToken: 'gh', elanousAuth: '{}', codexAuth: '{}' }),
      resolveSourceHead: async () => ({ sha: 'a'.repeat(40), originCalls: 0 }),
      now: () => Date.parse('2026-12-02T07:00:00.000Z'),
    });
    expect((await spawnCold({ spaceId: 'ta-fresh-keeps-16gi', feature: 'Normal task', base: 'main' }).done).exitCode).toBe(0);
    expect(jobs[0].spec.template.spec.containers[0].resources.limits.memory).toBe('16Gi');
    expect(jobs[0].spec.template.spec.containers[0].resources.requests.memory).toBe('3Gi');
  });

  test('measureTaPodStartupBenchmark executes real podSourceScript runs and parseTaPodJobDietMetrics parses Job logs', async () => {
    const bench = measureTaPodStartupBenchmark();
    expect(bench.before.cloneDepth).toBe(50);
    expect(bench.after.cloneDepth).toBe(1);
    expect(bench.before.metrics.sourceIo?.sourceVia).toBe('github');
    expect(bench.after.metrics.sourceIo?.sourceVia).toBe('github');
    expect(bench.warmAfter.metrics.sourceIo?.sourceVia).toBe('mirror');
    expect(bench.warmAfter.metrics.sourceIo?.originCalls).toBe(0);
    expect(bench.after.repoBytes).toBeLessThan(bench.before.repoBytes);
    expect(bench.before.metrics.cloneStageMs).not.toBeNull();
    expect(bench.after.metrics.cloneStageMs).not.toBeNull();

    const tmp = mkdtempSync(join(tmpdir(), 'pod-diet-log-'));
    tempDirs.push(tmp);
    const logPath = join(tmp, 'child.log');
    writeFileSync(logPath, [
      'ELANOUS_POD_STAGE clone start 1764660000',
      'ELANOUS_POD_SOURCE_IO {"originCalls":1,"checkoutFiles":2400,"sourceVia":"github","sourceSeconds":3,"sourceStatus":"complete","pushCalls":null}',
      'ELANOUS_POD_STAGE clone end 1764660003',
      'ELANOUS_POD_DEPS skipped 1764660003 image-prepared-no-install',
      'ELANOUS_MEM 1764660004 524288000 stage=source 102400:codex:codex 358400:bun:bun%20test',
      'ELANOUS_MEM 1764660019 838860800 stage=test 412000:bun:bun%20test',
    ].join('\n'), 'utf8');

    const parsedMetrics = parseTaPodJobDietMetrics(await Bun.file(logPath).text());
    expect(parsedMetrics).toMatchObject({
      cloneStageMs: 3000,
      memSamplesCount: 2,
      peakCgroupBytes: 838860800,
      peakTopProcessRssKb: 460800,
      depsSkipped: true,
      sourceIo: { originCalls: 1, checkoutFiles: 2400, sourceVia: 'github', sourceSeconds: 3, sourceStatus: 'complete' },
    });

    const out: string[] = [];
    const err: string[] = [];
    let code = 0;
    const program = new Command().exitOverride();
    registerPodCommands(program, {
      io: { log: (l) => out.push(l), error: (l) => err.push(l), exit: (c) => { code = c; } },
    });
    await program.parseAsync(['node', 'elanous', 'pod', 'diet', '--measure', '--job-log', logPath, '--json']);
    expect(code).toBe(0);
    expect(err).toEqual([]);
    const cliPayload = JSON.parse(out[0]!);
    expect(cliPayload.jobMetrics.peakCgroupBytes).toBe(838860800);
    expect(cliPayload.benchmark.warmAfter.metrics.sourceIo.originCalls).toBe(0);
  });
});
