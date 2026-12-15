import { loadFleetBatchPolicy, runFleetBatch, type BatchFleet, type BatchGoal, type RunFleetBatchInput } from '../../../worker/fleet-batch.js';
import { createRemoteBatchFleet, liveBatchRemote, runRemoteFleetCapsule } from '../../../worker/fleet-batch-remote.js';
import { childResultPr } from '../../../worker/fleet-decompose-outcomes.js';
import { loadRemoteUniversePolicy } from '../../../worker/remote-universe.js';
import type { FleetCollect, FleetSpawnRequest } from '../../../worker/fleet.js';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

// CHILD-HARNESS-BATCH-REMOTE-SPAWN-4 · -6 — the placed batch through the production SSH adapter (liveBatchRemote): only the ssh
// binary is faked. A probe answers its exit code · a run reads its goal line from stdin and prints the worker's batch receipt.
type SshReply = { readonly code: number; readonly stdout?: string };
const remoteResult = 'CHILD_RESULT CELL-4 pr=41 head=abcdef012345';
const workerReceipt = (goal: { readonly id?: string; readonly goal: string }, summary: string): string => JSON.stringify({
  plan: { kind: 'child-harness' },
  envelopes: [{ id: goal.id, goal: goal.goal, lane: `lane:${goal.id}`, workerId: 'remote-child', state: 'done', summary, outputPr: 'example/project#41', left: [] }],
});

function sshDevice(plan: (host: string, kind: 'probe' | 'run', goal: { readonly id?: string; readonly goal: string } | null) => SshReply, calls: string[]) {
  return (argv: readonly string[]): ChildProcessWithoutNullStreams => {
    const host = argv[argv.length - 2]!;
    const kind = argv[argv.length - 1]!.includes('command -v') ? 'probe' : 'run';
    calls.push(`${kind}:${host}`);
    const out = new PassThrough();
    const err = new PassThrough();
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: out, stderr: err, kill: () => true }) as
      unknown as ChildProcessWithoutNullStreams;
    const reply = (goal: { readonly id?: string; readonly goal: string } | null): void => {
      const { code, stdout = '' } = plan(host, kind, goal);
      let open = 2;
      const ended = (): void => { if (--open === 0) child.emit('close', code, null); };
      out.once('end', ended);
      err.once('end', ended);
      const bytes = Buffer.from(stdout);
      // The first chunk ends inside a multi-byte character: the HQ artifact must still be byte-exact.
      const split = bytes.indexOf(0xc3) + 1;
      if (split > 0) out.write(bytes.subarray(0, split));
      out.end(bytes.subarray(Math.max(split, 0)));
      err.end();
    };
    if (kind === 'probe') setTimeout(() => reply(null), 0);
    else child.stdin.once('data', (line: Buffer) => {
      const [goal] = JSON.parse(line.toString().split('\n', 1)[0]!) as Array<{ readonly id?: string; readonly goal: string }>;
      setTimeout(() => reply(goal!), 0);
    });
    return child;
  };
}

/** One goal placed from the HQ through liveBatchRemote · the claim, the lease waits and the receipt are observed. */
async function placedRun(ctx: SimWorldScenarioContext, eligible: readonly string[], plan: Parameters<typeof sshDevice>[0]) {
  const calls: string[] = [];
  const waits: number[] = [];
  const goal: BatchGoal = { id: 'CELL-4', cellId: 'CELL-4', goal: 'Build feature' };
  const result = await runFleetBatch({
    goals: [goal], kind: 'child-harness', policy: loadFleetBatchPolicy(),
    host: { hostname: 'hq', totalRamMb: 4096, freeRamMb: 0, cpus: 4, load1: 4 }, hqHost: 'hq', hqIdentity: 'hq',
    byHost: { hq: { idle: 9, working: 0 }, 'worker-a': { idle: 3, working: 0 }, 'worker-b': { idle: 2, working: 0 } },
    eligibleRemoteHosts: eligible,
    sleep: async (ms) => { waits.push(ms); },
    fleet: {
      async spawn() { throw new Error('HQ must never spawn'); },
      async collect() { throw new Error('HQ must never collect'); },
      async stop() { throw new Error('HQ must never stop a local child'); },
    },
    cellDoor: { claim({ cellId }) { calls.push(`claim:${cellId}`); return { ok: true }; }, bind() {}, release({ cellId }) { calls.push(`release:${cellId}`); } },
    remote: liveBatchRemote('https://example.invalid/fleet/repo.git', loadFleetBatchPolicy().goalTimeoutMin * 60_000,
      { exec: sshDevice(plan, calls), artifactRoot: join(ctx.universeRoot, 'fleet-result-artifacts') }),
  });
  return { calls, waits, envelope: result.envelopes[0]! };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHILD-HARNESS-BATCH-REMOTE-SPAWN',
  title: 'The placed batch forwards its capsule and stop to the selected SSH host',
  async run(ctx) {
    const events: string[] = [];
    const record = (event: string) => {
      events.push(event);
      ctx.recorder.event('fleet.remote-capsule', { event });
    };
    const localFleet: BatchFleet = {
      async spawn() { throw new Error('Unexpected local spawn'); },
      async collect() { throw new Error('Unexpected local collect'); },
      async stop() { throw new Error('Unexpected local stop'); },
    };
    const abort = new AbortController();
    const sha = '0123456789abcdef0123456789abcdef01234567';
    const result = await runFleetBatch({
      goals: [{ goal: "build 'feature'", cellId: 'CELL-1', pr: 123 }, { goal: 'wait to stop', cellId: 'CELL-2' }],
      kind: 'child-harness', fleet: localFleet, signal: abort.signal,
      sleep: () => new Promise((resolve) => setTimeout(resolve, 0)),
      remoteFleet: (host) => createRemoteBatchFleet(host, {
        timeoutMs: 1000, log: () => {},
        captureUniverse: async () => ({ patch: null, stamp: {
          kind: 'sim', headSha: sha, baseSha: sha, configDirId: 'scene', stateRootName: 'scene', patchHash: null, patchBytes: 0,
        } }),
        async ssh(target, command, stdin, opts) {
          if (target !== 'worker-b' || !command.includes('launcher') || !opts.controlStdin
            || !stdin?.includes(sha) || !stdin.includes('ELANOUS_REMOTE_UNIVERSE=sim')) throw new Error('Wrong SSH destination or universe');
          const first = stdin.includes('"repairPr":123') && stdin.includes('"goalId":"g1"') && stdin.includes('feature');
          if (first) record(`spawn:${target}:CELL-1`);
          else {
            if (!stdin.includes('wait to stop')) throw new Error('Missing goal in the SSH launch');
            record(`spawn:${target}:CELL-2`);
            abort.abort('operator stop');
            const signal = opts.signal!;
            await new Promise<void>((resolve) => {
              if (signal.aborted) resolve();
              else signal.addEventListener('abort', () => resolve(), { once: true });
            });
            record(`stop:${target}:${signal.reason}`);
          }
          const completion: FleetCollect = {
            workerId: 'synthetic-capsule', final: true, state: first ? 'done' : 'failed', tail: null,
            result: first ? { ok: true, summary: 'completed', outputPr: '#123' } : { ok: false, summary: 'stopped' },
            cleanup: { salvaged: [], removed: [], left: [] },
          };
          record(`complete:${target}:${completion.state}`);
          return { code: 0, stdout: JSON.stringify({ reply: JSON.stringify(completion) }), stderr: '' };
        },
      }),
      host: { hostname: 'hq', totalRamMb: 32768, freeRamMb: 32768, cpus: 8 }, hqHost: 'hq', hqIdentity: 'hq',
      byHost: { 'worker-a': { idle: 1, working: 0 }, 'worker-b': { idle: 2, working: 0 } },
      llmSlots: 1,
      policy: { capsuleRssMb: 450, testPeakMb: 3100, osReserveMb: 4096, cpuPerCapsule: 1, pollMs: 1, goalTimeoutMin: 90, refuseLocalOnHq: true },
      cellDoor: {
        claim(req) { record(`claim:${req.cellId}`); return { ok: true }; },
        bind() {},
        release(req) { record(`release:${req.cellId}`); },
      },
    });
    const expected = ['claim:CELL-1', 'spawn:worker-b:CELL-1', 'complete:worker-b:done', 'release:CELL-1',
      'claim:CELL-2', 'spawn:worker-b:CELL-2', 'stop:worker-b:operator stop', 'complete:worker-b:failed', 'release:CELL-2'];
    if (JSON.stringify(events) !== JSON.stringify(expected) || result.envelopes[0]?.outputPr !== '#123'
      || result.envelopes[0]?.state !== 'done' || result.envelopes[1]?.state !== 'stopped') {
      return { ok: false, reason: 'Selected host did not confirm completion and stop in claim order', diff: JSON.stringify({ events, envelopes: result.envelopes }) };
    }
    // FLEET-BATCH-CHILD-START-FAIL-1: minih batch initial 4/4 child-start failures vs retry (0 start failures) vs post-start failure.
    const policy = { capsuleRssMb: 450, testPeakMb: 3100, osReserveMb: 4096, cpuPerCapsule: 1, pollMs: 1, goalTimeoutMin: 90, refuseLocalOnHq: true };
    const hqHost = { hostname: 'hq', totalRamMb: 32768, freeRamMb: 32768, cpus: 8 };
    const runAttempt = async (attempt: 'initial' | 'retry' | 'child-failed-after-start') => {
      const startedGoals: string[] = [];
      let startFailures = 0;
      const batch = await runFleetBatch({
        goals: ['retry-1', 'retry-2', 'retry-3', 'retry-4'].map((goal) => ({ goal })), kind: 'child-harness', fleet: localFleet,
        sleep: () => new Promise((r) => setTimeout(r, 0)), host: hqHost, hqHost: 'hq', hqIdentity: 'hq', byHost: { 'worker-c': { idle: 4, working: 0 } }, llmSlots: 4, policy,
        remoteFleet: (host) => createRemoteBatchFleet(host, {
          timeoutMs: 1000, log: () => {},
          captureUniverse: async () => ({ patch: null, stamp: { kind: 'sim', headSha: sha, baseSha: sha, configDirId: 'scene', stateRootName: 'scene', patchHash: null, patchBytes: 0 } }),
          async ssh(target, command, stdin, opts) {
            const payload = /'fleet' 'run-capsule' '([^']+)'/.exec(stdin ?? '')?.[1];
            const req = payload ? (JSON.parse(payload) as FleetSpawnRequest) : null;
            if (target !== 'worker-c' || !command.includes('launcher') || !opts.controlStdin || !stdin?.includes(sha) || !req?.goal || req.target !== 'child-harness') throw new Error('Wrong capsule envelope');
            const worker: BatchFleet = {
              async spawn(r) {
                const g = r.goal ?? '';
                if (!g) return { ok: false, refused: 'missing goal', selection: null };
                if (attempt === 'initial') { startFailures++; return { ok: false, refused: 'synthetic child start failure', selection: null }; }
                startedGoals.push(g); return { ok: true, workerId: g, driver: 'child-harness', selection: null };
              },
              async collect(id) {
                const failed = attempt === 'child-failed-after-start' && id === 'retry-1';
                return { workerId: id, final: true, state: failed ? 'failed' : 'done', tail: null, result: { ok: !failed, summary: failed ? 'child failed after start' : 'completed' }, cleanup: { salvaged: [], removed: [], left: [] } };
              },
              async stop() { throw new Error('Unexpected stop'); },
            };
            try { return { code: 0, stdout: JSON.stringify({ reply: JSON.stringify(await runRemoteFleetCapsule(req, worker, new PassThrough(), { host: { ...hqHost, hostname: 'worker-c' }, policy })) }), stderr: '' }; }
            catch (error) { return { code: 1, stdout: '', stderr: error instanceof Error ? error.message : String(error) }; }
          },
        }),
      });
      const states = batch.envelopes.map((e) => e.state);
      const receipt = { attempt, started: startedGoals.length, failures: states.filter((s) => s !== 'done').length, startFailures, states, startedGoals: startedGoals.sort() };
      ctx.recorder.event('fleet.batch-child-start', receipt);
      return receipt;
    };
    const attempts = [await runAttempt('initial'), await runAttempt('retry'), await runAttempt('child-failed-after-start')];
    if (attempts[0]!.startFailures !== 4 || attempts[0]!.failures !== 4 || attempts[1]!.startFailures !== 0 || attempts[1]!.failures !== 0
      || attempts[1]!.started !== 4 || attempts[2]!.startFailures !== 0 || attempts[2]!.failures !== 1) {
      return { ok: false, reason: 'batch retry did not start every child', diff: JSON.stringify(attempts) };
    }
    return { ok: true };
  },
}, {
  id: 'CHILD-HARNESS-BATCH-REMOTE-SPAWN-3',
  title: 'Skip an unreachable worker and redispatch once after lease expiry',
  async run(ctx) {
    const actions: string[] = [];
    let now = 0;
    const record = (action: string, detail: string) => {
      actions.push(`${action}:${detail}@${now}`);
      ctx.recorder.event('fleet.device', { action, detail, now });
    };
    const fleet: RunFleetBatchInput['fleet'] = {
      async spawn() { throw new Error('HQ must never spawn'); },
      async collect() { throw new Error('HQ must never collect'); },
      async stop() { throw new Error('HQ must never stop a local child'); },
    };
    const result = await runFleetBatch({
      goals: [{ goal: 'Build feature', cellId: 'CELL-1' }], kind: 'child-harness', fleet,
      host: { hostname: 'hq', totalRamMb: 4096, freeRamMb: 0, cpus: 4, load1: 4 }, hqHost: 'hq', hqIdentity: 'hq',
      byHost: {
        hq: { idle: 9, working: 0 }, 'untagged-worker': { idle: 8, working: 0 },
        'worker-a': { idle: 3, working: 0 }, 'worker-b': { idle: 2, working: 0 },
        'worker-c': { idle: 1, working: 0 },
      },
      eligibleRemoteHosts: ['worker-a', 'worker-b', 'worker-c'],
      policy: loadFleetBatchPolicy(),
      sleep: async ms => { now += ms; record('expire', 'worker-b'); },
      cellDoor: {
        claim({ cellId }) { record('claim', cellId); return { ok: true }; },
        bind() {},
        release({ cellId }) { record('release', cellId); },
      },
      remote: {
        leaseMs: 90,
        async ready(host) {
          record('probe', host);
          return host !== 'worker-a';
        },
        async run(host, goal) {
          record('spawn', host);
          if (host === 'worker-b') {
            record('host-lost', host);
            return { state: 'lost', detail: 'Worker disconnected during execution' };
          }
          record('collect', host);
          return { state: 'finished', envelope: {
            id: 'g1', goal: goal.goal, lane: 'lane:g1', workerId: 'child-1', state: 'done', summary: 'Completed', left: [],
          } };
        },
      },
    });
    ctx.recorder.event('fleet.batch', { placement: result.plan.placement, envelopes: result.envelopes });
    const expected = ['claim:CELL-1@0', 'probe:worker-a@0', 'probe:worker-b@0', 'spawn:worker-b@0', 'host-lost:worker-b@0',
      'expire:worker-b@90', 'probe:worker-c@90', 'spawn:worker-c@90', 'collect:worker-c@90', 'release:CELL-1@90'];
    if (result.envelopes[0]?.state !== 'done' || JSON.stringify(actions) !== JSON.stringify(expected)) {
      return { ok: false, reason: 'Unexpected placed batch event sequence', diff: JSON.stringify({ expected, actions, envelopes: result.envelopes }) };
    }
    return { ok: true };
  },
}, {
  id: 'CHILD-HARNESS-BATCH-REMOTE-SPAWN-4',
  title: 'The production SSH adapter returns a remote CHILD_RESULT, skips an unreachable worker, redispatches after lease expiry and spills an oversized receipt',
  async run(ctx) {
    const inline = loadRemoteUniversePolicy().batchResult.inlineMaxMb * 1024 * 1024;
    let oversized = '';
    const cases = {
      'child-result': await placedRun(ctx, ['worker-a', 'worker-b'], (_h, kind, goal) =>
        kind === 'probe' ? { code: 0 } : { code: 0, stdout: workerReceipt(goal!, `built\n${remoteResult}`) }),
      unreachable: await placedRun(ctx, ['worker-a', 'worker-b'], (host, kind, goal) =>
        kind === 'probe' ? { code: host === 'worker-a' ? 255 : 0 } : { code: 0, stdout: workerReceipt(goal!, `built\n${remoteResult}`) }),
      'lease-expiry': await placedRun(ctx, ['worker-a', 'worker-b'], (host, kind, goal) =>
        kind === 'probe' ? { code: 0 } : host === 'worker-a' ? { code: 255 } : { code: 0, stdout: workerReceipt(goal!, `built\n${remoteResult}`) }),
      artifact: await placedRun(ctx, ['worker-a', 'worker-b'], (_h, kind, goal) => {
        if (kind === 'probe') return { code: 0 };
        oversized = workerReceipt(goal!, `${'x'.repeat(inline)}é\n${remoteResult}`);
        return { code: 0, stdout: oversized };
      }),
    };
    const observed = Object.entries(cases).map(([name, c]) => ({
      case: name, calls: c.calls, waits: c.waits, state: c.envelope.state, pr: childResultPr(c.envelope.summary, 'CELL-4'),
      outputPr: c.envelope.outputPr ?? null, artifact: c.envelope.artifactPath !== undefined,
    }));
    ctx.recorder.event('fleet.remote-batch-cases', { observed });
    const full = ['claim:CELL-4', 'probe:worker-a', 'run:worker-a', 'release:CELL-4'];
    const expected = [
      { case: 'child-result', calls: full, waits: [], state: 'done', pr: 41, outputPr: 'example/project#41', artifact: false },
      { case: 'unreachable', calls: ['claim:CELL-4', 'probe:worker-a', 'probe:worker-b', 'run:worker-b', 'release:CELL-4'], waits: [], state: 'done', pr: 41, outputPr: 'example/project#41', artifact: false },
      { case: 'lease-expiry', calls: ['claim:CELL-4', 'probe:worker-a', 'run:worker-a', 'probe:worker-b', 'run:worker-b', 'release:CELL-4'], waits: [90_000], state: 'done', pr: 41, outputPr: 'example/project#41', artifact: false },
      { case: 'artifact', calls: full, waits: [], state: 'done', pr: 41, outputPr: 'example/project#41', artifact: true },
    ];
    if (JSON.stringify(observed) !== JSON.stringify(expected)) {
      return { ok: false, reason: 'Placed batch cases diverged from the SSH adapter contract', diff: JSON.stringify({ expected, observed }) };
    }
    const saved = cases.artifact.envelope.artifactPath!;
    if (!readFileSync(saved).equals(Buffer.from(oversized)) || cases.artifact.envelope.summary.includes('xxxx')) {
      return { ok: false, reason: 'The oversized receipt was not kept whole outside the envelope', diff: cases.artifact.envelope.summary.slice(0, 300) };
    }
    return { ok: true };
  },
}, {
  id: 'CHILD-HARNESS-BATCH-REMOTE-SPAWN-6',
  title: 'A remote child output over 16 MiB arrives through HQ as a readable artifact path',
  async run(ctx) {
    const inline = loadRemoteUniversePolicy().batchResult.inlineMaxMb * 1024 * 1024;
    let stdout = '';
    const { calls, envelope } = await placedRun(ctx, ['worker-a'], (_h, kind, goal) => {
      if (kind === 'probe') return { code: 0 };
      stdout = workerReceipt(goal!, `${'é'.repeat(inline / 2)}x\n${remoteResult}`);
      return { code: 0, stdout };
    });
    const path = envelope.artifactPath ?? '';
    const root = join(ctx.universeRoot, 'fleet-result-artifacts');
    const receipt = path ? (JSON.parse(readFileSync(path, 'utf8')) as { envelopes: Array<{ summary: string }> }).envelopes[0]!.summary : '';
    const lines = envelope.summary.split('\n');
    const observed = {
      inlineLimit: inline, receiptBytes: Buffer.byteLength(stdout), calls, state: envelope.state, outputPr: envelope.outputPr ?? null,
      underRoot: path.startsWith(`${root}/result-`) && path.endsWith('/receipt.json'),
      modes: path ? [statSync(path).mode & 0o777, statSync(join(path, '..')).mode & 0o777] : [],
      byteExact: path !== '' && readFileSync(path).equals(Buffer.from(stdout)),
      receiptTail: receipt.slice(-remoteResult.length - 2),
      summary: [lines.length, lines[0] === `worker-a: remote receipt (${Buffer.byteLength(stdout)} bytes) exceeded the ${inline}-byte inline limit · artifact ${path}`, lines[1]],
    };
    ctx.recorder.event('fleet.remote-batch-artifact', observed);
    const expected = {
      inlineLimit: 16_777_216, receiptBytes: observed.receiptBytes, calls: ['claim:CELL-4', 'probe:worker-a', 'run:worker-a', 'release:CELL-4'],
      state: 'done', outputPr: 'example/project#41', underRoot: true, modes: [0o600, 0o700], byteExact: true,
      receiptTail: `x\n${remoteResult}`, summary: [2, true, remoteResult],
    };
    if (observed.receiptBytes <= 16_777_216 || JSON.stringify(observed) !== JSON.stringify(expected)) {
      return { ok: false, reason: 'HQ did not return a readable artifact with the whole remote result', diff: JSON.stringify({ expected, observed }) };
    }
    return { ok: true };
  },
}];
