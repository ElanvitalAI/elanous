import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { createTerminalInputSender } from '../../../../apps/pwa/src/components/terminal/terminal-input-sender';
import type { SimWorldScenario } from '../types.js';

interface ProofPack {
  readonly proof: {
    readonly keyCount: number;
    readonly roundTripMs: number;
    readonly maxElapsedMs: number;
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TERMINAL-KEYS-PIPELINED',
  title: 'Sixty typed keys arrive in order within one second at 100ms RTT',
  async run(ctx) {
    const pack = parse(readFileSync(
      new URL('../../worlds/packs/nexus/TERMINAL-KEYS-PIPELINED.yaml', import.meta.url), 'utf8',
    )) as ProofPack;
    const { keyCount, roundTripMs, maxElapsedMs } = pack.proof;
    assert.equal(keyCount, 60);
    assert.equal(roundTripMs, 100);
    assert.equal(maxElapsedMs, 1000);

    const typed = Array.from({ length: keyCount }, (_, index) => String.fromCharCode(97 + (index % 26)));
    const accepted: string[] = [];
    let completed = 0;
    let finish!: () => void;
    const allResponses = new Promise<void>(resolve => { finish = resolve; });
    const sender = createTerminalInputSender({
      send: async (_method, params) => {
        accepted.push(params.data);
        await Bun.sleep(roundTripMs);
        completed += 1;
        if (completed === keyCount) finish();
      },
      ready: Promise.resolve('session'),
      getSessionId: () => 'session',
      terminalId: 'terminal',
      getPeerId: () => 'peer',
      log: () => {},
    });

    try {
      await Bun.sleep(0);
      const startedAt = performance.now();
      for (const key of typed) sender.push(key);
      const timeout = Bun.sleep(maxElapsedMs).then(() => false);
      const completedInTime = await Promise.race([allResponses.then(() => true), timeout]);
      const elapsedMs = performance.now() - startedAt;
      ctx.recorder.event('terminal.keys.pipelined', {
        typed: typed.length,
        accepted: accepted.length,
        completed,
        elapsedMs: Math.round(elapsedMs),
        roundTripMs,
      });
      assert.equal(completedInTime, true, `all ${keyCount} responses must settle within ${maxElapsedMs}ms`);
      assert.deepEqual(accepted, typed, 'the receiver must observe every typed key in order');
      assert.equal(completed, keyCount, 'every typed key must receive a response');
      assert.ok(elapsedMs <= maxElapsedMs, `elapsed ${elapsedMs}ms exceeded ${maxElapsedMs}ms`);
      return { ok: true };
    } finally {
      sender.dispose();
    }
  },
}];
