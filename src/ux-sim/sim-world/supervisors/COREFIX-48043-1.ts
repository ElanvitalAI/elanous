import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { FALLBACK_HQ_GATE_POLICY } from '../../../kit/hq-query-gate/index.js';
import { createWorkerRunner } from '../../../kit/hq-query-gate/worker-client.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48043-1',
  title: 'Queued work-next fails immediately when the running walk times out',
  async run(ctx) {
    const file = join(ctx.universeRoot, 'slow-worker.cjs');
    writeFileSync(
      file,
      `const { parentPort } = require('node:worker_threads');
let chain = Promise.resolve();
const cancelled = new Set();
let dropped = 0;
let ran = 0;
let queuedRan = 0;
parentPort.on('message', m => {
  if (m.op === 'cancel') {
    cancelled.add(m.id);
    return;
  }
  if (m.op === 'stats') {
    parentPort.postMessage({ id: m.id, ok: true, stats: { dropped, ran, queuedRan } });
    return;
  }
  chain = chain.then(() => new Promise(resolve => {
    if (cancelled.delete(m.id) || (m.deadline !== undefined && Date.now() > m.deadline)) {
      dropped++;
      parentPort.postMessage({ id: m.id, ok: false, error: 'dropped' });
      resolve();
      return;
    }
    parentPort.postMessage({ id: m.id, started: true });
    ran++;
    if (m.q.seat === 'HAND-11') queuedRan++;
    setTimeout(() => {
      parentPort.postMessage({
        id: m.id,
        ok: true,
        answer: { kind: 'answered', code: 0, stdout: 'ok', stderr: '', ageMs: 0, source: 'cache' },
      });
      resolve();
    }, m.q.seat === 'HAND-10' ? 350 : 0);
  }));
});`,
    );
    const events: string[] = [];
    const runner = createWorkerRunner(() => FALLBACK_HQ_GATE_POLICY, {
      url: pathToFileURL(file),
      log: (event) => events.push(event),
    });
    try {
      // Warm up the worker thread so thread startup does not skew the first timeout.
      const warm = await runner.run({ query: 'work-next', seat: 'HAND-WARM', json: true }, 1000);
      if (warm.kind !== 'answered' || warm.stdout !== 'ok') {
        return simWorldFailure(`warmup failed: ${JSON.stringify(warm)}`);
      }

      const t0 = Date.now();
      const firstPromise = runner.run({ query: 'work-next', seat: 'HAND-10', json: true }, 150)
        .then(() => 'answered', (e: unknown) => (e instanceof Error ? e.message : String(e)));

      // Queue the second work-next while the first walk is actively running;
      // its deadline (2000ms) is still valid when HAND-10 finishes at ~350ms.
      await new Promise((resolve) => setTimeout(resolve, 40));
      const secondPromise = runner.run({ query: 'work-next', seat: 'HAND-11', json: true }, 2000)
        .then(() => ({ msg: 'answered', at: Date.now() - t0 }), (e: unknown) => ({ msg: e instanceof Error ? e.message : String(e), at: Date.now() - t0 }));

      const [first, second] = await Promise.all([firstPromise, secondPromise]);
      ctx.recorder.event('concurrent-walk-timeout', { first, second, events });

      if (!first.includes('no answer')) {
        return simWorldFailure(`expected first request to time out; got ${first}`);
      }
      if (!second.msg.includes('walk busy') || second.at >= 450) {
        return simWorldFailure(`expected queued second work-next to fail immediately with walk busy (<450ms); got ${JSON.stringify(second)} events=${events.join(',')}`);
      }
      if (events.filter((e) => e === 'walk-timeout').length !== 1 || events.filter((e) => e === 'walk-busy').length !== 1) {
        return simWorldFailure(`expected 1 walk-timeout and 1 walk-busy; events=${events.join(',')}`);
      }

      await new Promise((resolve) => setTimeout(resolve, 300));
      const recovered = await runner.run({ query: 'work-next', seat: 'HAND-NORMAL', json: true }, 500);
      if (recovered.kind !== 'answered' || recovered.stdout !== 'ok') {
        return simWorldFailure(`lane failed to recover: ${JSON.stringify(recovered)}`);
      }
      const stats = await runner.stats();
      ctx.recorder.event('worker-stats', { stats });
      if (stats?.queuedRan !== 0 || stats?.dropped !== 1 || stats?.ran !== 3) {
        return simWorldFailure(`expected rejected queued walk not to execute (dropped=1, ran=3, queuedRan=0); got ${JSON.stringify(stats)}`);
      }
      return { ok: true };
    } finally {
      runner.close();
    }
  },
}];
