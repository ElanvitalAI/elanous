// GREEN-COMMAND — what an ended chunk is worth. The captain said «proven»; here another server measures every part of every cell again, and only that
// counts. One look takes milliseconds: a door measures for up to an hour, so it runs as its own process, and a later look reads its answer. The answers
// wait in the book until the whole chunk is judged. With one false cell nothing is written: the judge would sign the other cells of a captain that was wrong.
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { elanousInvocation } from '../../instance/spawn-elanous.js';
import { startedHere } from '../../version/node-script.js';
import { redactSecretText } from '../../debug/secret-redaction.js';
import { carrierLock } from '../fleet-conductor/lend-chunk.js';
import type { HostExecReceipt } from '../host-exec/index.js';
import { assessRow } from '../undo-records/assessment.js';
import { measureOnHost, type MeasurementResult, type Proposal } from '../undo-records/measure.js';
import { rowTextHash } from '../undo-records/store.js';
import type { ChunkOutcome } from './green-command-types.js';

export interface EndedChunk { readonly batch: string; readonly endedAt: number; /** servers that said yes to this chunk: its captains and their checkers */ readonly past: readonly string[]; readonly money: number | null; readonly proposals: readonly Proposal[]; /** cells it was lent */ readonly cells: readonly string[]; /** … that the captain gave back with a reason */ readonly givenUp: readonly string[]; /** it wrote part lists */ readonly lists?: true }
export interface DoorPolicy { /** doors of one chunk at the same time, each on its own server */ readonly doors: number; readonly attempts: number; /** a door that says nothing for so long is given up */ readonly doorMs: number; /** cells of one door */ readonly cells: number }
export interface CollectPorts {
  /** the books */ readonly dir: string; readonly now: () => number; /** servers a door may open on now, the best first */ readonly hosts: () => readonly string[];
  readonly start: (id: string, host: string, rows: readonly Proposal[]) => void; readonly answer: (id: string) => readonly MeasurementResult[] | 'runs' | 'gone';
  /** the existing writer checks the answer against git, seals it and appends it */ readonly store: (host: string, rows: readonly Proposal[], results: readonly MeasurementResult[]) => void;
}
interface Door { readonly id: string; readonly host: string; readonly cells: readonly string[]; readonly at: number; over?: 'answered' | 'silent' }
interface Cell { tries: number; /** last answer */ door?: string; results?: MeasurementResult[]; said?: 'proven' | 'false' | 'unmeasured'; why?: string; stored?: true }
interface Book { readonly batch: string; readonly since: number; doors: Door[]; cells: Record<string, Cell>; outcome?: ChunkOutcome }

const putWhole = (path: string, value: unknown): void => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(`${path}.${process.pid}.tmp`, JSON.stringify(value)); renameSync(`${path}.${process.pid}.tmp`, path); };
const readWhole = <T>(path: string): T | null => { try { return JSON.parse(readFileSync(path, 'utf8')) as T; } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw e; } };
/** Results come in the order of the parts. */
const perRow = (rows: readonly Proposal[], results: readonly MeasurementResult[]) => { let at = 0; return rows.map(row => ({ row, results: results.slice(at, at += row.parts.length) })); };

function verdict(rows: readonly Proposal[], results: readonly MeasurementResult[]): { said: NonNullable<Cell['said']>; why?: string } {
  let open = '';
  for (const { row, results: got } of perRow(rows, results)) for (const [i, part] of row.parts.entries()) {
    const r = got[i], name = `${row.row} «${part.text.slice(0, 80)}»`;
    if (r?.record.without === 'green') return { said: 'false', why: `${name}: the scene stayed green without the line` };
    if (r?.record.without !== 'red') { open ||= `${name}: ${redactSecretText(r?.reason ?? 'no answer').slice(0, 160)}`; continue; }
    const seen = assessRow({ cell: row.cell, id: row.row, textHash: rowTextHash(row.text), scene: row.scene, parts: [part] }, r.record, [{ ...r.record, without: 'red' }]);
    if (!seen.proven && part.number && /number/u.test(seen.cause)) return { said: 'false', why: `${name}: ${seen.cause}` };
    if (!seen.proven) open ||= `${name}: ${seen.cause}`;
  }
  return open ? { said: 'unmeasured', why: open } : { said: 'proven' };
}

/** One look. null = a door still measures, or one more will open. */
export function collectChunk(chunk: EndedChunk, p: CollectPorts, policy: DoorPolicy): ChunkOutcome | null {
  if (!/^[\w-]{1,120}$/u.test(chunk.batch)) throw new Error('a chunk needs a plain name');
  const free = carrierLock(join(p.dir, `${chunk.batch}.lock`)); if (!free) return null;
  try {
    const path = join(p.dir, `${chunk.batch}.json`), names = [...new Set(chunk.proposals.map(r => r.cell))], rowsOf = (cells: readonly string[]) => cells.flatMap(c => chunk.proposals.filter(r => r.cell === c));   // cell after cell: the answers are cut in that order
    const book: Book = readWhole<Book>(path) ?? { batch: chunk.batch, since: p.now(), doors: [], cells: {} }, save = () => putWhole(path, book);
    if (book.outcome) return book.outcome;
    for (const n of names) book.cells[n] ??= { tries: 0 };
    for (const d of book.doors.filter(x => !x.over)) {
      const got = p.answer(d.id);
      if (got === 'gone' || got === 'runs' && p.now() - d.at > policy.doorMs) { d.over = 'silent'; continue; }
      if (got === 'runs') continue;
      d.over = 'answered'; let at = 0;
      for (const cell of d.cells) { const rows = rowsOf([cell]), n = rows.reduce((x, r) => x + r.parts.length, 0), results = got.slice(at, at += n), c = book.cells[cell]!; Object.assign(c, { door: d.id, results, ...verdict(rows, results) }); }
    }
    save();
    // One false cell decides the chunk; more doors would only cost time.
    const all = Object.entries(book.cells), bad = all.some(([, c]) => c.said === 'false'), running = book.doors.filter(d => !d.over), inDoor = new Set(running.flatMap(d => d.cells));
    const open = bad ? [] : all.filter(([n, c]) => (c.said === undefined || c.said === 'unmeasured') && c.tries < policy.attempts && !inDoor.has(n)).map(([n]) => n);
    // Each cell is asked a bounded number of times; the time only ends a wait for servers that never come, counted from the last door that opened.
    if (open.length && p.now() - Math.max(book.since, ...book.doors.map(d => d.at)) < policy.attempts * policy.doorMs) {
      const silent = book.doors.filter(d => d.over === 'silent').map(d => d.host), hosts = p.hosts().filter(h => !chunk.past.includes(h) && !silent.includes(h) && !running.some(d => d.host === h)).slice(0, Math.max(0, policy.doors - running.length));
      for (const [i, host] of hosts.entries()) {
        const cells = open.slice(i * policy.cells, (i + 1) * policy.cells); if (!cells.length) break;
        const door: Door = { id: `${chunk.batch}-door-${book.doors.length + 1}`, host, cells, at: p.now() };
        // In the book first: a door of which HQ does not know whether it opened counts as opened.
        book.doors.push(door); for (const c of cells) book.cells[c]!.tries++; save();
        try { p.start(door.id, host, rowsOf(cells)); } catch { door.over = 'silent'; save(); }
      }
      return null;
    }
    if (running.length && !bad) return null;
    const of = (said: Cell['said']): string[] => names.filter(n => (book.cells[n]!.said ?? 'unmeasured') === said);
    if (!bad) for (const n of of('proven')) { const c = book.cells[n]!; if (c.stored) continue; p.store(book.doors.find(d => d.id === c.door)!.host, rowsOf([n]), c.results!); c.stored = true; save(); }
    book.outcome = { batch: chunk.batch, endedAt: chunk.endedAt, cells: chunk.cells, finished: chunk.cells.filter(n => names.includes(n) ? ['proven', 'false'].includes(book.cells[n]!.said ?? '') : chunk.givenUp.includes(n)), proposed: names, stamped: bad ? [] : of('proven'), false: of('false'), unmeasured: of('unmeasured'), money: chunk.money, ...(chunk.lists ? { lists: true as const } : {}), why: Object.fromEntries(names.flatMap(n => { const w = book.cells[n]!.why; return w ? [[n, w]] : []; })) };
    save(); return book.outcome;
  } finally { free(); }
}

/** The proposals HQ saved while the chunk ran. */
export function proposalsOf(gridDir: string, batch: string): Proposal[] {
  let files: string[]; try { files = readdirSync(join(gridDir, `${batch}-measured`)); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []; throw e; }
  return files.filter(f => f.endsWith('.json')).sort().flatMap(f => (JSON.parse(readFileSync(join(gridDir, `${batch}-measured`, f), 'utf8')) as { rows: Proposal[] }).rows);
}

type Evidence = (cell: string) => string | undefined;
/** This file, started by the way every script of a graph starts (../../version/node-script.ts): that one works from source and from the compiled install. */
const DOOR_SCRIPT = 'src/kit/grid/green-collect.ts';
/** The ports at HQ. A door is its own process: it outlives the round and an install. */
export function liveDoors(o: { readonly dir: string; readonly repo: string; readonly stampRoot: string; readonly evidenceOf: Evidence; readonly hosts: () => readonly string[] }): CollectPorts {
  const at = (id: string, kind: string): string => join(o.dir, 'doors', `${id}.${kind}.json`);
  return { dir: o.dir, now: Date.now, hosts: o.hosts,
    start: (id, host, rows) => { putWhole(at(id, 'ask'), { repo: o.repo, host, rows }); const door = elanousInvocation(['node-script', DOOR_SCRIPT, at(id, 'ask'), at(id, 'answer')], { stateDir: o.stampRoot }), c = spawn(door.command, door.args, { detached: true, stdio: 'ignore', env: door.env }); if (c.pid === undefined) throw new Error('the door did not open'); c.unref(); putWhole(at(id, 'pid'), c.pid); },
    answer: id => {
      const got = readWhole<{ results?: MeasurementResult[] }>(at(id, 'answer')); if (got) return got.results ?? 'gone';
      const pid = readWhole<number>(at(id, 'pid')); if (pid === null) return 'gone';
      try { process.kill(pid, 0); return 'runs'; } catch { return readWhole<{ results?: MeasurementResult[] }>(at(id, 'answer'))?.results ?? 'gone'; }
    },
    store: (host, rows, results) => { measureOnHost({ repo: o.repo, stateRoot: o.stampRoot, rows, host, evidenceOf: o.evidenceOf }, r => ({ kind: 'exec', host, command: r.command, timeoutMs: r.timeoutMs ?? 0, status: 'ok', exitCode: 0, signal: null, durationMs: 0, stdout: JSON.stringify(results), stderr: '', stdoutSha256: '', stderrSha256: '', stdoutTruncated: false, stderrTruncated: false, at: new Date().toISOString() } satisfies HostExecReceipt)); } };
}
if (startedHere(import.meta)) {
  const [ask, answer] = process.argv.slice(2) as [string, string], { repo, host, rows } = JSON.parse(readFileSync(ask, 'utf8')) as { repo: string; host: string; rows: Proposal[] };
  let said: object; try { said = { results: measureOnHost({ repo, stateRoot: '', rows, host, evidenceOf: () => undefined, noStore: true }) }; } catch (e) { said = { failed: redactSecretText(String(e)).slice(0, 400) }; }
  putWhole(answer, said);
}
