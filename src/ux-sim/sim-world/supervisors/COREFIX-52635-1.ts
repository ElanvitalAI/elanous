import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { writeHostFacts } from '../../../guardian-agent/hosts.js';
import { submit, type Job } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveDispatch, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { acceptPullReceipt, makePullReceiptUpload, stagePullEnvelope } from '../../../kit/gate-desk/pull.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

function runCase(
  root: string,
  name: string,
  host: string,
  transport: 'pull' | 'gateway',
  withReceipt: boolean,
  nowMs: number,
): { launched: string[]; polled: string[] } {
  const stateRoot = join(root, name);
  mkdirSync(stateRoot, { recursive: true });
  const kinds = loadJobKinds();
  const slots = kinds.kinds.get('pregate-light')!.slots;
  const store = liveDeskStore(stateRoot);

  const runId = (transport === 'pull' ? (withReceipt ? 'a' : 'b') : 'c').repeat(32);
  const head1 = '1'.repeat(40);
  const head2 = '2'.repeat(40);

  const first = submit(store, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: '5263501', head: head1 } }, nowMs).job;
  submit(store, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: '5263502', head: head2 } }, nowMs);

  const running: Job = {
    ...first,
    status: 'running',
    host,
    startedAt: new Date(nowMs).toISOString(),
    remoteRun: { id: runId, launchingUntilMs: nowMs + 60_000, transport, delta: null },
  };
  store.write(running);

  if (withReceipt) {
    const upload = makePullReceiptUpload(
      { id: runId, jobKey: first.key, attempt: first.attempt, host, head: head1 },
      { rc: 0, ms: 25, stdout: 'ok\n', stderr: '' },
    );
    const accepted = acceptPullReceipt(stateRoot, upload, { now: () => nowMs });
    assert.equal(accepted.ok, true, `acceptPullReceipt failed: ${JSON.stringify(accepted)}`);
  } else if (transport === 'pull') {
    stagePullEnvelope(stateRoot, {
      schema: 1,
      id: runId,
      jobKey: first.key,
      attempt: first.attempt,
      host,
      pr: 5263501,
      head: head1,
      script: 'true',
      timeoutMs: 60_000,
      keepDays: 1,
      issuedAt: new Date(nowMs).toISOString(),
    });
  }

  const polled: string[] = [];
  let nextPid = 70_000;
  const report = liveDispatch(stateRoot, nowMs, {
    room: (lane) => (lane === 'pregate' ? [{ host, free: slots, slotCap: slots, tscSlots: 1 }] : []),
    launch: (job) => {
      if (job.key === first.key) polled.push(job.key);
      return ++nextPid;
    },
  });

  return { launched: report.launched.map((l) => l.key), polled };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-52635-1',
  title: 'Pull and gateway checks whose receipt is already on HQ free their seat for same-pass replacement',
  async run(ctx) {
    const previous = process.env.RESOURCE_FACTS_LEDGER;
    const ledgerDir = mkdtempSync(join('/tmp', 'corefix-52635-1-'));
    const ledgerPath = process.env.RESOURCE_FACTS_LEDGER = resourceLedgerPath(ledgerDir);
    const nowMs = Date.now();
    try {
      const host = 'sim-pull-host';
      writeHost(
        { op: 'add', host, health: 'ready', addTags: ['role:gate', 'role:test'], by: 'GUARDIAN', reason: 'simulation' },
        { ledgerPath, now: new Date(nowMs) },
      );
      writeHostFacts([{ host, reachable: true, load1: 0, ncpu: 16, memAvailGb: 64, diskFreeMb: 60000 }], new Date(nowMs), ledgerPath);

      const pullEnded = runCase(ctx.universeRoot, 'pull-ended', host, 'pull', true, nowMs);
      const pullRunning = runCase(ctx.universeRoot, 'pull-running', host, 'pull', false, nowMs);
      const gatewayEnded = runCase(ctx.universeRoot, 'gateway-ended', host, 'gateway', true, nowMs);
      ctx.recorder.event('corefix.52635.1', { pullEnded, pullRunning, gatewayEnded });

      assert.equal(pullEnded.polled.length, 1, 'collector must be started for pull job with receipt on HQ');
      assert.equal(pullEnded.launched.length, 1, `expected same-pass replacement for ended pull job, got ${JSON.stringify(pullEnded)}`);
      assert.equal(pullRunning.launched.length, 0, `running pull job without receipt must keep its seat, got ${JSON.stringify(pullRunning)}`);
      assert.equal(gatewayEnded.launched.length, 1, `expected same-pass replacement for ended gateway job, got ${JSON.stringify(gatewayEnded)}`);
      return { ok: true };
    } finally {
      if (previous === undefined) delete process.env.RESOURCE_FACTS_LEDGER;
      else process.env.RESOURCE_FACTS_LEDGER = previous;
      rmSync(ledgerDir, { recursive: true, force: true });
    }
  },
}];
