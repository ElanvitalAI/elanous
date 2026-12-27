import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { submit } from './index.js';
import { interruptSpotJobs, liveDeskStore, loadJobKinds, runJobOnce, settlePullPregateJob } from './live.js';
import {
  acceptPullReceipt,
  claimPullEnvelope,
  executeDetachedEnvelopeLocally,
  isPullHostActive,
  loadPregatePullPolicy,
  longPollPullEnvelope,
  makePullReceiptUpload,
  pollPullRun,
  recordPullHostPresence,
  stagePullEnvelope,
} from './pull.js';
import { RelayAdmission } from '../../llm/brain-relay/admission.js';
import { RELAY_OFF } from '../../llm/brain-relay/policy.js';
import { makePregatePullHandlers } from '../../llm/brain-relay/pregate-pull.js';
import { makeBrainRelayHandler, PREGATE_PULL_PATH, PREGATE_RECEIPT_PATH } from '../../llm/brain-relay/server.js';
import type { GateRemoteRunner } from '../../self-implement/gate-remote.js';

const HEAD = 'c'.repeat(40);
const RUN_ID = '1'.repeat(32);
const HOST = 'spot-pull-unit-1';
const PEER = '100.64.0.77';
const TOKEN = 'unit-pull-token';

test('longPollPullEnvelope wakes immediately when an envelope is staged and claims it once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pull-pregate-'));
  try {
    const pullPol = loadPregatePullPolicy();
    const leaseMs = pullPol.longPollSec * 1000;
    const waitMs = 4_000;
    const started = Date.now();
    const wait = longPollPullEnvelope(root, HOST, { waitMs, presenceTtlMs: pullPol.presenceSec * 1000 });
    expect(isPullHostActive(root, HOST, Date.now())).toBe(true);

    stagePullEnvelope(root, {
      schema: 1,
      id: RUN_ID,
      jobKey: 'pregate-light:1',
      attempt: 1,
      host: HOST,
      pr: 48508,
      head: HEAD,
      script: 'exit 0',
      timeoutMs: leaseMs,
      keepDays: pullPol.keepDays,
      issuedAt: new Date().toISOString(),
    });

    const res = await wait;
    expect(Date.now() - started < waitMs).toBe(true);
    expect(res.envelope?.id).toBe(RUN_ID);
    expect(res.envelope?.claimedAt).toBeTruthy();
    expect(claimPullEnvelope(root, HOST, Date.now())).toBeNull();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('supervisors/GOAL-LAND-REPAIR-48745-PROOF · pulled workers launch only within the claim lease', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pull-launch-'));
  try {
    const policy = loadPregatePullPolicy();
    const timeoutMs = policy.longPollSec * 1000;
    const envelope = {
      schema: 1 as const, id: RUN_ID, jobKey: 'pregate-light:48745', attempt: 1, host: HOST,
      pr: 48745, head: HEAD, script: 'printf started', timeoutMs, keepDays: policy.keepDays,
      issuedAt: new Date(0).toISOString(), claimedAt: new Date().toISOString(),
    };
    const opts = { stateDir: root, pollIntervalMs: 10 };
    await expect(executeDetachedEnvelopeLocally({ ...envelope, leaseUntilMs: 1 }, opts))
      .rejects.toThrow('local detached pregate launch failed');
    const run = await executeDetachedEnvelopeLocally({
      ...envelope, id: '2'.repeat(32), leaseUntilMs: Date.now() + timeoutMs,
    }, opts);
    expect(run.rc).toBe(0);
    expect(run.stdout).toBe('started');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('pollPullRun transitions waiting-claim -> pull-running -> pull receipt timeout -> infra', () => {
  const root = mkdtempSync(join(tmpdir(), 'pull-timeout-'));
  try {
    const pullPol = loadPregatePullPolicy();
    const leaseMs = pullPol.longPollSec * 1000;
    const graceMs = pullPol.launchGraceSec * 1000;
    const t0 = 1_700_000_000_000;
    stagePullEnvelope(root, {
      schema: 1,
      id: RUN_ID,
      jobKey: 'pregate-light:2',
      attempt: 1,
      host: HOST,
      pr: 48508,
      head: HEAD,
      script: 'exit 0',
      timeoutMs: leaseMs,
      keepDays: pullPol.keepDays,
      issuedAt: new Date(t0).toISOString(),
    });

    expect(pollPullRun(root, RUN_ID, HEAD, HOST, t0 + graceMs, leaseMs, t0 + 1_000)).toEqual({
      kind: 'pending',
      why: 'pull-waiting-claim',
    });

    const claimed = claimPullEnvelope(root, HOST, t0 + 2_000);
    expect(claimed?.leaseUntilMs).toBe(t0 + 2_000 + leaseMs);

    expect(pollPullRun(root, RUN_ID, HEAD, HOST, t0 + graceMs, leaseMs, t0 + 2_000 + Math.floor(leaseMs / 2))).toEqual({
      kind: 'pending',
      why: 'pull-running',
      confirmed: true,
    });

    expect(pollPullRun(root, RUN_ID, HEAD, HOST, t0 + graceMs, leaseMs, t0 + 3_000 + leaseMs)).toEqual({
      kind: 'infra',
      reason: 'pull receipt timeout',
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('brain-relay accepts receipt upload even while draining and refuses conflicting re-uploads', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pull-drain-'));
  try {
    const stateRoot = join(root, 'hq');
    const seatState = join(root, 'seat');
    mkdirSync(stateRoot, { recursive: true });
    mkdirSync(seatState, { recursive: true });

    const store = liveDeskStore(stateRoot);
    const job = submit(store, loadJobKinds(), { kind: 'pregate-light', by: 'TEST', params: { pr: '48508', head: HEAD } }, Date.now()).job;
    store.write({ ...job, status: 'running', host: HOST, startedAt: new Date().toISOString() });
    recordPullHostPresence(stateRoot, HOST, Date.now(), 60_000);

    let sshCalls = 0;
    const runner: GateRemoteRunner = {
      local: (_, args) => ({ rc: 0, stdout: args[0] === 'cat-file' ? 'commit' : HEAD, stderr: '' }),
      ssh: () => { sshCalls++; return { rc: 255, stdout: '', stderr: 'no ssh' }; },
    };

    const staged = runJobOnce(stateRoot, job.key, Date.now, { expectedAttempt: 1, pregateBoundary: { runner, seatState } });
    expect(staged?.remoteRun?.transport).toBe('pull');
    expect(sshCalls).toBe(0);

    let isDraining = true;
    const policy = { ...RELAY_OFF, enabled: true };
    const handlers = makePregatePullHandlers({
      stateRoot: () => stateRoot,
      peers: async () => [{ hostName: HOST, dnsName: `${HOST}.ts.net`, ips: [PEER], online: true }],
      hosts: () => [{ host: HOST, state: 'active', hq: false }],
      settle: (r, upload) => settlePullPregateJob(r, upload.jobKey, upload.attempt, {
        pregateBoundary: { runner, seatState, pull: true },
      })?.status,
    });
    const relay = makeBrainRelayHandler({
      draining: () => isDraining,
      policy: () => policy,
      admission: new RelayAdmission(policy),
      token: () => TOKEN,
      tailnetPeer: () => PEER,
      refOf: () => null,
      provider: () => { throw new Error('unused'); },
      endSession: () => 0,
      record: () => {},
      ...handlers,
    });

    // While draining, new envelope pulls are refused with 503 draining...
    const pullWhileDraining = await relay.handle(new Request(`http://100.64.0.1:7841${PREGATE_PULL_PATH}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ capsule: `pregate-pull-${HOST}`, host: HOST, waitMs: 50 }),
    }));
    expect(pullWhileDraining.status).toBe(503);

    // ...but in-flight receipt uploads are STILL accepted while draining so receipts are never lost.
    const stdout = [
      '__GATE_DESK_PREGATE_BEGIN__',
      JSON.stringify({ head: HEAD, steps: [{ name: 'diff-check', exit: 0 }, { name: 'focused', exit: 0 }, { name: 'changed-tsc', exit: 0 }] }),
      '__GATE_DESK_PREGATE_END__',
    ].join('\n');
    const stderr = '\n__GATE_REMOTE_RC=0\n';
    const upload = makePullReceiptUpload(
      { id: staged!.remoteRun!.id, jobKey: job.key, attempt: 1, host: HOST, head: HEAD },
      { rc: 0, ms: 420, stdout, stderr },
    );

    const upRes = await relay.handle(new Request(`http://100.64.0.1:7841${PREGATE_RECEIPT_PATH}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ capsule: `pregate-pull-${HOST}`, ...upload }),
    }));
    expect(upRes.status).toBe(200);
    expect(await upRes.json()).toEqual({ ok: true, already: false, collected: true, status: 'done' });
    expect(store.read(job.key)?.status).toBe('done');
    expect(sshCalls).toBe(0);

    // Conflicting upload for the same run id is refused with 409 receipt-conflict.
    const conflictUpload = makePullReceiptUpload(
      { id: staged!.remoteRun!.id, jobKey: job.key, attempt: 1, host: HOST, head: HEAD },
      { rc: 1, ms: 420, stdout: 'different', stderr: '' },
    );
    const conflictRes = acceptPullReceipt(stateRoot, conflictUpload);
    expect(conflictRes).toEqual({ ok: false, code: 'receipt-conflict', status: 409, detail: 'different receipt already stored for this run id' });

    // Policy knobs are read from graphs/policies/pregate-light.yaml.
    const pullPol = loadPregatePullPolicy();
    expect(pullPol.longPollSec).toBe(25);
    expect(pullPol.presenceSec).toBe(90);
    expect(existsSync(join(stateRoot, 'gate-desk', 'pull', 'receipts', `${staged!.remoteRun!.id}.json`))).toBe(true);
    isDraining = false;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('uploaded result survives host interruption and a late result cannot cross the attempt fence', () => {
  const root = mkdtempSync(join(tmpdir(), 'pull-interrupt-'));
  try {
    const store = liveDeskStore(root);
    const runner: GateRemoteRunner = { local: () => ({ rc: 0, stdout: '', stderr: '' }), ssh: () => { throw new Error('host unavailable'); } };
    const mk = (pr: string, id: string) => {
      const job = submit(store, loadJobKinds(), { kind: 'pregate-light', by: 'test', params: { pr, head: HEAD } }, 0).job;
      store.write({ ...job, status: 'running', host: HOST, remoteRun: { id, transport: 'pull', delta: null } });
      const stdout = '__GATE_DESK_PREGATE_BEGIN__\n' + JSON.stringify({ head: HEAD, steps: [{ name: 'diff-check', exit: 0 }, { name: 'focused', exit: 0 }, { name: 'changed-tsc', exit: 0 }] }) + '\n__GATE_DESK_PREGATE_END__\n';
      const upload = makePullReceiptUpload({ id, jobKey: job.key, attempt: 1, host: HOST, head: HEAD }, { rc: 0, ms: 1, stdout, stderr: '\n__GATE_REMOTE_RC=0\n' });
      return { job, upload };
    };
    const first = mk('1001', 'a'.repeat(32));
    expect(acceptPullReceipt(root, first.upload).ok).toBe(true);
    expect(acceptPullReceipt(root, first.upload)).toEqual({ ok: true, already: true, collected: true });
    interruptSpotJobs(root, HOST, 1000);
    interruptSpotJobs(root, HOST, 1000);
    expect([store.read(first.job.key)?.status, store.read(first.job.key)?.attempt]).toEqual(['running', 1]);
    const settled = settlePullPregateJob(root, first.job.key, 1, { pregateBoundary: { seatState: join(root, 'seat'), runner, pull: true } });
    expect([settled?.status, settled?.result?.rc]).toEqual(['done', 0]);
    const late = mk('1002', 'b'.repeat(32));
    interruptSpotJobs(root, HOST, 2000);
    expect([store.read(late.job.key)?.status, store.read(late.job.key)?.attempt]).toEqual(['queued', 2]);
    expect(acceptPullReceipt(root, late.upload).ok).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
