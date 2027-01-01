// SPOT-PULL-PREGATE-RECEIPT — Detached pregate runs via long-poll pull envelope and verified receipt upload with zero SSH
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveDispatch, loadJobKinds, runJobOnce, settlePullPregateJob } from '../../../kit/gate-desk/live.js';
import {
  isPullHostActive,
  makePullReceiptUpload,
  pullAndExecutePregateOnce,
} from '../../../kit/gate-desk/pull.js';
import { pregateLaneDir } from '../../../kit/receipt/index.js';
import { RelayAdmission } from '../../../llm/brain-relay/admission.js';
import { RELAY_OFF, type RelayPolicy } from '../../../llm/brain-relay/policy.js';
import { makePregatePullHandlers } from '../../../llm/brain-relay/pregate-pull.js';
import { makeBrainRelayHandler, PREGATE_RECEIPT_PATH } from '../../../llm/brain-relay/server.js';
import type { GateRemoteRunner } from '../../../self-implement/gate-remote.js';
import type { SimWorldScenario } from '../types.js';

const RELAY_URL = 'http://100.64.0.1:7841';
const TOKEN = 'sim-spot-pull-pregate-token';
const WORKER_HOST = 'spot-pull-sim-1';
const WORKER_IP = '100.64.0.42';
const SPOOF_IP = '100.64.0.99';
const OTHER_IP = '100.64.0.43';
const PR_NUM = 48508;
const HEAD_A = 'a'.repeat(40);
const HEAD_B = 'b'.repeat(40);

function makeFakeRelayPolicy(): RelayPolicy {
  return { ...RELAY_OFF, enabled: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SPOT-PULL-PREGATE-RECEIPT',
    title: 'Detached pregate runs via long-poll pull envelope and verified receipt upload with zero SSH',
    async run(ctx) {
      const stateRoot = join(ctx.universeRoot, 'hq-state');
      const seatState = join(ctx.universeRoot, 'seat-state');
      const workerStateDir = join(ctx.universeRoot, 'worker-state');
      mkdirSync(stateRoot, { recursive: true });
      mkdirSync(seatState, { recursive: true });
      mkdirSync(workerStateDir, { recursive: true });

      let sshCalls = 0;
      const runner: GateRemoteRunner = {
        local: (_, args) => ({ rc: 0, stdout: args[0] === 'cat-file' ? 'commit' : HEAD_A, stderr: '' }),
        ssh: () => {
          sshCalls++;
          return { rc: 255, stdout: '', stderr: 'ssh forbidden in pull mode', error: 'ssh-forbidden' };
        },
      };

      const peerByReq = new WeakMap<Request, string | null>();
      const auditCodes: string[] = [];
      const policy = makeFakeRelayPolicy();
      const admission = new RelayAdmission(policy);
      const pullHandlers = makePregatePullHandlers({
        stateRoot: () => stateRoot,
        peers: async () => [
          { hostName: WORKER_HOST, dnsName: `${WORKER_HOST}.ts.net`, ips: [WORKER_IP], online: true },
          { hostName: 'other-worker', dnsName: 'other-worker.ts.net', ips: [OTHER_IP], online: true },
        ],
        hosts: () => [{ host: WORKER_HOST, state: 'active', hq: false }],
        settle: (root, upload) => settlePullPregateJob(root, upload.jobKey, upload.attempt, {
          pregateBoundary: { runner, seatState, pull: true },
        })?.status,
      });

      const handler = makeBrainRelayHandler({
        policy: () => policy,
        admission,
        token: () => TOKEN,
        tailnetPeer: (req) => peerByReq.get(req) ?? null,
        refOf: () => null,
        provider: () => { throw new Error('unused in pregate pull sim'); },
        endSession: () => 0,
        record: (row) => { if (row.code) auditCodes.push(row.code); },
        ...pullHandlers,
      });

      const makeFetch = (peerIp: string): typeof fetch => (async (input: string | URL | Request, init?: RequestInit) => {
        const req = input instanceof Request ? input : new Request(String(input), init);
        peerByReq.set(req, peerIp);
        return handler.handle(req);
      }) as typeof fetch;

      const workerFetch = makeFetch(WORKER_IP);
      const spoofFetch = makeFetch(SPOOF_IP);
      const otherFetch = makeFetch(OTHER_IP);

      // 1. Submit pregate-light job assigned to WORKER_HOST.
      const store = liveDeskStore(stateRoot);
      const kinds = loadJobKinds();
      const submitted = submit(store, kinds, { kind: 'pregate-light', by: 'SIM', params: { pr: String(PR_NUM), head: HEAD_A } }, Date.now()).job;
      store.write({ ...submitted, status: 'running', host: WORKER_HOST, startedAt: new Date().toISOString() });

      // 2. Worker opens long-poll BEFORE HQ stages the pull envelope.
      let capturedEnvelope: { id: string; jobKey: string; attempt: number; host: string; head: string; rc: number; ms: number; stdout: string; stderr: string } | null = null;
      const workerPromise = pullAndExecutePregateOnce({
        relayUrl: RELAY_URL,
        token: TOKEN,
        host: WORKER_HOST,
        waitMs: 5_000,
        stateDir: workerStateDir,
        fetch: workerFetch,
        execute: async (env, execOpts) => {
          // Replace only the checkout body so the real #48508 POSIX launchScript runs detached in workerHome.
          const { executeDetachedEnvelopeLocally } = await import('../../../kit/gate-desk/pull.js');
          const fakeWork = [
            "echo '__GATE_DESK_PREGATE_BEGIN__'",
            `echo '{"head":"${HEAD_A}","steps":[{"name":"diff-check","exit":0},{"name":"focused","exit":0},{"name":"changed-tsc","exit":0}]}'`,
            "echo '__GATE_DESK_PREGATE_END__'",
            "printf '\\n__GATE_REMOTE_RC=0\\n' >&2",
          ].join('\n');
          const res = await executeDetachedEnvelopeLocally({ ...env, script: fakeWork }, { ...execOpts, pollIntervalMs: 15 });
          capturedEnvelope = { id: env.id, jobKey: env.jobKey, attempt: env.attempt, host: env.host, head: env.head, rc: res.rc, ms: res.ms, stdout: res.stdout, stderr: res.stderr };
          return res;
        },
      });

      // Wait for the long-poll to register host pull presence on HQ.
      const waitUntil = Date.now() + 2_000;
      while (!isPullHostActive(stateRoot, WORKER_HOST, Date.now()) && Date.now() < waitUntil) await Bun.sleep(10);
      const presenceActive = isPullHostActive(stateRoot, WORKER_HOST, Date.now());

      // 3. HQ runs execPregateLight (auto-detecting active pull host, NO boundary.pull override!) -> stages envelope, zero SSH.
      const staged = runJobOnce(stateRoot, submitted.key, Date.now, {
        expectedAttempt: 1,
        pregateBoundary: { runner, seatState },
      });

      // 4. Long-poll wakes immediately, runs detached locally, uploads verified receipt, HQ settles job immediately.
      const workerResult = await workerPromise;
      const settledJob = store.read(submitted.key);
      const laneDir = join(pregateLaneDir('PREGATE-GREEN', seatState), `${PR_NUM}-${HEAD_A.slice(0, 12)}-${WORKER_HOST}`);
      const greenReceiptExists = existsSync(join(laneDir, 'receipt.json'));
      const greenSummaryExists = existsSync(join(laneDir, 'SUMMARY.json'));
      const summaryHost = greenSummaryExists ? (JSON.parse(readFileSync(join(laneDir, 'SUMMARY.json'), 'utf8')) as { host?: string }).host : null;
      const localCollectedExists = workerResult.status === 'completed' && existsSync(join(workerResult.runDir, 'collected'));

      // 5. Edge checks (idempotent retry, tampered digest refusal, spoofed peer refusal, stale attempt refusal, unclaimed grace expiry).
      const validUpload = makePullReceiptUpload(capturedEnvelope!, capturedEnvelope!);
      const postReceipt = (f: typeof fetch, body: Record<string, unknown>) => f(new URL(PREGATE_RECEIPT_PATH, RELAY_URL), {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify({ capsule: `pregate-pull-${WORKER_HOST}`, ...body }),
      });

      const retryRes = await postReceipt(workerFetch, validUpload as unknown as Record<string, unknown>);
      const retryJson = (await retryRes.json()) as { ok?: boolean; already?: boolean; collected?: boolean };

      const tamperedRes = await postReceipt(workerFetch, { ...validUpload, stdout: `${validUpload.stdout}TAMPERED` });
      const tamperedJson = (await tamperedRes.json()) as { error?: { code?: string } };

      const spoofRes = await postReceipt(spoofFetch, validUpload as unknown as Record<string, unknown>);
      const spoofJson = (await spoofRes.json()) as { error?: { code?: string; detail?: string } };
      const mismatchRes = await postReceipt(otherFetch, validUpload as unknown as Record<string, unknown>);
      const mismatchJson = (await mismatchRes.json()) as { error?: { code?: string } };

      // Second job: test stale-attempt fencing and unclaimed envelope expiry -> infra requeue (zero SSH).
      const job2 = submit(store, kinds, { kind: 'pregate-light', by: 'SIM', params: { pr: String(PR_NUM + 1), head: HEAD_B } }, Date.now()).job;
      const baseNow = Date.now();
      store.write({ ...job2, status: 'running', host: WORKER_HOST, startedAt: new Date(baseNow).toISOString() });
      const staged2 = runJobOnce(stateRoot, job2.key, () => baseNow, {
        expectedAttempt: 1,
        pregateBoundary: { runner, seatState, pull: true },
      });
      const staleUpload = makePullReceiptUpload(
        { id: staged2!.remoteRun!.id, jobKey: job2.key, attempt: 99, host: WORKER_HOST, head: HEAD_B },
        { rc: 0, ms: 5, stdout: 'ok', stderr: '' },
      );
      const staleRes = await postReceipt(workerFetch, staleUpload as unknown as Record<string, unknown>);
      const staleJson = (await staleRes.json()) as { error?: { code?: string } };

      // Advance clock past launch grace without any worker pulling job2 -> fails infra & requeues cleanly.
      const afterGrace = baseNow + 120_000;
      const expired = runJobOnce(stateRoot, job2.key, () => afterGrace, {
        expectedAttempt: 1,
        pregateBoundary: { runner, seatState, pull: true },
      });
      const dispatchAfterExpire = liveDispatch(stateRoot, afterGrace, { room: () => [], launch: () => process.pid });
      const requeuedJob2 = store.read(job2.key);

      const observed = {
        presenceActive,
        sshCalls,
        stagedStatus: staged?.status ?? null,
        stagedTransport: staged?.remoteRun?.transport ?? null,
        workerStatus: workerResult.status,
        workerRc: workerResult.status === 'completed' ? workerResult.rc : -1,
        workerCollected: workerResult.status === 'completed' ? workerResult.collected : false,
        workerAlready: workerResult.status === 'completed' ? workerResult.already : true,
        localCollectedExists,
        settledStatus: settledJob?.status ?? null,
        settledTransport: settledJob?.remoteRun?.transport ?? null,
        greenReceiptExists,
        greenSummaryExists,
        summaryHost,
        retryStatus: retryRes.status,
        retryAlready: Boolean(retryJson.already),
        tamperedStatus: tamperedRes.status,
        tamperedCode: tamperedJson.error?.code ?? null,
        spoofStatus: spoofRes.status,
        spoofCode: spoofJson.error?.code ?? null,
        spoofDetail: spoofJson.error?.detail ?? null,
        mismatchStatus: mismatchRes.status,
        mismatchCode: mismatchJson.error?.code ?? null,
        staleStatus: staleRes.status,
        staleCode: staleJson.error?.code ?? null,
        expiredStatus: expired?.status ?? null,
        expiredWhy: expired?.result?.why ?? null,
        requeuedCount: dispatchAfterExpire.infraRequeued?.length ?? 0,
        requeuedStatus: requeuedJob2?.status ?? null,
        requeuedInfraAttempts: requeuedJob2?.infraAttempts ?? 0,
        auditHasClaimed: auditCodes.includes('pregate-envelope-claimed'),
        auditHasAccepted: auditCodes.includes('pregate-receipt-accepted'),
        auditHasAlready: auditCodes.includes('pregate-receipt-already'),
      };

      ctx.recorder.event('spot-pull-pregate-receipt', observed);
      ctx.recorder.event('simkit.metric', { tasks: 2, completed: observed.settledStatus === 'done' && observed.requeuedStatus === 'queued' ? 2 : 0, sshCalls });

      const expected = {
        presenceActive: true,
        sshCalls: 0,
        stagedStatus: 'running',
        stagedTransport: 'pull',
        workerStatus: 'completed',
        workerRc: 0,
        workerCollected: true,
        workerAlready: false,
        localCollectedExists: true,
        settledStatus: 'done',
        settledTransport: 'pull',
        greenReceiptExists: true,
        greenSummaryExists: true,
        summaryHost: WORKER_HOST,
        retryStatus: 200,
        retryAlready: true,
        tamperedStatus: 400,
        tamperedCode: 'receipt-integrity-mismatch',
        spoofStatus: 503,
        spoofCode: 'pregate-peer-unverified',
        spoofDetail: 'HQ has no peer row for the sender yet',
        mismatchStatus: 403,
        mismatchCode: 'pregate-peer-mismatch',
        staleStatus: 409,
        staleCode: 'stale-or-mismatched-run',
        expiredStatus: 'failed',
        expiredWhy: 'infra pull envelope unclaimed',
        requeuedCount: 1,
        requeuedStatus: 'queued',
        requeuedInfraAttempts: 1,
        auditHasClaimed: true,
        auditHasAccepted: true,
        auditHasAlready: true,
      };

      return JSON.stringify(observed) === JSON.stringify(expected)
        ? { ok: true }
        : { ok: false, diff: `expected ${JSON.stringify(expected)}, got ${JSON.stringify(observed)}` };
    },
  },
];
