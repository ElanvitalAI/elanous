// SI-POD-STAGES-SPLIT (0.4.12 P1): mechanical split of Pod kubectl execution,
// lifecycle trap/watchdog shell scripts, and running-pod polling from self-implement-pod.ts.
import { spawnSync } from 'node:child_process';
import { LEASE_KUBECTL_MAX_BUFFER } from '../pod-lease.js';
import type { PodKubectl } from './image.js';

export function defaultKubectl(
  args: readonly string[],
  input?: string,
  timeoutMs = 120_000, // 출처: src/task-orchestrator/surfaces/self-implement-pod.ts mechanical split
): { status: number | null; stdout: string; stderr: string } {
  // 셸 프록시가 kubectl 의 로컬 API 요청을 가로챈다(2026-09-25 실측) — 자식 env 에서 뺀다.
  const env = { ...process.env };
  for (const k of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy']) delete env[k];
  const r = spawnSync('kubectl', [...args], { encoding: 'utf8', input, env, timeout: timeoutMs, maxBuffer: LEASE_KUBECTL_MAX_BUFFER });
  const error = (r.error as NodeJS.ErrnoException | undefined)?.code === 'ENOBUFS'
    ? `kubectl 출력 너무 큼 (ENOBUFS; maxBuffer=${LEASE_KUBECTL_MAX_BUFFER} bytes)`
    : r.error ? String(r.error) : '';
  return { status: r.status, stdout: r.stdout ?? '', stderr: (r.stderr ?? '') + error };
}

export function podSigtermTrapScript(seqFile = '/tmp/si.usage-partial-seq'): string {
  // ⭐ METER-POD-ROLLUP-GAP-2 — trap PARTIAL 은 `--seq <표본기 seq + 1>` 로 낸다.
  return `trap '{ [ -n "$si_pid" ] && kill "$si_pid" 2>/dev/null || true; [ -n "\${usage_partial_pid:-}" ] && kill "$usage_partial_pid" 2>/dev/null || true; si_seq=$(cat ${seqFile} 2>/dev/null || true); case "$si_seq" in ""|*[!0-9]*) si_seq=0;; esac; si_seq=$((10#$si_seq + 1)); { [ -f scripts/usage-rollup.ts ] && bun scripts/usage-rollup.ts --since 12h --partial --seq "$si_seq"; } & si_rollup_pid=$!; for si_i in 1 2 3 4 5 6 7 8; do kill -0 "$si_rollup_pid" 2>/dev/null || break; sleep 1; done; kill "$si_rollup_pid" 2>/dev/null || true; wait "$si_rollup_pid" 2>/dev/null || true; exit 143; }' TERM`;
}

/** Leave enough time for the Pod wrapper to print its result and push a salvage branch before Kubernetes kills the Job. */
export function podDeadlineWatchdogScript(input: { deadlineSeconds: number; job: string; runId?: string; prNumber?: number }): string {
  const leadSeconds = Math.max(1, Math.min(600, Math.floor(input.deadlineSeconds / 10))); // 출처: src/task-orchestrator/surfaces/self-implement-pod.ts mechanical split
  const waitSeconds = Math.max(1, input.deadlineSeconds - leadSeconds);
  const job = /^[A-Za-z0-9_.:-]+$/.test(input.job) ? input.job : 'unknown-job';
  const runId = input.runId && /^[A-Za-z0-9_.:-]+$/.test(input.runId) ? input.runId : 'unknown-run';
  const pr = input.prNumber && Number.isSafeInteger(input.prNumber) && input.prNumber > 0 ? String(input.prNumber) : 'unknown';
  const jsonPr = pr === 'unknown' ? 'null' : pr;
  return `printf 'clone\\n' > /tmp/si.stage
(sleep ${waitSeconds}; [ -f /tmp/si.finished ] && exit 0
  stage=$(cat /tmp/si.stage 2>/dev/null || true); case "$stage" in clone|setup|run) ;; *) stage=unknown;; esac
  branch=$(git -C repo branch --show-current 2>/dev/null || true); case "$branch" in ''|*[!A-Za-z0-9_./-]*) branch=unknown;; esac
  [ -f /tmp/si.finished ] && exit 0
  si_target=$(cat /tmp/si.pid 2>/dev/null || true)
  case "$si_target" in ''|*[!0-9]*) ;; *) kill -0 "$si_target" 2>/dev/null || exit 0;; esac
  printf 'ELANOUS_POD_DEADLINE_RESULT ${job} ${runId} stop-cause=deadline stage=%s pr=${pr} branch=%s\\n' "$stage" "$branch" | tee /tmp/si.deadline-marker
  printf '{"stage":"deadline","ok":false,"error":"Pod deadline preemption","stopCause":"deadline","prNumber":${jsonPr},"branch":"%s"}\\n' "$branch" > /tmp/si.deadline-result
  case "$si_target" in ''|*[!0-9]*) ;; *) kill -TERM "$si_target" 2>/dev/null || true;; esac
) & si_deadline_watch_pid=$!`;
}

export const POD_DEADLINE_AFTER_WAIT = `if [ "$rc" -ne 0 ] && [ -f /tmp/si.deadline-result ]; then printf '\\n' >> /tmp/si.out; cat /tmp/si.deadline-result >> /tmp/si.out; rc=124; fi`;

export async function waitForRunningPod(
  kubectl: PodKubectl,
  namespace: string,
  job: string,
  sleep: (ms: number) => Promise<void>,
): Promise<string | null> {
  for (let i = 0; i < 60; i++) { // 출처: src/task-orchestrator/surfaces/self-implement-pod.ts mechanical split
    const listed = kubectl(['-n', namespace, 'get', 'pods', '-l', `job-name=${job}`, '-o', 'jsonpath={range .items[*]}{.metadata.name} {.status.phase}{"\\n"}{end}']);
    const running = listed.stdout.split('\n').map((line) => line.trim().split(/\s+/)).find((parts) => parts[1] === 'Running');
    if (running?.[0]) return running[0];
    await sleep(250);
  }
  return null;
}
