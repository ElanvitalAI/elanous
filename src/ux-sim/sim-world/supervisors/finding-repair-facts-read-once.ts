import { appendFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { computeFedKpi } from '../../../fed-state/kpi.js';
import { readFacts } from '../../../fed-state/ledger.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FINDING-REPAIR-FACTS-READ-ONCE', title: 'Hand KPI reuses the ledger across processes',
  async run(ctx) {
    const path = join(ctx.universeRoot, 'hands.jsonl');
    const now = '2026-03-01T00:00:00.000Z';
    const row = (f: object) => JSON.stringify(f) + '\n';
    const old = '2026-01-01T00:00:00.000Z';
    const filler = row({ ts: old, type: 'mail', ref: 'x'.repeat(1024) });
    writeFileSync(path, row({ ts: old, type: 'hand', seat: 'HAND-1', state: 'idle', workReady: true }) +
      row({ ts: old, type: 'hand', seat: 'HAND-2', state: 'idle' }) +
      row({ ts: '2026-01-02T00:00:00.000Z', type: 'work', seat: 'HAND-2', state: 'empty' }) + filler.repeat(6000));
    const modulePath = new URL('../../../fed-state/kpi.ts', import.meta.url).pathname;
    const script = `import { fedKpi } from ${JSON.stringify(modulePath)}; import { readFileSync } from 'node:fs';
      const io = () => Number(/rchar: (\\d+)/.exec(readFileSync('/proc/self/io','utf8'))[1]);
      const before = io(); const k = fedKpi({path:process.argv[1], now:new Date(${JSON.stringify(now)}), window:'1h', gitLands:false});
      console.log(JSON.stringify({seats:k.idleWithWorkSeats, bytes:io()-before}));`;
    const run = () => {
      const child = spawnSync(process.execPath, ['-e', script, path], { encoding: 'utf8' });
      if (child.status !== 0) throw new Error(`child failed: ${child.stderr}`);
      return JSON.parse(child.stdout) as { seats: string[]; bytes: number };
    };
    const reference = () => computeFedKpi(readFacts({ path }).facts, new Date('2026-02-28T23:00:00.000Z'), new Date(now)).idleWithWorkSeats;
    const expected = reference();
    const first = run();
    const second = run();
    appendFileSync(path, row({ ts: '2026-02-01T00:00:00.000Z', type: 'hand', seat: 'HAND-1', state: 'busy' }));
    const expectedAppend = reference();
    const appended = run();
    writeFileSync(path, row({ ts: old, type: 'hand', seat: 'HAND-3', state: 'idle' }));
    const expectedReplacement = reference();
    const replaced = run();
    const ok = JSON.stringify(replaced.seats) === JSON.stringify(expectedReplacement) && JSON.stringify(first.seats) === JSON.stringify(expected) && JSON.stringify(second.seats) === JSON.stringify(expected) && second.bytes < 2_000_000 && JSON.stringify(appended.seats) === JSON.stringify(expectedAppend) && appended.bytes < 2_000_000;
    ctx.recorder.event('hand-cache', { expected, first, second, expectedAppend, appended, expectedReplacement, replaced });
    return ok ? { ok: true } : { ok: false, diff: `expected seats ${JSON.stringify(expected)}, append ${JSON.stringify(expectedAppend)}, replacement ${JSON.stringify(expectedReplacement)}, second/append bytes < 2000000; observed ${JSON.stringify({ first, second, appended, replaced })}` };
  },
}];
