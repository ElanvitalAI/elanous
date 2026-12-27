import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { Command } from 'commander';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { unionImplPolicy } from '../kit/elan-organ/union-impl.js';
import { appendReceiptRow } from '../kit/receipt/index.js';
import { liveUnionImplementation, type UnionOptions } from '../kit/elan-organ/union-impl-live.js';
import { parseUnionSpec } from '../kit/union-spec/schema.js';
import { chooseUnionPlan, patternPlan, runUnionDocument } from '../kit/union-spec/document.js';
import type { PatternPorts } from '../kit/union-spec/run.js';

export function readUnionReceipts(root: string) {
  try { return readFileSync(join(root, 'union-receipts.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
}
export function readGridReceipts(root: string, batch: string) {
  if (!/^[\w-]+$/u.test(batch)) throw new Error('a batch needs a plain name');
  const book = JSON.parse(readFileSync(join(root, 'loop-agents', 'grid', `${batch}.json`), 'utf8')) as import('../kit/grid/carry.js').CarryBook;
  const envelopes = book.chunk.envelopes.filter(e => e.measurement);
  const rows = book.rows;
  const cells = [...new Set(envelopes.flatMap(e => e.measurement!.locked.map(c => c.cell)))];
  if (!rows) return { batch, cells, measuredWholeAndTaken: null, waitingForHq: null, fell: null, note: 'not known' };
  const latest = new Map<string, { whole: string[]; left: { reason: string }[]; head: string; state: string }>();
  for (const row of rows) {
    if (typeof row.envelope !== 'string') continue;
    if (row.settled === 'measured' && Array.isArray(row.whole) && Array.isArray(row.left) && typeof row.head === 'string') latest.set(row.envelope, { whole: row.whole as string[], left: row.left as { reason: string }[], head: row.head, state: 'measured' });
    else if (latest.has(row.envelope) && ['taken', 'again', 'stuck'].includes(String(row.settled)) && (row.settled !== 'taken' || row.head === latest.get(row.envelope)!.head)) latest.get(row.envelope)!.state = String(row.settled);
  }
  const fell: Record<string, number> = Object.create(null);
  for (const item of latest.values()) for (const left of item.left) if (typeof left.reason === 'string') fell[left.reason] = (fell[left.reason] ?? 0) + 1;
  return { batch, cells, measuredWholeAndTaken: [...new Set([...latest.values()].filter(x => x.state === 'taken').flatMap(x => x.whole))], waitingForHq: [...latest.values()].filter(x => x.state === 'measured').length, fell };
}
type Captain = (system: string, user: string) => Promise<{ text: string }>;
const liveCaptain: Captain = async (system, user) => {
  const { organCaptainVoice } = await import('../loop-agent/v5/elan-organ-run.js');
  return (await organCaptainVoice(unionImplPolicy().profile, 'union-compose')).complete(system, user);
};

function readUnionFileOption(args: readonly string[]): string | undefined {
  if (args.length === 0) return undefined;
  if (args.length === 1 && args[0]!.startsWith('--file=')) {
    const file = args[0]!.slice('--file='.length);
    if (file) return file;
  }
  if (args.length === 2 && (args[0] === '-f' || args[0] === '--file') && args[1] && !args[1]!.startsWith('-')) return args[1];
  throw new Error(`unknown union option: ${args.join(' ')}`);
}
export function registerFleetUnion(fleet: Command, ports: {
  root(): string; execute: typeof liveUnionImplementation; print(value: unknown): void; captain?: Captain;
  green?: { repo: string; stateRoot?: string; evidenceOf(cell: string): string | undefined };
} = {
  root: effectiveInstanceRoot, execute: liveUnionImplementation, print: value => console.log(JSON.stringify(value, null, 2)),
}) {
  const union = fleet.command('union').description('Plan, run and inspect a capsule union');
  for (const mode of ['plan', 'run'] as const) union.command(mode)
    .option('--cell <cell>', 'Board cell (legacy live union)')
    .option('--goal <file>', 'Goal text file')
    .option('--slices <file>', 'Pre-decomposed member slices as JSON')
    .option('--hosts <list>', 'Allowed hosts, comma-separated')
    .option('--avoid <list>', 'Excluded hosts, comma-separated (never relaxed)')
    .option('--paths <glob>', 'Allowed changed paths')
    .option('--body <body>', 'One body for every member')
    .option('--land', 'Also land the PR')
    .allowUnknownOption()
    .allowExcessArguments()
    .description(mode === 'plan' ? 'Print a Union plan; starts nothing' : 'Print and run a Union document')
    .action(async (opts, command) => {
      const file = readUnionFileOption(command.args);
      if (file) {
        const parsed = parseUnionSpec(readFileSync(file, 'utf8'));
        if (Array.isArray(parsed)) { ports.print({ ok: false, errors: parsed }); process.exitCode = 1; return; }
        if (mode === 'plan') { ports.print({ ok: true, plan: patternPlan(parsed), spec: parsed, started: false }); return; }
        const result = await runUnionDocument(parsed, { now: Date.now, record() {},
          async launch(request, signal) {
            const child = await import('../skills/tools/agent.js');
            const out = await child.dispatchAgent({ description: request.task.description, prompt: request.task.prompt, run_in_background: false }, { awaitResult: true, signal });
            return { ok: true, output: out.output };
          },
        });
        ports.print({ ok: true, plan: result.plan, record: result.record }); return;
      }
      if (!opts.cell) throw new Error('either --file or --cell is required');
      const list = (value?: string) => value === undefined ? undefined : value.split(',').map(s => s.trim()).filter(Boolean);
      const options: UnionOptions = { dryRun: mode === 'plan', hosts: list(opts.hosts), avoid: list(opts.avoid), paths: opts.paths, body: opts.body, land: opts.land,
        units: opts.slices ? JSON.parse(readFileSync(opts.slices, 'utf8')) : undefined };
      const result = await ports.execute(ports.root(), opts.cell, opts.goal ? readFileSync(opts.goal, 'utf8') : undefined, process.cwd(), options);
      ports.print(result); if (!result.ok) process.exitCode = 1;
    });
  /* The document form above is the canonical door. */
  /* legacy aliases remain below for callers that used explicit command names. */
  for (const mode of [] as const) union.command(`${mode}-legacy`)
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
  union.command('measure-chunk').description('Make a chunk of locked cell measurements; starts nothing')
    .requiredOption('--locked <file>', 'JSON array of locked cells')
    .requiredOption('--cells <file>', 'JSON array of cell names')
    .requiredOption('--busy <file>', 'JSON array of cells being measured')
    .requiredOption('--base <commit>', 'Full start commit')
    .requiredOption('--places <n>', 'Number of places')
    .requiredOption('--batch <name>', 'Chunk batch name')
    .requiredOption('--captain <name>', 'Captain identifier')
    .requiredOption('--out <file>', 'New chunk JSON file')
    .option('--version <version>', 'Board version')
    .action(async (opts: { locked: string; cells: string; busy: string; base: string; places: string; batch: string; captain: string; out: string; version?: string }) => {
      const { makeGreenChunk } = await import('../kit/grid/green-chunk.js');
      const { boardEvidence } = await import('../release-loop/board-evidence.js');
      const { undoStoreRoot } = await import('../kit/undo-records/store.js');
      const array = (file: string) => { const value: unknown = JSON.parse(readFileSync(file, 'utf8')); if (!Array.isArray(value)) throw new Error(`${file}: expected an array`); return value; };
      const cells = array(opts.cells), busy = array(opts.busy), locked = array(opts.locked);
      if (![...cells, ...busy].every(x => typeof x === 'string' && x.trim())) throw new Error('cell names must be nonempty strings');
      const made = makeGreenChunk({ repo: ports.green?.repo ?? process.cwd(), stateRoot: ports.green?.stateRoot ?? undoStoreRoot(), base: opts.base, batch: opts.batch, captain: opts.captain, places: Number(opts.places), names: cells, busy, locked, evidenceOf: ports.green?.evidenceOf ?? await boardEvidence(opts.version) });
      writeFileSync(opts.out, JSON.stringify(made.chunk, null, 2) + '\n', { flag: 'wx' });
      ports.print({ cells: new Set(cells).size, pieces: made.chunk.envelopes.map(e => e.measurement!.locked.map(c => c.cell)), omitted: made.omitted });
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
  union.command('carry').description('HQ only: carry one chunk, a round a minute until its captain ends: its lease, its commits before they count as green, the seats it wants on other residences')
    .requiredOption('--chunk <file>', 'The chunk HQ gave the captain (chunk.json; want = seats elsewhere)')
    .requiredOption('--at <server>', 'Server of the captain')
    .requiredOption('--dir <folder>', 'Folder of the chunk there, under ~/')
    .option('--minutes <n>', 'End of the chunk from now', '120')
    .action(async (opts: { chunk: string; at: string; dir: string; minutes: string }) => {
      const { readChunk } = await import('../kit/grid/captain-live.js'), { carryChunk } = await import('../kit/grid/carry-live.js');
      const c = readChunk(dirname(opts.chunk), basename(opts.chunk)), minutes = Number(opts.minutes);
      if (!(minutes > 0)) throw new Error('the minutes are no number');
      ports.print(await carryChunk(ports.root(), { at: opts.at, dir: opts.dir, batch: c.batch, captain: c.captain, want: c.want ?? 0, until: Date.now() + minutes * 60_000,
        chunk: c }, row => console.log(JSON.stringify(row))));
    });
  union.command('receipts').alias('choose').description('Show union receipts and reader counts by chunk, day and maker')
    .option('--batch <name>', 'Show the measuring chunk in the HQ book')
    .option('--job <text>', 'Job description for choosing a pattern plan')
    .action((opts: { batch?: string; job?: string }) => {
      if (opts.job !== undefined) { ports.print({ ok: true, plan: chooseUnionPlan(opts.job), started: false }); return; }
      if (opts.batch !== undefined) { ports.print(readGridReceipts(ports.root(), opts.batch)); return; }
      const root = ports.root(), dir = join(root, 'loop-agents', 'grid');
      let files: string[]; try { files = readdirSync(dir).filter(n => /^[\w-]+\.json$/u.test(n)); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; files = []; }
      const counts = files.flatMap(file => {
        const book = JSON.parse(readFileSync(join(dir, file), 'utf8')) as { batch?: string; readerDaily?: Record<string, Record<string, unknown>> };
        return Object.entries(book.readerDaily ?? {}).flatMap(([day, makers]) => Object.entries(makers).map(([maker, counts]) => ({ kind: 'grid-reader-daily', batch: book.batch, day, maker, counts })));
      });
      ports.print([...readUnionReceipts(root), ...counts]);
    });
}
