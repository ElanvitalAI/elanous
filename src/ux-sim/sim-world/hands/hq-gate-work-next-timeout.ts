import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createWorkerRunner } from '../../../kit/hq-query-gate/worker-client.js';
import { FALLBACK_HQ_GATE_POLICY } from '../../../kit/hq-query-gate/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { measureLiveGate } from './hq-gate-work-next-live.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-GATE-WORK-NEXT-TIMEOUT', title: 'A timed-out walk cannot consume the next caller budget',
  async run(ctx) {
    const file = join(ctx.universeRoot, 'slow-worker.js');
    writeFileSync(file, `const { parentPort } = require('node:worker_threads'); parentPort.on('message', m => { parentPort.postMessage({id:m.id, started:true}); setTimeout(() => parentPort.postMessage({id:m.id,ok:true,answer:{kind:'answered',code:0,stdout:'ok',stderr:'',ageMs:0,source:'cache'}}), m.q.seat === 'HAND-10' ? 800 : 0); });`);
    const events: string[] = [];
    const runner = createWorkerRunner(() => FALLBACK_HQ_GATE_POLICY, { url: pathToFileURL(file), log: event => events.push(event) });
    const query = { query: 'work-next', seat: 'HAND-10', json: true } as const;
    try {
      const normalStart = Date.now();
      const normal = await runner.run({ ...query, seat: 'HAND-NORMAL' }, 500);
      const normalElapsed = Date.now() - normalStart;
      if (normal.kind !== 'answered' || normal.stdout !== 'ok' || normalElapsed >= 500 || events.length !== 0) return simWorldFailure(`normal lane failed: ${JSON.stringify(normal)} elapsed=${normalElapsed} events=${events}`);
      const first = await runner.run(query, 150).then(() => 'answered', e => String(e.message));
      const start = Date.now();
      const second = await runner.run(query, 500).then(() => 'answered', e => String(e.message));
      const elapsed = Date.now() - start;
      ctx.recorder.event('walk-busy', { first, second, elapsed });
      if (!first.includes('no answer') || !second.includes('walk busy') || elapsed >= 300 || events.filter(e => e === 'walk-timeout').length !== 1 || events.filter(e => e === 'walk-busy').length !== 1) return simWorldFailure(`expected one timeout event then prompt busy; observed first=${first} second=${second} elapsed=${elapsed} events=${events}`);
      await new Promise(resolve => setTimeout(resolve, 850));
      const recovered = await runner.run({ ...query, seat: 'HAND-NORMAL' }, 500);
      if (recovered.kind !== 'answered' || recovered.stdout !== 'ok') return simWorldFailure(`lane failed to recover: ${JSON.stringify(recovered)}`);
      const liveFailure = await measureLiveGate(ctx.universeRoot);
      if (liveFailure) return simWorldFailure(liveFailure);
      return { ok: true };
    } finally { runner.close(); }
  },
}];
