import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerFleetUnion } from '../../../cli/fleet-union-cli.js';
import { liveUnionImplementation } from '../../../kit/elan-organ/union-impl-live.js';
import { captainHere, type GridEnd } from '../../../kit/grid/captain-live.js';
import { envelopeId } from '../../../kit/grid/envelope.js';
import { plainWork } from './grid-work-envelope.js';

/** Real captain command and runner, with only its body and verification outside world replaced. */
export async function captainEntry(root: string) {
  const dir = join(root, 'chunk'); mkdirSync(dir, { recursive: true });
  const items = ['one', 'two', 'three'].map(name => plainWork({ do: `Repair ${name}`, write: [`src/${name}.ts`], limits: { minutes: 1, gb: 2, tries: 1 } }));
  const ids = items.map(envelopeId), chunk = { batch: 'synthetic', captain: 'captain', base: 'a'.repeat(40), places: 1, tries: 1, envelopes: items };
  writeFileSync(join(dir, 'chunk.json'), JSON.stringify(chunk));
  writeFileSync(join(dir, 'lease.json'), JSON.stringify({ batch: 'synthetic', captain: 'captain', until: Date.now() + 60_000 }));
  let result: GridEnd | undefined, starts = 0, prints = 0;
  const cli = new Command();
  registerFleetUnion(cli.command('fleet'), {
    root: () => root, execute: liveUnionImplementation, print: value => { prints++; result = value as GridEnd; },
    captainRun: (d, repo, stageRoot) => captainHere(d, repo, {
      now: Date.now,
      batch: async goal => {
        starts++;
        const i = ids.findIndex(id => goal.id.includes(id.slice(0, 10)));
        const id = ids[i]!;
        const reply = i === 1 ? `GRID_RECEIPT ${id}\nD1 not-done synthetic failure\nGRID_END`
          : `GRID_RECEIPT ${id}\nD1 proven check\nD2 proven check\nD3 proven check\nGRID_END`;
        return [{ id: goal.id, state: i === 1 ? 'failed' : 'done', summary: reply }];
      },
      see: async (_chunk, envelope) => new Map(envelope.done.map(d => [d.id, { state: 'green' as const, by: 'synthetic outside verification' }])),
    }, stageRoot),
  });
  const previousExitCode = process.exitCode;
  try { await cli.parseAsync(['fleet', 'union', 'captain', '--dir', dir, '--repo', root], { from: 'user' }); }
  finally { process.exitCode = previousExitCode ?? 0; }
  return { result, ids, starts, prints };
}
