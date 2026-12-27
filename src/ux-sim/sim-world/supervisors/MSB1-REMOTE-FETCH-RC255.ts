// MSB1-REMOTE-FETCH-RC255 — synthetic events at the real offload entry (runOffloadJob) and the desk requeue.
// C1: a memory-slot refusal is reason remote-mem-wait on the receipt and the job result (rc null). The desk avoids
// only that host and places the retry on another host in the same pass. rc 255 is kept only for a real ssh failure.
// E1: the disabling mutation (pre-repair passthrough — the remote rc is the job rc, no reason) makes this proof RED.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dispatchOnce, fileDeskStore, finish, parseJobKinds, submit, type Job } from '../../../kit/gate-desk/index.js';
import { runOffloadJob } from '../../../kit/gate-desk/live.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioOutcome } from '../types.js';

const HEAD = 'a'.repeat(40);
const MEM = 'TSC_SLOT refused kind=affected owner=pregate:x reason=no-free-slot why="mem available 20 GB − 16 reserve < affected 6 GB" waited=600s\n';
const MEM_23 = 'TSC_SLOT refused kind=affected owner=pregate:x reason=no-free-slot why="mem available 23 GB − 16 reserve < affected 14 GB" waited=600s\n';
const WARNING = 'warning: commit-graph generation number has been disabled\n';
const DIAGNOSTIC = 'src/example.ts:1:1 - error TS2322: Type mismatch\n';
const SSH = 'ssh: connect to host msb1 port 22: Connection refused\n';
const NOW = Date.parse('2026-12-20T23:20:00.000Z');

type Seen = { rc: number | null; reason?: string; why?: string };

function job(key: string, host: string) {
  return {
    schema: 1 as const, key, kind: 'offload-run', by: 'HAND-13',
    params: { repo: '.', snapshot: HEAD, cmd: '["tsc"]' },
    status: 'running' as const, attempt: 1, submittedAt: '', queuedAt: '', updatedAt: '', host,
  };
}

/** mutation=true injects the pre-repair passthrough into the real classifier: remote rc, no reason. */
function offload(dir: string, remoteJob: Job, rc: number, stderr: string, mutation: boolean) {
  const host = remoteJob.host ?? '';
  return runOffloadJob(remoteJob, {
    stateRoot: dir,
    timeoutMs: 1_000,
    runRemote: () => ({ kind: 'ran' as const, host, rc, commit: HEAD, ms: 1, stdout: Buffer.alloc(0), stderr: Buffer.from(stderr) }),
    ...(mutation ? { classifyRemote: (ran: { rc: number }) => ({ rc: ran.rc }) } : {}),
  });
}

function classify(dir: string, key: string, host: string, rc: number, stderr: string, mutation: boolean): Seen {
  const result = offload(dir, job(key, host), rc, stderr, mutation);
  if ('busy' in result) return { rc: null, why: result.busy };
  if (!result.receiptPath) return { rc: result.rc ?? null, why: result.why ?? 'missing receipt' };
  const receipt = JSON.parse(readFileSync(result.receiptPath, 'utf8')) as { rc: number | null; reason?: string };
  return { rc: result.rc ?? null, reason: receipt.reason, why: result.why };
}

function deskAvoid(dir: string, mutation: boolean, stderr = MEM): string | null {
  const kinds = parseJobKinds(readFileSync(fileURLToPath(new URL('../../../../graphs/policies/job-kinds.yaml', import.meta.url)), 'utf8'));
  const store = fileDeskStore(join(dir, 'desk'), () => NOW);
  const sub = submit(store, kinds, {
    kind: 'offload-run', by: 'HAND-13',
    params: { repo: '.', snapshot: HEAD, cmd: '["tsc"]', cwd: '.', nonce: 'msb1-mem' },
  }, NOW);
  const first = dispatchOnce(store, kinds, {
    nowMs: NOW, runnerHost: 'hq0', alive: () => true, kill: () => {}, launch: () => 1,
    room: (lane) => (lane === 'test-run' ? [{ host: 'msb1', free: 2 }] : []),
  });
  if (first.launched[0]?.host !== 'msb1') return `first place was ${first.launched[0]?.host ?? 'none'}, want msb1`;
  const running = store.read(sub.job.key);
  if (!running) return 'launched job missing';
  const outcome = offload(dir, running, 255, stderr, mutation);
  if ('busy' in outcome) return `offload busy=${outcome.busy}, want memory refusal`;
  if (!outcome.receiptPath) return 'missing memory refusal receipt';
  const receipt = JSON.parse(readFileSync(outcome.receiptPath, 'utf8')) as { rc: number | null; reason?: string };
  if (receipt.rc !== null || receipt.reason !== 'remote-mem-wait' || outcome.rc !== null || outcome.why !== 'infra remote-mem-wait') {
    return `memory refusal: receipt rc=${receipt.rc} reason=${receipt.reason ?? 'none'}, job rc=${outcome.rc} why=${outcome.why ?? 'none'}; want rc=null reason=remote-mem-wait why=infra remote-mem-wait`;
  }
  const finished = finish(store, running.key, running.attempt, outcome, NOW + 1_000);
  if (finished?.status !== 'failed' || finished.result?.rc !== null || finished.result.why !== 'infra remote-mem-wait') {
    return `finished job status=${finished?.status ?? 'missing'} rc=${finished?.result?.rc} why=${finished?.result?.why ?? 'none'}, want failed rc=null why=infra remote-mem-wait`;
  }
  const next = dispatchOnce(store, kinds, {
    nowMs: NOW + 2_000, runnerHost: 'hq0', alive: () => true, kill: () => {}, launch: () => 2,
    room: (lane) => (lane === 'test-run' ? [{ host: 'msb1', free: 2 }, { host: 'minih', free: 2 }] : []),
  });
  const queued = store.read(sub.job.key);
  const avoid = queued?.params.avoid_hosts ?? next.infraRequeued?.find((r) => r.key === sub.job.key)?.avoid;
  if (avoid !== 'msb1') return `avoid_hosts=${avoid ?? 'none'}, want only msb1 (repair-off keeps the job on msb1 and returns rc 255)`;
  const placed = next.launched.find((l) => l.key === sub.job.key)?.host ?? queued?.host;
  if (placed !== 'minih') return `retry placed on ${placed ?? 'none'}, want minih`;
  if (String(avoid).split(',').some((h) => h.trim() === 'minih')) return 'avoid listed the other host';
  return null;
}

/** mutation=true is the pre-repair passthrough. The registered scene calls this with false. */
export function prove(universeRoot: string, mutation: boolean): SimWorldScenarioOutcome {
  const dir = mkdtempSync(join(universeRoot, 'msb1-rc255-'));
  try {
    const mem = classify(dir, 'mem', 'msb1', 255, MEM, mutation);
    const ssh = classify(dir, 'ssh', 'msb1', 255, SSH, mutation);
    const diagnostic = classify(dir, 'diagnostic', 'msb1', 255, MEM + WARNING + DIAGNOSTIC, mutation);
    const diffs: string[] = [];
    if (diagnostic.rc !== 255 || diagnostic.reason === 'remote-mem-wait') {
      diffs.push(`compiler diagnostic seen rc=${diagnostic.rc} reason=${diagnostic.reason ?? 'none'} want rc=255 and no remote-mem-wait`);
    }
    if (mem.rc !== null || mem.reason !== 'remote-mem-wait' || mem.why !== 'infra remote-mem-wait') {
      diffs.push(`mem-wait seen rc=${mem.rc} reason=${mem.reason ?? 'none'} why=${mem.why ?? 'none'} want rc=null reason=remote-mem-wait why=infra remote-mem-wait`);
    }
    if (ssh.rc !== 255 || ssh.reason === 'remote-mem-wait') {
      diffs.push(`ssh rc255 seen rc=${ssh.rc} reason=${ssh.reason ?? 'none'} want rc=255 and no remote-mem-wait`);
    }
    const avoid = deskAvoid(dir, mutation);
    if (avoid) diffs.push(avoid);
    const warningAvoid = deskAvoid(join(dir, 'warning-case'), mutation, MEM_23 + WARNING);
    if (warningAvoid) diffs.push(`23GB with commit-graph warning: ${warningAvoid}`);
    if (diffs.length) return simWorldFailure(diffs.join(' | '), mutation ? 'repair-off' : undefined);
    return { ok: true };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MSB1-REMOTE-FETCH-RC255',
  title: 'msb1 memory-slot refusal is remote-mem-wait, not rc255; the desk avoids only that host',
  async run(ctx) {
    const out = prove(ctx.universeRoot, false);
    const disabled = prove(ctx.universeRoot, true);
    ctx.recorder.event('supervisors.msb1-remote-fetch-rc255', { repair: 'on', ok: out.ok, mutationRejected: !disabled.ok });
    if (!disabled.ok) return out;
    return simWorldFailure('disabling mutation: observed pass, want failure');
  },
}];
