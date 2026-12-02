// `elanous pod run [--pool <스펙>] [--skill <이름,…>] [--llm grok] [--deadline <초>] -- <명령…>`
// 산출 경로를 한 줄로 알리고 명령의 종료 코드로 끝난다. `--deadline` 생략 시 기존 Pod Job 상한.

import type { Command } from 'commander';
import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { basename, join } from 'node:path';
import { readFileSync } from 'node:fs';
import { putPodShelfImage, listPodShelfImages, type PodShelfImage } from '../task-orchestrator/surfaces/pod-image-source.js';
import { defaultRemoteRun } from '../task-orchestrator/surfaces/pod-pool.js';
import { debug } from '../debug/log.js';
import { readPodMemoryAdvice } from './pod-memory-advice.js';
import { getUserConfig } from '../user-config/reader.js';
import { listCodexAccountsInStore } from '../oauth/codex-account-store.js';
import { parsePodPool, resolvePodPoolSpec, podPoolHostLease, type PoolKubectl } from '../task-orchestrator/surfaces/pod-pool.js';
import { leaseKubectl, measurePoolLease, probePoolDns, probePoolGitHub, recommendConcurrency, type PoolLeaseMeasure, type PoolDnsProbe, type ExternalGitHubProbe } from '../task-orchestrator/surfaces/pod-lease.js';
import { POD_COMMAND_DEADLINE_SECONDS, parseCpuRightsizeRequest, runPodCommand, type PodCommandResult, type PodCpuRightsizeRequest, type RunPodCommandOptions } from '../task-orchestrator/surfaces/pod-command-job.js';
import { hostLeaseCounts, leaseHasPendingPod } from '../pod-lease/host-lease.js';

export interface PodCliIo {
  log: (line: string) => void;
  error: (line: string) => void;
  exit: (code: number) => void;
}

export interface PodCliDeps {
  io?: PodCliIo;
  run?: (options: RunPodCommandOptions) => Promise<PodCommandResult>;
  kubectl?: PoolKubectl;
  dns?: (context: string, kubectl: PoolKubectl) => PoolDnsProbe;
  externalGitHub?: (context: string, kubectl: PoolKubectl) => ExternalGitHubProbe;
  accounts?: () => number;
  perAccount?: () => number;
  poolSpec?: (explicit?: string) => string | null;
  harnessPool?: () => string | undefined;
  memoryAdvice?: (logsDb?: string) => ReturnType<typeof readPodMemoryAdvice>;
  shelfConfig?: () => { harness?: { imageCommit?: unknown } };
  shelfPut?: (ref: string, pool: string) => Promise<PodShelfImage>;
  shelfList?: (pool: string) => Promise<string[]> | string[];
  shelfTail?: (artifactsDir: string) => string;
}

const HELP = `elanous pod run [--pool <스펙>] [--skill <이름,…>] [--llm grok] [--clone] [--deadline <초>] -- <명령…>
  하니스 없이 명령 하나를 Pod 에서 돌리고 산출 경로를 한 줄로 알린다.
  --deadline 생략 시 ${POD_COMMAND_DEADLINE_SECONDS}초(기존 Pod Job 수명 상한).`;

/** clone 트리는 `bun install` 없이 뜨므로 `bun test`·`bun run` 은 «Cannot find package» 로 실패한다
 *  (실측 2026-10-10 21:47 msb1 · `pod run --clone -- bun test src/steward/launch.test.ts` → 1 fail ·
 *  설치만 붙여 다시 치니 58초 Completed). Pod 문제로 오인하기 쉬워 «발사 전»에 한 줄로 알린다 — 발사는 막지 않는다. */
export const POD_CLONE_WITHOUT_INSTALL_WARNING =
  '⚠ --clone 트리에는 node_modules 가 없다 — 시험이면 sh -c "bun install --frozen-lockfile && <명령>" 꼴로 감싸라';

/** `--clone` ⊕ 명령 첫 낱말이 `bun` ⊕ 둘째가 `test`·`run` ⊕ 명령 어디에도 `install` 낱말(토큰)이 없으면 경고 대상이다. */
export function podCloneWithoutInstallWarning(
  commandArgs: readonly string[],
  clone: boolean | undefined,
): string | null {
  if (!clone) return null;
  const [argv0, argv1] = commandArgs;
  if (argv0 !== 'bun') return null;
  if (argv1 !== 'test' && argv1 !== 'run') return null;
  // Exact argv token only: `installation.test.ts` or a single `install helper` argument is not an install
  // (a shell string like `sh -c "bun install && …"` never reaches here — its argv0 is `sh`).
  if (commandArgs.includes('install')) return null;
  return POD_CLONE_WITHOUT_INSTALL_WARNING;
}

export function registerPodCommands(program: Command, deps: PodCliDeps = {}): void {
  const io = deps.io ?? {
    log: (line: string) => console.log(line),
    error: (line: string) => console.error(line),
    exit: (code: number) => process.exit(code),
  };
  const run = deps.run ?? ((options: RunPodCommandOptions) => runPodCommand(options));
  const pod = program.command('pod').description('Pod 명령 Job — 하니스 없이 명령 하나를 돌리고 산출을 돌려받는다');
  const shelf = pod.command('shelf').description('임의 PR·SHA·가지의 격리 하니스 이미지와 명령 Job');
  const shelfPool = (explicit?: string) => {
    const config = (deps.shelfConfig ?? getUserConfig)();
    const spec = explicit || process.env.ELANOUS_POD_POOL || ('podPool' in (config.harness ?? {}) ? (config.harness as { podPool?: string }).podPool : undefined) || (config as { pod?: { pool?: string } }).pod?.pool;
    if (!spec) throw new Error('pod shelf: remote pool is not configured');
    return spec;
  };
  shelf.command('put <ref>').description('ref head 이미지를 빌드하거나 레지스트리 태그 재사용')
    .option('--pool <spec>', '단일 원격 레지스트리 풀 멤버')
    .action(async (ref: string, opts: { pool?: string }) => {
      try {
        const image = await (deps.shelfPut ?? putPodShelfImage)(ref, shelfPool(opts.pool));
        io.log(`${image.image} (${image.action})`); io.exit(0);
      } catch (err) { io.error(err instanceof Error ? err.message : String(err)); io.exit(1); }
    });
  shelf.command('ls').description('레지스트리의 커밋 이미지 태그 목록')
    .option('--pool <spec>', '단일 원격 레지스트리 풀 멤버')
    .action(async (opts: { pool?: string }) => {
      try {
        const images = await (deps.shelfList ?? ((pool) => listPodShelfImages(pool, defaultRemoteRun)))(shelfPool(opts.pool));
        for (const image of images) io.log(image);
        io.exit(0);
      } catch (err) { io.error(err instanceof Error ? err.message : String(err)); io.exit(1); }
    });
  shelf.command('run <ref>').description('ref 이미지로 명령 Job 실행 · rc 와 출력 꼬리 반환')
    .option('--pool <spec>', '단일 원격 레지스트리 풀 멤버')
    .allowUnknownOption(true).allowExcessArguments(true)
    .action(async (ref: string, opts: { pool?: string }) => {
      const argv = process.argv.slice(2);
      const sep = argv.indexOf('--');
      const args = sep < 0 ? [] : argv.slice(sep + 1);
      if (!args.length) { io.error('pod shelf run: `--` 뒤에 명령이 없다'); io.exit(2); return; }
      try {
        const pool = shelfPool(opts.pool);
        const image = await (deps.shelfPut ?? putPodShelfImage)(ref, pool);
        const seat = process.env.ELANOUS_SEAT?.trim();
        const actor = seat || process.env.USER?.trim() || process.env.LOGNAME?.trim();
        if (!actor) throw new Error('pod provenance actor missing: ELANOUS_SEAT or USER/LOGNAME required');
        const runId = randomUUID();
        const result = await run({ pool, image: image.image, shelfImage: image.image, imageCommit: image.commit,
          clone: true, source: { kind: 'commit', sha: image.commit }, command: args, runId, returnLogs: true,
          provenance: { actorKind: seat ? 'seat' : 'human', actor, character: 'command-runner', launchHost: hostname(),
            entrance: 'pod-shelf-run', kind: 'command', run: runId, phase: 'exec', requestedAt: new Date().toISOString(), reason: 'unknown', argv: basename(args[0]!) },
        });
        io.error(`[pod shelf] image ${result.image ?? image.image} · rc ${result.exitCode} · job ${result.job}`);
        io.log(result.artifactsDir);
        const tail = (deps.shelfTail ?? ((dir) => readFileSync(join(dir, 'child.log'), 'utf8')))(result.artifactsDir);
        io.log(tail.slice(-4096));
        io.exit(result.exitCode);
      } catch (err) { io.error(err instanceof Error ? err.message : String(err)); io.exit(1); }
    });
  pod.command('memory').description('실측 기반 Pod 메모리 권고 (읽기 전용)')
    .command('advise').description('골 종류별 standard 16Gi / high 32Gi 권고와 근거')
    .option('--json', '권고와 측정 근거를 JSON 으로')
    .option('--logs-db <path>', '기존 logs.db 경로')
    .action((opts: { json?: boolean; logsDb?: string }) => {
      try {
        const advice = (deps.memoryAdvice ?? readPodMemoryAdvice)(opts.logsDb);
        if (opts.json) io.log(JSON.stringify(advice));
        else for (const row of advice.byGoalType) io.log(`${row.goalType}: ${row.recommended} ${row.limit} · ${row.reason}`);
        io.exit(0);
      } catch (err) {
        io.error(err instanceof Error ? err.message : String(err));
        io.exit(1);
      }
    });
  pod.command('lease').description('Pod 풀 동시 실행 권장 (DNS 점검용 Pod 를 잠깐 만들었다 지움)')
    .command('status').description('지금 추가로 쏠 수 있는 Pod 골과 제한 근거')
    .option('--pool <spec>', '풀 스펙 — 컨텍스트[@ssh호스트][:상한][#레지스트리:포트] 쉼표')
    .option('--json', '표 대신 동일 측정값을 JSON 으로')
    .option('--github-egress', '같은 namespace 임시 Pod에서 GitHub DNS/HTTPS를 별도 관측 (admission 불변)')
    .action((opts: { pool?: string; json?: boolean; githubEgress?: boolean }) => {
      try {
        const kubectl = deps.kubectl ?? leaseKubectl;
        const spec = (deps.poolSpec ?? ((explicit?: string) => resolvePodPoolSpec(explicit, process.env, () => {
          const config = deps.harnessPool ? null : getUserConfig();
          return (deps.harnessPool?.() ?? config?.harness?.podPool) || config?.pod?.pool;
        })))(opts.pool);
        // No pool configured: mirror the Pod launch fallback to kubectl's current context.
        const current = spec ? null : kubectl(['config', 'current-context']);
        const context = spec ?? (current?.status === 0 ? current.stdout.trim() : '');
        const members = context ? parsePodPool(context) : [];
        const measure: PoolLeaseMeasure = members.length ? measurePoolLease(members, { kubectl, dns: (context) => (deps.dns ?? probePoolDns)(context, kubectl), measureUsage: true }) : { members: [] };
        let accounts: number | null = null;
        let accountReason: string | null = null;
        try { accounts = (deps.accounts ?? (() => listCodexAccountsInStore().length))(); }
        catch { accountReason = '측정 불가: accounts'; }
        const perAccount = (deps.perAccount ?? (() => getUserConfig().pod?.lease?.perAccount ?? 4))();
        const decision = recommendConcurrency(measure, { capacity: members.reduce((sum, m) => sum + m.capacity, 0), accounts: accounts ?? -1, perAccount });
        if (!context) { decision.recommended = null; decision.limitedBy = null; decision.reason = '측정 불가: cluster (current context)'; }
        const records = members.length ? podPoolHostLease(members).live() : [];
        const host = hostLeaseCounts(records);
        // Pending Pods and Job-only reservations are disjoint; a lease for an already Pending Job is the same Job.
        const waitingJobs = decision.pending === null ? null : decision.pending +
          records.filter((r) => r.stage === 'job' && !leaseHasPendingPod(r, decision.pendingJobs ?? [])).length;
        // This explicit observation runs after the admission calculation. A slow or failed external
        // probe can never change recommended/limitedBy or slow the ordinary lease status path.
        const externalGitHub = opts.githubEgress ? Object.fromEntries(members.map((member) => {
          try {
            return [member.context, (deps.externalGitHub ?? probePoolGitHub)(member.context, kubectl)];
          }
          catch { return [member.context, { externalDns: null, githubHttps: null, measuredAt: null, reason: 'probe failed' }]; }
        })) : undefined;
        const result = { pool: spec, ...measure, accounts, perAccount, ...decision, reserved: host.reserved, waitingJobs,
          ...(externalGitHub ? { externalGitHub } : {}) };
        debug.log('pod.lease', 'status', { pool: spec ? members.map((m) => ({ capacity: m.capacity })) : null, running: decision.running, pending: decision.pending, reserved: host.reserved, waitingJobs, unleasedRunning: decision.unleasedRunning, recommended: decision.recommended, limitedBy: decision.limitedBy });
        if (opts.json) io.log(JSON.stringify(result));
        else {
          io.log(`풀: ${(spec ?? context) || '?'}`);
          io.log('컨텍스트 | 상한 | Running | Pending | 메모리(상한 합/할당 가능) | CPU(할당 가능)');
          for (const m of measure.members) {
            const mem = (v: number | null) => v === null ? '?' : `${(v / 1024 ** 3).toFixed(1)}Gi`;
            io.log(`${m.context} | ${m.capacity} | ${m.running ?? '?'} | ${m.pending ?? '?'} | ${mem(m.memoryLimitBytes)}/${mem(m.allocatableMemoryBytes)} | ${m.allocatableCpuMillicores === null ? '?' : m.allocatableCpuMillicores / 1000}${m.reason ? ` (${m.reason})` : ''}`);
          }
          io.log(`실측 점유: ${measure.members.map((m) => `${m.context} ${m.running === null || m.pending === null ? '못 쟀다' : m.running + m.pending}/${m.capacity}`).join(' · ') || '?'}`);
          io.log(`권장 지금 ${decision.recommended ?? '?'} 개 더 (limitedBy=${decision.limitedBy ?? 'unknown'})${decision.reason ? ` · ${decision.reason}` : ''}`);
          if (decision.admission) {
            const g = (v: number | null) => v === null ? '?' : `${(v / 1024 ** 3).toFixed(1)}Gi`;
            io.log(`골당 입장 ${g(decision.admission.admitBytes)} (실사용 표본 ${decision.admission.samples} · p95 ${g(decision.admission.p95Bytes)}${decision.admission.fallback ? ` · 폴백: ${decision.admission.fallback}` : ''})`);
          }
          io.log(`예약(저작 중) ${host.reserved} · 대기 Job ${waitingJobs ?? '?'} · 실행 ${decision.running ?? '?'}`);
          io.log(`임대 없는 실행 ${decision.unleasedRunning ?? '?'}`);
          if (externalGitHub) for (const [context, probe] of Object.entries(externalGitHub)) {
            io.log(`GitHub 외부망 ${context}: DNS=${probe.externalDns ?? '?'} HTTPS=${probe.githubHttps ?? '?'} 측정=${probe.measuredAt ?? '?'}${probe.reason ? ` · ${probe.reason}` : ''}${probe.podName ? ` · Pod=${probe.podName}` : ''}`);
            if (probe.podLog !== undefined) io.log(`GitHub 탐침 로그 ${probe.podName ?? context}: ${JSON.stringify(probe.podLog)}`);
          }
          io.log(`capacity: ${decision.capacitySlots ?? '?'} 칸 (상한 ${members.reduce((sum, m) => sum + m.capacity, 0)} − Running ${decision.running ?? '?'} − Pending ${decision.pending ?? '?'}; 권장 수에서 건강한 멤버의 임대 없는 실행 차감)`);
          io.log(`memory: ${decision.memorySlots ?? '?'} 칸 (할당 가능 − Running 하니스 상한 합; 골당 16Gi · 모든 네임스페이스의 노드별 기존 예약을 반영해 배치 가능 ${decision.placeableSlots ?? '?'} 칸)`);
          io.log(`lite: ${decision.liteMemorySlots ?? '?'} 칸 (같은 여유를 lite 골 2Gi 로 센 값 · 관측만 — 권장 수는 위 standard 기준)`);
          io.log(`accounts (관측만 · 상한 아님): ${decision.accountSlots ?? '?'} 칸 (${accounts ?? '?'} × ${perAccount} − Running ${decision.running ?? '?'})${accountReason ? ` · ${accountReason}` : ''}`);
        }
        io.exit(0);
      } catch (err) {
        io.error(err instanceof Error ? err.message : String(err));
        io.exit(1);
      }
    });
  pod.command('run')
    .description(HELP)
    .option('--pool <spec>', '풀 스펙 — 컨텍스트[@ssh호스트][:상한][#레지스트리:포트] 쉼표')
    .option('--skill <names>', '스킬 이름(쉼표). 그 스킬 .env 만 Secret 으로 싣는다')
    .option('--llm <provider>', 'grok 만 허용 — access 사본(refresh 없음)')
    .option('--clone', '저장소를 clone 한다(비공개 · GitHub 토큰이 런 Secret 으로 간다 · 명시할 때만). 기본은 clone 없이 ~/work 에서 이미지의 elanous 로')
    .option('--deadline <seconds>', `Job 수명 상한(초). 생략 시 ${POD_COMMAND_DEADLINE_SECONDS}`)
    .allowUnknownOption(true)
    .allowExcessArguments(true)
    .option('--lite', '네트워크 스킬(omni-crawl·omni-digest)만 쓰는 명령 — 작은 이미지 ⊕ 2Gi 한도(POD7 · clone 불가)')
    .option('--cpu-rightsize <json>', 'POD-CPU-REQUEST-RIGHTSIZE-2-FU: 공존 재측정 요청(JSON 파일 경로 또는 인라인 JSON) — { condition?, samples[], priorLaunches[] }. 선행 조건·측정이 모자라면 발사하지 않는다')
    .action(async (opts: { pool?: string; skill?: string; llm?: string; clone?: boolean; deadline?: string; lite?: boolean; cpuRightsize?: string }, command: Command) => {
      const argv = process.argv.slice(2);
      const sep = argv.indexOf('--');
      const fromArgv = sep >= 0 ? argv.slice(sep + 1) : [];
      const commandArgs = fromArgv.length ? fromArgv : command.args.filter((a) => a !== '--');
      if (commandArgs.length === 0) {
        io.error('pod run: `--` 뒤에 명령이 없다');
        io.exit(2);
        return;
      }
      if (opts.llm !== undefined && opts.llm !== 'grok') {
        io.error('pod run: --llm 은 grok 만 허용한다');
        io.exit(2);
        return;
      }
      let deadlineSeconds: number | undefined;
      if (opts.deadline !== undefined) {
        deadlineSeconds = Number(opts.deadline);
        if (!Number.isSafeInteger(deadlineSeconds) || deadlineSeconds < 1) {
          io.error('pod run: --deadline 은 1 이상의 정수(초)');
          io.exit(2);
          return;
        }
      }
      // POD-CPU-REQUEST-RIGHTSIZE-2-FU — the OP-facing measurement launch reads its request from JSON (file path or inline).
      let cpuRightsize: PodCpuRightsizeRequest | undefined;
      if (opts.cpuRightsize !== undefined) {
        try {
          const source = opts.cpuRightsize.trim();
          const text = source.startsWith('{') ? source : readFileSync(source, 'utf8');
          cpuRightsize = parseCpuRightsizeRequest(JSON.parse(text), '--cpu-rightsize');
        } catch (err) {
          io.error(`pod run: --cpu-rightsize — ${err instanceof Error ? err.message : String(err)}`);
          io.exit(2);
          return;
        }
      }
      const skills = (opts.skill ?? '').split(',').map((s) => s.trim()).filter(Boolean);
      const cloneWarning = podCloneWithoutInstallWarning(commandArgs, opts.clone);
      if (cloneWarning !== null) {
        io.error(cloneWarning);
        debug.log('pod.run', 'clone-without-install', { argv0: commandArgs[0], argv1: commandArgs[1] });
      }
      try {
        const seat = process.env.ELANOUS_SEAT?.trim();
        const user = process.env.USER?.trim() || process.env.LOGNAME?.trim();
        const actor = seat || user;
        if (!actor) throw new Error('pod provenance actor missing: ELANOUS_SEAT or USER/LOGNAME required');
        const runId = randomUUID();
        const result = await run({
          command: commandArgs,
          runId,
          provenance: { actorKind: seat ? 'seat' : 'human', actor,
            character: 'command-runner', launchHost: hostname(), entrance: 'pod-run', kind: 'command', run: runId,
            phase: 'exec', requestedAt: new Date().toISOString(), reason: 'unknown', argv: basename(commandArgs[0] || '') },
          returnLogs: true,
          ...(opts.pool ? { pool: opts.pool } : {}),
          ...(skills.length ? { skills } : {}),
          ...(opts.llm === 'grok' ? { llm: 'grok' as const } : {}),
          ...(opts.clone ? { clone: true } : {}),
          ...(opts.lite ? { lite: true } : {}),
          ...(cpuRightsize ? { cpuRightsize } : {}),
          ...(deadlineSeconds !== undefined ? { deadlineSeconds } : {}),
        });
        if (result.image) io.error(`[pod] image ${result.image} · job ${result.job}`);
        io.log(result.artifactsDir);
        if (result.artifacts?.error) io.error(`산출 회수 못 함: ${result.artifacts.error}`);
        io.exit(result.exitCode);
      } catch (err) {
        io.error(err instanceof Error ? err.message : String(err));
        io.exit(1);
      }
    });
  pod.command('diet').description('TA-POD-MEMORY-DIET — 웜 풀·얕은 복제·공유 캐시 2GiB 다이어트 프로파일 및 podSourceScript·Job 로그 실측')
    .option('--repo <dir>', '기동 시간 벤치 대상 로컬 git 저장소 (생략 시 합성 다중 커밋 저장소)')
    .option('--measure', '실제 podSourceScript cold(--depth 50) vs diet(--depth 1 + warm mirror) 기동 시간·저장소 크기 실측')
    .option('--job-log <file>', '실제 Pod Job 로그에서 clone 단계 시간 · source IO · ELANOUS_MEM 피크 추출')
    .option('--json', 'JSON 결과 출력')
    .action(async (opts: { repo?: string; measure?: boolean; jobLog?: string; json?: boolean }) => {
      try {
        const { loadTaPodDietPolicy, measureTaPodStartupBenchmark, parseTaPodJobDietMetrics } = await import('../task-orchestrator/surfaces/ta-pod-diet.js');
        const policy = loadTaPodDietPolicy();
        const benchmark = opts.measure ? measureTaPodStartupBenchmark({ ...(opts.repo ? { sourceRepoDir: opts.repo } : {}), policy }) : undefined;
        const jobMetrics = opts.jobLog ? parseTaPodJobDietMetrics(readFileSync(opts.jobLog, 'utf8')) : undefined;
        const payload = { policy, ...(benchmark ? { benchmark } : {}), ...(jobMetrics ? { jobMetrics } : {}) };
        if (opts.json) {
          io.log(JSON.stringify(payload));
        } else {
          io.log(`ta-pod-diet: limit ${policy.baseline.coldLimitDefault} -> ${policy.diet.memoryLimit} · request ${policy.baseline.coldRequest} -> ${policy.diet.memoryRequest} · depth ${policy.baseline.coldCloneDepth} -> ${policy.diet.shallowDepth} · hand baseline ${policy.baseline.codexMb + policy.baseline.elnMb}MiB (codex ${policy.baseline.codexMb}MiB + eln ${policy.baseline.elnMb}MiB)`);
          if (benchmark) {
            io.log(`measured: cold ${benchmark.before.cloneWallMs}ms (${benchmark.before.repoBytes}B) -> shallow ${benchmark.after.cloneWallMs}ms (${benchmark.after.repoBytes}B, -${benchmark.repoBytesReductionPct}%) · warm ${benchmark.warmAfter.cloneWallMs}ms (originCalls=${benchmark.warmAfter.metrics.sourceIo?.originCalls ?? '?'})`);
          }
          if (jobMetrics) {
            io.log(`job-log: cloneStageMs=${jobMetrics.cloneStageMs ?? 'missing'} · sourceSeconds=${jobMetrics.sourceIo?.sourceSeconds ?? 'missing'} · peakCgroupBytes=${jobMetrics.peakCgroupBytes ?? 'missing'} · memSamples=${jobMetrics.memSamplesCount}`);
          }
        }
        io.exit(0);
      } catch (err) {
        io.error(err instanceof Error ? err.message : String(err));
        io.exit(1);
      }
    });
}

export { POD_COMMAND_DEADLINE_SECONDS };
