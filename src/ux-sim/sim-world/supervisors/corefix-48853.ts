import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds, runJobOnce, settlePullPregateJob } from '../../../kit/gate-desk/live.js';
import { claimPullEnvelope, executeDetachedEnvelopeLocally, isPullHostActive, makePullReceiptUpload, pullAndExecutePregateOnce, stagePullEnvelope, verifyPullReceiptUpload } from '../../../kit/gate-desk/pull.js';
import { RelayAdmission } from '../../../llm/brain-relay/admission.js';
import { RELAY_OFF } from '../../../llm/brain-relay/policy.js';
import { makePregatePullHandlers } from '../../../llm/brain-relay/pregate-pull.js';
import { makeBrainRelayHandler } from '../../../llm/brain-relay/server.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48853',
  title: 'Pull pregate head contract',
  async run(ctx) {
    const failures: string[] = [];
    for (const head of ['abcdef1', 'ABCDEF1234567890ABCDEF1234567890ABCDEF12']) {
      const upload = makePullReceiptUpload({ id: '2'.repeat(32), jobKey: 'pregate-light:1', attempt: 1, host: 'spot-test', head }, { rc: 0, ms: 1, stdout: '', stderr: '' });
      const verified = verifyPullReceiptUpload(upload);
      if (!verified.ok) failures.push(`receipt head ${head}: expected accepted, observed ${verified.code}`);
    }
    const lockRoot = join(ctx.universeRoot, 'lock-contention');
    const lock = join(lockRoot, 'gate-desk/pull/.locks/claim-spot-lock.lock');
    const ready = join(lockRoot, 'ready');
    const released = join(lockRoot, 'released');
    mkdirSync(join(lockRoot, 'gate-desk/pull/.locks'), { recursive: true });
    const holder = Bun.spawn(['bun', '-e', `const fs = require('node:fs'); fs.mkdirSync(${JSON.stringify(lock)}); fs.writeFileSync(${JSON.stringify(ready)}, ''); setTimeout(() => { fs.writeFileSync(${JSON.stringify(released)}, ''); fs.rmSync(${JSON.stringify(lock)}, {recursive:true}); }, 6200);`], { stdout: 'ignore', stderr: 'ignore' });
    const readyDeadline = Date.now() + 5000;
    while (!existsSync(ready) && Date.now() < readyDeadline) await Bun.sleep(10);
    stagePullEnvelope(lockRoot, { schema: 1, id: '1'.repeat(32), jobKey: 'pregate-light:1', attempt: 1, host: 'spot-lock', pr: 1, head: 'a'.repeat(40), script: 'exit 0', timeoutMs: 10000, keepDays: 1, issuedAt: new Date().toISOString() });
    const claimed = claimPullEnvelope(lockRoot, 'spot-lock', Date.now());
    const releasedBeforeClaim = existsSync(released);
    await holder.exited;
    if (!claimed || !releasedBeforeClaim) failures.push(`lock: expected one claim after holder released, observed claim=${Boolean(claimed)} released=${releasedBeforeClaim}`);
    for (const [index, head] of ['abcdef1', 'ABCDEF1234567890ABCDEF1234567890ABCDEF12', 'a'.repeat(40), 'b'.repeat(40)].entries()) {
      const root = join(ctx.universeRoot, `head-${index}`);
      const stateRoot = join(root, 'hq');
      const seatState = join(root, 'seat');
      const worker = join(root, 'worker');
      for (const path of [stateRoot, seatState, worker]) mkdirSync(path, { recursive: true });
      const host = `spot-head-${index}`;
      let sshCalls = 0;
      const runner = {
        local: (_: string, args: string[]) => ({ rc: 0, stdout: args[0] === 'cat-file' ? 'commit' : (head.toLowerCase() + '0'.repeat(40)).slice(0, 40), stderr: '' }),
        ssh: () => { sshCalls++; return { rc: 255, stdout: '', stderr: 'unexpected ssh', error: 'ssh-forbidden' }; },
      };
      const policy = { ...RELAY_OFF, enabled: true };
      const handlers = makePregatePullHandlers({
        stateRoot: () => stateRoot,
        peers: async () => [{ hostName: host, dnsName: `${host}.ts.net`, ips: ['100.64.0.42'], online: true }],
        hosts: () => [{ host, state: 'active', hq: false }],
        settle: (root, upload) => settlePullPregateJob(root, upload.jobKey, upload.attempt, { pregateBoundary: { runner, seatState, pull: true } })?.status,
      });
      const relay = makeBrainRelayHandler({
        policy: () => policy, admission: new RelayAdmission(policy), token: () => 'token',
        tailnetPeer: () => '100.64.0.42', refOf: () => null,
        provider: () => { throw new Error('unused'); }, endSession: () => 0, record: () => {}, ...handlers,
      });
      let dropped = false;
      let executions = 0;
      const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
        const req = input instanceof Request ? input : new Request(String(input), init);
        const res = await relay.handle(req);
        if (index === 2 && new URL(req.url).pathname.endsWith('/receipt') && !dropped) { dropped = true; throw new Error('receipt ACK lost'); }
        return res;
      }) as typeof fetch;
      const store = liveDeskStore(stateRoot);
      const job = submit(store, loadJobKinds(), { kind: 'pregate-light', by: 'SIM', params: { pr: '48508', head } }, Date.now()).job;
      store.write({ ...job, status: 'running', host, startedAt: new Date().toISOString() });
      const workerOpts = {
        relayUrl: 'http://100.64.0.1:7841', token: 'token', host, waitMs: 3000, stateDir: worker, fetch: fetchFn,
        execute: async (env: Parameters<typeof executeDetachedEnvelopeLocally>[0], opts: Parameters<typeof executeDetachedEnvelopeLocally>[1]) => { executions++; const result = await executeDetachedEnvelopeLocally({ ...env, script: [
          "echo '__GATE_DESK_PREGATE_BEGIN__'",
          `echo '${JSON.stringify({ head, steps: [{ name: 'diff-check', exit: 0 }, { name: 'focused', exit: 0 }, { name: 'changed-tsc', exit: 0 }] })}'`,
          "echo '__GATE_DESK_PREGATE_END__'", "printf '\\n__GATE_REMOTE_RC=0\\n' >&2",
        ].join('\n') }, { ...opts, pollIntervalMs: 15 });
          if (index === 3) {
            const tick = runJobOnce(stateRoot, job.key, () => Date.parse(env.claimedAt!) + Math.max(1000, env.timeoutMs) + 1, { expectedAttempt: 1, pregateBoundary: { runner, seatState } });
            if (tick?.status !== 'running') failures.push(`upload grace: expected running before receipt upload, observed ${tick?.status} ${tick?.result?.why}`);
          }
          return result; },
      };
      const task = pullAndExecutePregateOnce(workerOpts);
      const deadline = Date.now() + 2000;
      while (!isPullHostActive(stateRoot, host, Date.now()) && Date.now() < deadline) await Bun.sleep(10);
      runJobOnce(stateRoot, job.key, Date.now, { expectedAttempt: 1, pregateBoundary: { runner, seatState } });
      let observed: string;
      try { const result = await task; observed = `${result.status}/${store.read(job.key)?.status}/ssh=${sshCalls}${store.read(job.key)?.status === 'failed' ? ` why=${store.read(job.key)?.result?.why}` : ''}`; }
      catch (error) {
        if (index === 2) {
          try { const retry = await pullAndExecutePregateOnce(workerOpts); observed = `${retry.status}/${store.read(job.key)?.status}/ssh=${sshCalls}`; }
          catch (retryError) { observed = `${String(retryError)}/${store.read(job.key)?.status}/ssh=${sshCalls}`; }
        } else observed = `${String(error)}/${store.read(job.key)?.status}/ssh=${sshCalls}`;
      }
      if (index === 2 && executions !== 1) failures.push(`ACK retry: expected exactly one execution, observed ${executions}`);
      const expected = 'completed/done/ssh=0';
      if (observed !== expected) failures.push(`head ${head}: expected ${expected}, observed ${observed}`);
    }
    return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
  },
}];
