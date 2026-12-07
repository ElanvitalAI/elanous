import { runFleetBatch, type BatchFleet } from '../../../worker/fleet-batch.js';
import { createRemoteBatchFleet } from '../../../worker/fleet-batch-remote.js';
import type { FleetCollect } from '../../../worker/fleet.js';
import type { SimWorldScenario } from '../types.js';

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
      host: { hostname: 'hq', totalRamMb: 32768, freeRamMb: 32768, cpus: 8 }, hqHost: 'hq',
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
    return { ok: true };
  },
}];
