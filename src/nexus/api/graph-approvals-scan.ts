// Which graph runs wait for a person's answer: the walk over `graph-runs/`, apart from the daemon's main thread.
// S: every GET of the list read and parsed every run file. C: headquarters holds 395 000 of them in 275 folders, and one opened chat
//    page stopped the daemon for 88 s and then 178 s (12-25). Q: how is the list known without reading everything again?
// A: a run file is replaced by a rename (persistGraphRun), so an unchanged folder holds nothing new, and in a changed one only files with
//    another ino, size or mtime are read. What is known not to wait is kept in memory and, for the next start, in `.approvals-index`.
//    A run that waits is never written there: it is read again after a restart.
// Light on purpose: the worker loads this file and little else.
import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { GraphRunState } from '../../graph-runner/runner-types.js';
import { lastJsonObject } from '../../graph-runner/runner-primitives.js';

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const INDEX_DIR = '.approvals-index';
/** The index `graph runs` keeps (state-store.ts): finished runs with the same three facts. A first walk starts from it. */
const LIST_INDEX_DIR = '.list-index';
const FINISHED = new Set(['done', 'failed', 'budget-exceeded', 'cancelled']);
/** A folder changed this recently may change again within the same tick of its clock: it is listed again next time. */
const SETTLED_MS = 50; // not-policy: how coarse a file system's change time can be
/** A walk on the main thread gives way after this long, for this long. */
const SLICE_MS = 8; // not-policy: half of one 60 Hz frame, how long one turn of the event loop may be held

export interface WaitingRun extends Pick<GraphRunState, 'graphId' | 'runId' | 'path' | 'input'> {
  readonly pending: NonNullable<GraphRunState['pending']>;
  readonly recent: Array<{ nodeId: string; ok: boolean; outcome?: string; summary?: string }>;
}
export interface ApprovalScan { readonly runs: WaitingRun[]; readonly unreadable: number; readonly read: number; readonly durationMs: number }

interface Folder { ino: number; mtime: number; settled: boolean; known: Map<string, string>; waiting: Map<string, { stamp: string; run: WaitingRun }>; unreadable: number }

const stampOf = (s: { ino: number; size: number; mtimeMs: number }): string => `${s.ino}:${s.size}:${s.mtimeMs}`;
const gone = (error: unknown): boolean => ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '');

/** The run when it waits for an answer, else null. Throws on a file that is no JSON. */
export function waitingRun(text: string, graphId: string, runId: string): WaitingRun | null {
  // As the runner writes it, a line with exactly two spaces is a key of the run itself: most files need no parsing.
  const status = /^ {2}"status": "([a-z-]+)"/m.exec(text)?.[1];
  if (status && status !== 'awaiting-approval') return null;
  const state = JSON.parse(text) as GraphRunState | null;
  if (state?.graphId !== graphId || state.runId !== runId || state.status !== 'awaiting-approval' || !state.pending || state.pending.decision
    || !Array.isArray(state.path) || !Array.isArray(state.nodes)) return null;
  const folder = (state.input as { folder?: unknown } | undefined)?.folder;
  return {
    graphId, runId, path: state.path, pending: state.pending, ...(typeof folder === 'string' ? { input: { folder } as GraphRunState['input'] } : {}),
    recent: state.nodes.slice(-5).map((node) => {
      const output = lastJsonObject(node.output);
      return { nodeId: node.nodeId, ok: node.ok, ...(typeof output?.outcome === 'string' ? { outcome: output.outcome } : {}), ...(typeof output?.summary === 'string' ? { summary: output.summary } : {}) };
    }),
  };
}

export function createApprovalScanner(root: string, opts: { /** keep the index on disk */ keep?: boolean; /** give way to the event loop */ yields?: boolean } = {}) {
  const base = join(root, 'graph-runs'), keep = opts.keep !== false, folders = new Map<string, Folder>();
  let since = 0;
  const breathe = async (): Promise<void> => {
    if (!opts.yields || performance.now() - since < SLICE_MS) return;
    // give the main thread a turn between slices, so a long walk never holds HQ
    await new Promise((done) => setTimeout(done, SLICE_MS));
    since = performance.now();
  };

  /** What an earlier process knew. Only a hint: every line is compared with the file as it is now. */
  function remembered(graphId: string): Map<string, string> {
    const known = new Map<string, string>();
    if (!keep) return known;
    const file = join(base, INDEX_DIR, graphId);
    let lines = 0;
    try {
      const text = readFileSync(file, 'utf8');
      for (const line of text.slice(0, text.lastIndexOf('\n') + 1).split('\n')) { const tab = line.indexOf('\t'); if (tab > 0) { known.set(line.slice(0, tab), line.slice(tab + 1)); lines++; } }
      if (lines <= 2 * known.size + 100) return known;
    } catch {
      try {
        const rows = (JSON.parse((JSON.parse(readFileSync(join(base, LIST_INDEX_DIR, graphId), 'utf8')) as { payload: string }).payload) as { rows: Array<{ file: string; ino: number; size: number; mtime: number; row?: { status?: string } }> }).rows;
        for (const row of rows) if (row.row?.status && FINISHED.has(row.row.status)) known.set(row.file, stampOf({ ino: row.ino, size: row.size, mtimeMs: row.mtime }));
      } catch { return known; }
    }
    try {
      mkdirSync(join(base, INDEX_DIR), { recursive: true });
      const next = `${file}.${process.pid}.tmp`;
      writeFileSync(next, [...known].map(([name, stamp]) => `${name}\t${stamp}\n`).join(''));
      renameSync(next, file);
    } catch { /* read-only: the next start reads the files again */ }
    return known;
  }

  /** One file: known not to wait, waiting, or not readable now (asked again next time). Returns the line for the index. */
  function look(graphId: string, folder: Folder, file: string, count: { read: number }): string {
    const path = join(base, graphId, file);
    let stamp: string;
    try {
      const stat = statSync(path);
      if (!stat.isFile()) return '';
      stamp = stampOf(stat);
      if (folder.known.get(file) === stamp || folder.waiting.get(file)?.stamp === stamp) return '';
      count.read++;
      const run = waitingRun(readFileSync(path, 'utf8'), graphId, file.slice(0, -5));
      if (run) { folder.known.delete(file); folder.waiting.set(file, { stamp, run }); return ''; }
    } catch (error) {
      if (gone(error)) { folder.known.delete(file); folder.waiting.delete(file); }
      else folder.unreadable++;
      return '';
    }
    folder.waiting.delete(file);
    folder.known.set(file, stamp);
    return `${file}\t${stamp}\n`;
  }

  async function scan(): Promise<ApprovalScan> {
    const began = performance.now(), count = { read: 0 };
    since = began;
    let names: string[] = [];
    try { names = await readdir(base); } catch (error) { if (!gone(error)) throw error; }
    const graphs = names.filter((name) => NAME.test(name)), present = new Set(graphs);
    for (const graphId of folders.keys()) if (!present.has(graphId)) folders.delete(graphId);
    for (const graphId of graphs) {
      await breathe();
      const dir = join(base, graphId);
      let folder = folders.get(graphId);
      try {
        const now = statSync(dir);
        if (!now.isDirectory()) continue;
        if (folder?.settled && !folder.unreadable && folder.ino === now.ino && folder.mtime === now.mtimeMs) {
          for (const file of [...folder.waiting.keys()]) look(graphId, folder, file, count);
          continue;
        }
        if (!folder) folders.set(graphId, folder = { ino: 0, mtime: 0, settled: false, known: remembered(graphId), waiting: new Map(), unreadable: 0 });
        Object.assign(folder, { ino: now.ino, mtime: now.mtimeMs, settled: Math.abs(Date.now() - now.mtimeMs) > SETTLED_MS, unreadable: 0 });
        const files = (await readdir(dir)).filter((name) => name.endsWith('.json') && !name.endsWith('.decision.json') && NAME.test(name));
        let lines = '';
        for (const file of files) { lines += look(graphId, folder, file, count); await breathe(); }
        if (folder.known.size + folder.waiting.size > files.length) {
          const here = new Set(files);
          for (const map of [folder.known, folder.waiting]) for (const file of map.keys()) if (!here.has(file)) map.delete(file);
        }
        if (keep && lines) try { mkdirSync(join(base, INDEX_DIR), { recursive: true }); appendFileSync(join(base, INDEX_DIR, graphId), lines); } catch { /* as above */ }
      } catch (error) {
        if (gone(error)) folders.delete(graphId);
        else if (folder) { folder.settled = false; folder.unreadable++; }
        else folders.set(graphId, { ino: 0, mtime: 0, settled: false, known: new Map(), waiting: new Map(), unreadable: 1 });
      }
    }
    const all = [...folders.values()];
    return { runs: all.flatMap((folder) => [...folder.waiting.values()].map((entry) => entry.run)), unreadable: all.reduce((n, folder) => n + folder.unreadable, 0), read: count.read, durationMs: performance.now() - began };
  }
  return { scan };
}
