import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { runFedKpiCli } from '../../../fed-state/fed-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-HARVEST-KPI-FED-LINE',
  title: 'Fleet harvest by harvester, safety counts and promotion stage',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'harvest');
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    const now = Date.now();
    function row(hoursAgo: number, harvester: string, pr: number, event: string, dwellMin?: number) {
      const at = new Date(now - hoursAgo * 3_600_000).toISOString();
      appendFileSync(join(root, 'land-graph', 'harvest-route.jsonl'),
        JSON.stringify({ at, harvester, pr, event, dwellMin, granted: event === 'claim' }) + '\n');
    }
    const previous = process.env.ELANOUS_STATE_DIR;
    const log = console.log;
    async function check(expected: string) {
      const lines: string[] = [];
      console.log = (output: unknown) => lines.push(...String(output).split('\n').filter(line => line.startsWith('fleet harvest:')));
      const code = await runFedKpiCli({ window: '1h' }, { observeIdle: async () => null });
      ctx.recorder.event('fed.kpi', { code, lines });
      if (code !== 0 || lines.length !== 1 || lines[0] !== expected) throw new Error(JSON.stringify({ expected, code, lines }));
    }
    try {
      process.env.ELANOUS_STATE_DIR = root;
      await check('fleet harvest: UNMEASURED (ledger unavailable)');
      row(0.5, 'shell', 1, 'claim');
      row(0.5, 'shell', 1, 'ready', 15);
      row(0.5, 'shell', 1, 'landed');
      row(0.5, 'shell', 2, 'ready', 35);
      await check('fleet harvest: shell picked=2 landing=50% draft-p50=25m · fleet picked=0 landing=n/a draft-p50=n/a · double-boarding=0 loss=0 gate=both-live');
      row(0.5, 'fleet', 3, 'ready', 40);
      row(0.5, 'fleet', 3, 'landed');
      for (const h of [30, 54]) {
        row(h, 'shell', h, 'ready', 20);
        row(h, 'fleet', h + 1, 'ready', 50);
        row(h, 'fleet', h + 1, 'landed');
      }
      await check('fleet harvest: shell picked=2 landing=50% draft-p50=25m · fleet picked=1 landing=100% draft-p50=40m · double-boarding=0 loss=0 gate=shell-safety-net-only');
      row(3, 'fleet', 4, 'envelope');
      row(2, 'shell', 3, 'ready', 90);
      await check('fleet harvest: shell picked=2 landing=50% draft-p50=25m · fleet picked=1 landing=100% draft-p50=40m · double-boarding=1 loss=1 gate=both-live');
      return { ok: true };
    } finally {
      console.log = log;
      if (previous === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = previous;
    }
  },
}];
