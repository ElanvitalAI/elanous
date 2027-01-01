// GREEN-COMMAND — the facts of ./green-state.ts, read at HQ. A round asks git once for each kind of thing and never once for a cell: 6,300 cells and one
// git call each would take an hour. What only grows (which folders a pull request changed) is remembered by the commit it was read up to.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { activeHolds, holdEventsPath, readHoldEvents, readHolds } from '../../hold-ledger/hold-ledger.js';
import { copiedRows, copiedRowsWhy } from '../goal-contract/copied-rows.js';
import type { Measurement } from '../undo-records/assessment.js';
import { sealedOnly } from '../undo-records/seal.js';
import { readUndoStore, rowTextHash } from '../undo-records/store.js';
import { isLandedProduct } from './green-chunk.js';
import { contractRows } from './green-rows.js';
import { selectLocked, type LockedCell } from './green-measure.js';
import { greenState, type CellFact, type GreenFacts, type PartFact, type RowFact, type State } from './green-state.js';

export interface BoardCell { readonly id: string; readonly status: string; readonly body?: string; readonly evidence?: string; readonly contract?: unknown }
export interface GreenSources {
  readonly repo: string; /** full commit of main */ readonly main: string; /** has the holds and the last look of the judge */ readonly stateRoot: string; /** has the stamps */ readonly stampRoot: string; /** this reader's own memory */ readonly memory: string;
  readonly board: () => readonly BoardCell[]; /** the locked part lists, one cell in a line */ readonly locked: string;
  /** open pull requests with their files, written beside the round · older than `prsMaxMs` = not known */ readonly prs: string; readonly prsMaxMs: number;
  /** words in the reason of a hold that waits for a measurement, not for a person */ readonly measures?: readonly string[];
}

const git = (repo: string, args: readonly string[], input?: string): Buffer => {
  const r = spawnSync('git', ['-C', repo, ...args], { ...(input === undefined ? {} : { input }), timeout: 180_000, maxBuffer: 1 << 29 });
  if (r.status !== 0 && !(args[0] === 'grep' && r.status === 1)) throw new Error(`git ${args[0]}: ${String(r.stderr).trim().slice(-160)}`);
  return r.stdout;
};
const sha = (x: string | Buffer): string => createHash('sha256').update(x).digest('hex');
const remember = (path: string, value: unknown): void => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(`${path}.${process.pid}.tmp`, JSON.stringify(value)); renameSync(`${path}.${process.pid}.tmp`, path); };
const folderOf = (file: string): string => file.split('/').slice(0, /^(?:src\/kit|apps)\//u.test(file) ? 3 : 2).join('/');

/** Contents of many files of one commit, with one process. A file that is not there is absent from the answer. */
export function filesAt(repo: string, commit: string, paths: readonly string[]): Map<string, Buffer> {
  const found = new Map<string, Buffer>(); if (!paths.length) return found;
  const out = git(repo, ['cat-file', '--batch'], paths.map(p => `${commit}:${p}\n`).join('')); let at = 0;
  for (const path of paths) {
    const end = out.indexOf(10, at), head = out.toString('utf8', at, end), size = /^[0-9a-f]+ blob (\d+)$/u.exec(head); at = end + 1;
    if (size) { found.set(path, out.subarray(at, at + Number(size[1]))); at += Number(size[1]) + 1; }
  }
  return found;
}

/** Every scene the packs of a commit name. */
export function scenesAt(repo: string, commit: string): Set<string> {
  const scenes = new Set<string>();
  for (const line of git(repo, ['grep', '-E', '(^|[-{,[:space:]])id:', commit, '--', 'src/ux-sim/worlds']).toString('utf8').split('\n')) {
    const m = /src\/ux-sim\/worlds\/(?:packs\/([\w-]+)\/[^:]*|sim-world-([\w-]+)\.yaml):(.*)$/u.exec(line); if (!m) continue;
    const id = /(?:^|[-{,\s])id:\s*['"]?([\w-]+)/u.exec(m[3]!); if (id) scenes.add(`${m[1] ?? m[2]}/${id[1]}`);
  }
  return scenes;
}

/** Pull request → the folder most of its product files are in. */
export function foldersOf(repo: string, main: string, memory: string): Record<string, string> {
  const path = join(memory, 'folders.json'); let old: { head: string; of: Record<string, string> } = { head: '', of: {} };
  try { old = JSON.parse(readFileSync(path, 'utf8')) as typeof old; } catch { /* read from the start */ }
  if (old.head === main) return old.of;
  const goesOn = !!old.head && spawnSync('git', ['-C', repo, 'merge-base', '--is-ancestor', old.head, main]).status === 0, of = goesOn ? { ...old.of } : {};
  let pr = '', count = new Map<string, number>(); const seal = (): void => { const most = [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]; if (pr && most) of[pr] = most[0]; };
  for (const line of git(repo, ['log', '--format=%x01%s', '--name-only', goesOn ? `${old.head}..${main}` : main]).toString('utf8').split('\n')) {
    if (line.startsWith('\u0001')) { seal(); pr = /\(#(\d{3,6})\)\s*$/u.exec(line)?.[1] ?? ''; count = new Map(); } else if (line && isLandedProduct(line)) count.set(folderOf(line), (count.get(folderOf(line)) ?? 0) + 1);
  }
  seal(); remember(path, { head: main, of }); return of;
}

/** Which records still say something about main: the scene, its settings and the product files are the same text. */
export function standing(repo: string, main: string, records: readonly Measurement[]): Set<Measurement> {
  const files = [...new Set(records.flatMap(r => [...Object.keys(r.sceneFiles), ...Object.keys(r.productFiles)]).map(k => k.split('#')[0]!))], text = filesAt(repo, main, files), now = new Map([...text].map(([p, t]) => [p, sha(t)])), packs = new Map<string, Map<string, string>>();
  const setting = (key: string): string | undefined => {
    const [path, id] = key.split('#') as [string, string], rows = packs.get(path) ?? new Map<string, string>();
    if (!packs.has(path)) { packs.set(path, rows); const t = text.get(path); if (t) for (const row of (parse(t.toString('utf8')) as { scenarios?: { id?: string }[] } | null)?.scenarios ?? []) if (row.id) rows.set(row.id, sha(JSON.stringify(row))); }
    return rows.get(id);
  };
  const same = (h: Readonly<Record<string, string>>): boolean => Object.keys(h).length > 0 && Object.entries(h).every(([k, v]) => (k.includes('#') ? setting(k) : now.get(k)) === v);
  return new Set(records.filter(r => same(r.sceneFiles) && same(r.productFiles)));
}

const PERSON = /돈|고객|실기기|비밀|삭제|money|customer|real device|secret|deletion/iu, WANTS_RECEIPT = /receipt|focused|main run|영수/iu;
export function readFacts(s: GreenSources, now: number): GreenFacts {
  const unavailable: string[] = [], ask = <T>(name: string, read: () => T, none: T): T => { try { return read(); } catch (e) { unavailable.push(`${name} (${String(e instanceof Error ? e.message : e).slice(0, 120)})`); return none; } };
  const board = ask<readonly BoardCell[]>('the board', () => { const b = s.board(); if (!b.length) throw new Error('it is empty'); return b; }, []);
  const store = ask('the stamps', () => { const read = readUndoStore(s.stampRoot).records; if (!read.length) throw new Error(existsSync(join(s.stampRoot, 'undo-records/records.jsonl')) ? 'the file is there and holds none' : 'no stamp was ever made here: the first one opens this'); const all = sealedOnly(s.stampRoot, read).records; if (!all.length) throw new Error('none of them has a seal that holds'); return { all, holds: standing(s.repo, s.main, all) }; }, { all: [] as readonly Measurement[], holds: new Set<Measurement>() });
  const sealed = ask<readonly LockedCell[]>('the part lists', () => readFileSync(s.locked, 'utf8').split('\n').filter(l => l.trim()).map(l => JSON.parse(l) as LockedCell), []);
  const holds = ask('the holds', () => { const file = holdEventsPath(s.stateRoot); if (existsSync(file) && readFileSync(file, 'utf8').split('\n').filter(Boolean).length !== readHoldEvents(s.stateRoot).length) throw new Error('a line is broken'); return activeHolds(readHolds(s.stateRoot, new Date(now)), new Date(now)).filter(h => PERSON.test(h.reason) || h.stops !== 'signature' && !s.measures?.some(m => h.reason.includes(m))); }, []);
  const scenes = ask('the scenes on main', () => scenesAt(s.repo, s.main), new Set<string>()), folders = ask('the history of main', () => foldersOf(s.repo, s.main, s.memory), {});
  // Without the judge's last look a cell waits instead of asking for a receipt. Without the pull requests a missing scene is «not known». Neither holds the others.
  const judge = new Map<string, string>(); try { const t = JSON.parse(readFileSync(join(s.stateRoot, 'loop-agents/judge-butler/last-tick.json'), 'utf8')) as Record<'notSigned' | 'signRefused', { cell: string; why: string }[] | undefined>; for (const r of [...t.notSigned ?? [], ...t.signRefused ?? []]) judge.set(r.cell, r.why); } catch { /* nobody looked */ }
  let prsOf: Map<string, number[]> | null = null;
  try {
    if (now - statSync(s.prs).mtimeMs > s.prsMaxMs) throw new Error('old'); prsOf = new Map();
    for (const pr of JSON.parse(readFileSync(s.prs, 'utf8')) as { number: number; files: readonly string[] }[]) for (const f of pr.files) for (const key of [/worlds\/packs\/([\w-]+)\/([\w-]+)\.ya?ml$/u.exec(f)?.slice(1).join('/') ?? '', /src\/ux-sim\/.*?([\w-]+)\.ts$/u.exec(f)?.[1] ?? '']) if (key) prsOf.set(key, [...prsOf.get(key) ?? [], pr.number]);
  } catch { prsOf = null; }
  const latest = new Map<string, Measurement>(); for (const r of store.all) { const k = JSON.stringify([r.cell, r.row, r.part, r.rowHash]), was = latest.get(k); if (!was || !store.holds.has(was) || store.holds.has(r)) latest.set(k, r); }
  const yellow = board.filter(c => c.status === 'yellow'), copies = copiedRows(board);
  // The same choice as the measuring makes (selectLocked): the seal of the contract as it stands now.
  const contracts = new Map(yellow.map(c => [c.id, contractRows(c.contract)])), lists = selectLocked(sealed, Object.fromEntries([...contracts].map(([id, rows]) => [id, rows.map(r => [r.id, r.text])])));
  const cells = yellow.map((c): CellFact => {
    const hold = holds.find(h => h.cells.includes(c.id) || h.cells.includes('*') && PERSON.test(h.reason)), list = lists.get(c.id);
    const folder = new Map<string, number>(); for (const m of (c.evidence ?? '').matchAll(/#(\d{3,6})\b/gu)) { const f = folders[m[1]!]; if (f) folder.set(f, (folder.get(f) ?? 0) + 1); }
    let unlisted = false;
    const rows = contracts.get(c.id)!.map((r): RowFact => {
      const text = list?.rows.find(x => x[0] === r.id)?.[1], known = text !== undefined && rowTextHash(text) === rowTextHash(r.text); if (!known) unlisted = true;
      const parts = !known ? [] : list!.parts.filter(p => p.row === r.id && p.kind === 'promise').map((p): PartFact => {
        const m = latest.get(JSON.stringify([c.id, r.id, p.part, rowTextHash(r.text)])), holdsNow = !!m && store.holds.has(m);
        return { measured: !!m, proven: holdsNow && m.without === 'red', stale: !!m && !holdsNow, greenWithout: holdsNow && m.without === 'green' };
      });
      const id = r.ref.split('/')[1] ?? '', prs = prsOf?.get(r.ref) ?? prsOf?.get(id) ?? [];
      return { id: r.id, scene: r.ref, onMain: scenes.has(r.ref), prs, ...(prsOf ? {} : { prsUnknown: true as const }), parts, ...(r.security4 ? { security4: r.security4 } : {}) };
    });
    return { id: c.id, status: c.status, organ: [...folder].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? '', guarded: !!hold, copied: copiedRowsWhy(c, board, copies) !== null, rows, ...(unlisted && rows.length ? { unlisted: true as const } : {}), receipt: WANTS_RECEIPT.test(judge.get(c.id) ?? ''), ...(judge.has(c.id) ? { judgeSaid: judge.get(c.id)!.slice(0, 160) } : {}) };
  });
  return { main: s.main, cells, unavailable };
}
/** One look at the whole board. */
export function readGreenState(s: GreenSources, now: number): State { const from = performance.now(), state = greenState(readFacts(s, now), now); return { ...state, tookMs: Math.round(performance.now() - from) }; }
