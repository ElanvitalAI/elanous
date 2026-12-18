import { deepStrictEqual, equal } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { refillHome, runSupplyRefill } from '../../../kit/supply-refill/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIGNAL-UNKNOWN-IS-ALARM-1',
  title: 'DSP alarms on prolonged loss of the supply signal',
  async run(ctx) {
    const start = Date.parse('2026-12-18T00:00:00Z');
    const tick = async (name: string, elapsed: number, status: string, idle: number | null, alarm?: string) => {
      const root = join(ctx.universeRoot, name);
      const { result, line } = await runSupplyRefill(root, {
        now: () => new Date(start + elapsed), boards: () => [], openPrs: () => [],
        hotFiles: () => [], git: () => '', setCellBody: () => { throw new Error('unexpected pin'); },
      });
      const latest = JSON.parse(readFileSync(join(refillHome(root), 'latest.json'), 'utf8'));
      ctx.recorder.event('supply.refill', { name, elapsed, line });
      deepStrictEqual([result.status, result.idleHosts, result.injected], [status, idle, []]);
      equal(result.alarm, alarm);
      equal(latest.alarm, alarm, name + ' at ' + elapsed);
      equal(line.includes('alarm'), !!alarm);
    };
    const seed = (name: string, path: string, file: string, data: object) => {
      const dir = join(ctx.universeRoot, name, path);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, file), JSON.stringify(data));
    };
    const queue = (name: string) => seed(name, 'loop-agents/fleet-conductor', 'ledger.json', { goals: {} });
    const signal = (name: string, elapsed: number) => seed(name, 'pipeline-check', 'last.json',
      { facts: { at: new Date(start + elapsed).toISOString(), idleHosts: [] } });

    // pipeline-check.yaml allows exactly 75 minutes. A known zero is a valid observation.
    queue('dated');
    signal('dated', 0);
    await tick('dated', 4_500_000, 'exhausted', 0);
    await tick('dated', 4_500_001, 'exhausted', null, 'unknown-signal');
    signal('dated', 4_500_002);
    await tick('dated', 4_500_002, 'exhausted', 0);

    queue('unknown');
    seed('unknown', 'pipeline-check', 'last.json', { facts: { at: '2026-12-18T00:00:00Z', idleHosts: null } });
    await tick('unknown', 4_500_001, 'exhausted', null, 'unknown-signal');

    queue('missing');
    await tick('missing', 0, 'exhausted', null);
    await tick('missing', 4_500_000, 'exhausted', null);
    await tick('missing', 4_500_001, 'exhausted', null, 'unknown-signal');

    signal('ledger', 0);
    await tick('ledger', 0, 'unknown', 0);
    signal('ledger', 4_500_001);
    await tick('ledger', 4_500_001, 'unknown', 0, 'unknown-signal');
    queue('ledger');
    await tick('ledger', 4_500_002, 'exhausted', 0);
    return { ok: true };
  },
}];
