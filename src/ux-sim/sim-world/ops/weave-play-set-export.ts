import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { handleWeavePlay } from '../../../nexus/api/weave-play-api.js';
import { runSimKit } from '../../simkit/run.js';
import { exportWeavePack, readWeavePack } from '../../simkit/weave-pack.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-PLAY-SET-EXPORT',
  title: 'Export and run a selected DSP supply-refill market assumption set',
  async run(ctx) {
    const { yaml, assumptions } = readWeavePack(join(import.meta.dir, '../../worlds/packs/graph/weave-play-set.yaml'));
    const root = join(ctx.universeRoot, 'refused');
    for (const [ask, prefix] of [
      [{ universe: 'live' }, 'universe-refused:'],
      [{ from: 'absent' }, 'unknown-node:'],
      [{ edges: { count: 65, seed: 1 } }, 'edge-count-over-cap:'],
    ] as const) {
      const response = await handleWeavePlay('POST', '/v1/graphs/dsp-supply-refill/play',
        new Request('data:,', { method: 'POST', body: JSON.stringify({ yaml, assumptions, ...ask }) }), { root });
      const { error } = await response.json();
      if (response.ok || !error?.startsWith(prefix) || /[\r\n]/u.test(error) || existsSync(root))
        return simWorldFailure(String(error), 'Expected a refusal before Play');
    }

    const selected = { name: 'empty-queue', trigger: { queue: 'ready' }, stubs: { 'supply-watermark': { result: { pin: 'PIN-42' } } } };
    const file = exportWeavePack(ctx.universeRoot, yaml, { ...assumptions, sets: [...assumptions.sets, selected] }, 'empty-queue');
    // Already inside the kernel's network sandbox. macOS refuses a second sandbox-exec.
    const { receipt } = await runSimKit({ ref: file, engine: 'graph', seeds: [ctx.seed],
      parent: join(ctx.universeRoot, 'replay'), isolate: 'inline' });
    const run = receipt.runs[0];
    if (!run?.ok) return simWorldFailure(run?.firstDiff ?? receipt.events.join(' '), 'Exported pack failed');
    const events = readFileSync(join(dirname(run.summaryPath), 'WEAVE-PLAY-SET/events.jsonl'), 'utf8');
    const play = events.trim().split('\n').map(line => JSON.parse(line)).find(row => row.kind === 'weave.play')?.data;
    ctx.recorder.event('weave.export', { play, verdict: receipt.verdict, metrics: run.metrics });
    const ok = receipt.verdict === 'green' && run.verdicts.graph === 'pass' && run.metrics.live === 0 && run.metrics.costUsd === 0
      && isDeepStrictEqual([play?.graphId, play?.set, play?.status, play?.outputs], [
        'dsp-supply-refill', 'empty-queue', 'done',
        [{ node: 'supply-refill', body: 'PIN-42', kind: 'message', contract: 'notify.channel@1',
          title: 'supply-refill · notify.channel@1' }],
      ]);
    return ok ? { ok: true } : simWorldFailure(events, 'Wrong exported replay');
  },
}];
