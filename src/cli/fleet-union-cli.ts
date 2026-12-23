import { readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { Command } from 'commander';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { unionImplPolicy } from '../kit/elan-organ/union-impl.js';
import { appendReceiptRow } from '../kit/receipt/index.js';
import { liveUnionImplementation, type UnionOptions } from '../kit/elan-organ/union-impl-live.js';

export function readUnionReceipts(root: string) {
  try { return readFileSync(join(root, 'union-receipts.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
}
type Captain = (system: string, user: string) => Promise<{ text: string }>;
const liveCaptain: Captain = async (system, user) => {
  const { organCaptainVoice } = await import('../loop-agent/v5/elan-organ-run.js');
  return (await organCaptainVoice(unionImplPolicy().profile, 'union-compose')).complete(system, user);
};
export function registerFleetUnion(fleet: Command, ports: {
  root(): string; execute: typeof liveUnionImplementation; print(value: unknown): void; captain?: Captain;
} = {
  root: effectiveInstanceRoot, execute: liveUnionImplementation, print: value => console.log(JSON.stringify(value, null, 2)),
}) {
  const union = fleet.command('union').description('Plan, run and inspect a capsule union');
  for (const mode of ['plan', 'run']) union.command(mode)
    .requiredOption('--cell <cell>', 'Board cell')
    .option('--goal <file>', 'Goal text file')
    .option('--slices <file>', 'Pre-decomposed member slices as JSON')
    .option('--hosts <list>', 'Allowed hosts, comma-separated')
    .option('--avoid <list>', 'Excluded hosts, comma-separated (never relaxed)')
    .option('--paths <glob>', 'Allowed changed paths; every slice must declare explicit files')
    .option('--body <body>', 'One body for every member (hetero-body.yaml code_slice); default: the mix in union-live.yaml member_bodies')
    .option('--land', 'Also land the PR, if land-train.yaml system_share_pct gives it to the system (default: stop at the open PR)')
    .action(async opts => {
      const list = (value?: string) => value === undefined ? undefined : value.split(',').map(s => s.trim()).filter(Boolean);
      const options: UnionOptions = { dryRun: mode === 'plan', hosts: list(opts.hosts), avoid: list(opts.avoid),
        paths: opts.paths, body: opts.body, land: opts.land, units: opts.slices ? JSON.parse(readFileSync(opts.slices, 'utf8')) : undefined };
      const result = await ports.execute(ports.root(), opts.cell, opts.goal ? readFileSync(opts.goal, 'utf8') : undefined, process.cwd(), options);
      ports.print(result);
      if (!result.ok) process.exitCode = 1;
    });
  union.command('compose').description('Write the Union spec for a mission from its template; the captain may vary it (one model call). Starts nothing')
    .requiredOption('--goal <file>', 'Mission text file')
    .requiredOption('--kind <completion>', 'Completion kind that picks the template (graphs/policies/union-compose.yaml)')
    .requiredOption('--name <name>', 'Unique name of this mission')
    .requiredOption('--paths <list>', 'Paths the mission may write, comma-separated')
    .option('--cell <cell>', 'Board cell')
    .option('--vary', 'Let the captain vary the template')
    .action(async opts => {
      const { composeUnion } = await import('../kit/union-spec/compose.js');
      const made = await composeUnion({ name: opts.name, goal: readFileSync(opts.goal, 'utf8'), kind: opts.kind, cell: opts.cell, vary: opts.vary,
        paths: opts.paths.split(',').map((s: string) => s.trim()).filter(Boolean) }, ports.captain ?? liveCaptain);
      const { spec: _, ...row } = made;
      appendReceiptRow(join(ports.root(), 'union-compositions.jsonl'), { kind: 'union-compose', name: opts.name, at: new Date().toISOString(), ...row });
      ports.print(row);
    });
  union.command('captain').description('Work off the chunk of independent work that HQ lent to this server, and gather it on one branch (docs/conductor/UNION-SPEC.md §6a)')
    .requiredOption('--dir <folder>', 'Folder with chunk.json and lease.json; receipts.jsonl and end.json are written there')
    .option('--repo <folder>', 'Repository the bodies branch from (default: current directory)')
    .action(async (opts: { dir: string; repo?: string }) => {
      const { captainHere } = await import('../kit/grid/captain-live.js');
      const end = await captainHere(opts.dir, opts.repo ?? process.cwd());
      ports.print(end);
      if (end.stopped) process.exitCode = 1;
    });
  union.command('carry').description('HQ only: lend a captain seats on other residences and carry its jobs and their answers, a round a minute until it ends')
    .requiredOption('--chunk <file>', 'The chunk HQ gave the captain (chunk.json with want)')
    .requiredOption('--at <server>', 'Server of the captain')
    .requiredOption('--dir <folder>', 'Folder of the chunk there, under ~/')
    .option('--minutes <n>', 'End of the chunk from now', '120')
    .action(async (opts: { chunk: string; at: string; dir: string; minutes: string }) => {
      const { readChunk } = await import('../kit/grid/captain-live.js'), { carryChunk } = await import('../kit/grid/carry-live.js');
      const c = readChunk(dirname(opts.chunk), basename(opts.chunk)), minutes = Number(opts.minutes);
      if (!(c.want && c.want > 0) || !(minutes > 0)) throw new Error('the chunk wants no seats, or the minutes are no number');
      ports.print(await carryChunk(ports.root(), { at: opts.at, dir: opts.dir, batch: c.batch, captain: c.captain, want: c.want, until: Date.now() + minutes * 60_000,
        chunk: c }, row => console.log(JSON.stringify(row))));
    });
  union.command('receipts').description('Show union receipts including member ladderLevel and gbHours')
    .action(() => ports.print(readUnionReceipts(ports.root())));
}
