import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { redactSecretText } from '../../debug/secret-redaction.js';
import { opsNumber, policiesDir, withOpsValues } from '../ops-values/reader.js';
import type { Chunk } from './captain-live.js';
import { parseEnvelope, type WorkEnvelope } from './envelope.js';
import { takeSlot } from './ask-reader.js';
import { lockedHash, partsStay, selectLocked, type LockedCell, type LockedPart } from './green-measure.js';
export const PART_LIST_PATH = 'src/ux-sim/part-lists-proposal.json';
export const partListText = `Split each row of this contract into its PARTS. The list is fixed before the test scene is written: the scene must measure every "promise" part, and later a machine takes the product lines of each part out alone and the scene must turn red. So nothing the row promises may be missing, and nothing may be added that the row does not say.
- Every separate outcome, every named case, and every named number that is a rule of the product, is its own part. Words like all, each, every, any, 모든, 각각, 하나라도: one part that says «every member of <the exact set>», with the set written out or the product list named.
- kind "promise": what the product must do. kind "incident": a number, date, server or pull request that only tells how the old fault looked. kind "live": the row asks for a later measurement on the installed product, a real machine or a real service. kind "not-product": it speaks of tests, a refactoring, a document, a past investigation or the words "no shadow mode".
- Do not put a promise under another kind to make it easier. When in doubt it is a promise.
- A row (mostly U1, sometimes E1) that only names an event or an input and no outcome promises the outcome of C1 under exactly that event: write it as a promise part with that event and the exact outcome of C1. It is never "not-product".
- When it is not clear whether something is promised, take the wider reading.
- A boundary or an opposite case is a part only when the row names it, or when the promise is empty without it (a refusal needs one case that is let through; a limit needs one value on each side).
- "event": what is injected at the shipped entry point, exact input. "expect": the exact outcome, with values and counts, that tells it apart from: the old behaviour, always the new behaviour, nothing at all, only one of several.
- Two parts that one product line serves in the same way are one part.
- A cell with "have" already has a list, and "have.why" says what it left out. Give every part of "have.parts" back word for word, then add what is missing.
Run nothing.`;
export const partCheckText = `Below are contract rows and, for each, a list of parts made by somebody else. Look for only two faults. "missing": the row says something that the product must do and no part of kind promise covers it, or a promise was put under incident, live or not-product. "extra": a promise part that the row neither says nor needs. Be strict about missing. One fault makes the line below a «no»: name the contract row, "missing" or "extra", and what it is.`;
type Asked = { cell: string; rows: [string, string][]; /** the sealed list to add to, and what it left out */ have?: { seal: string; why: string; parts: LockedPart[] } };
type Answer = { cell: string; parts: LockedPart[] };
type Accepted = Asked & { parts: LockedPart[] };
const marker = '\nCELLS\n';

/** Ask for the parts a sealed list left out. The seal stays: what comes back can only add to it. */
export function askToGrow(list: readonly LockedCell[], cell: string, rows: [string, string][], why: string): Asked {
  const now = selectLocked(list, { [cell]: rows }).get(cell); if (!now || !why.trim()) throw new Error(now ? 'why the list must grow is not said' : `${cell} has no list for these rows`);
  return { cell, rows, have: { seal: now.sha256, why, parts: now.parts } };
}

export function makePartListChunk(input: { batch: string; captain: string; base: string; places: number; cells: Asked[]; size: number }): Chunk {
  if (!Number.isSafeInteger(input.size) || input.size < 1 || !Number.isSafeInteger(input.places) || input.places < 1) throw new Error('invalid piece size or places');
  if (new Set(input.cells.map(c => c.cell)).size !== input.cells.length || input.cells.some(c => !c.cell.trim() || !c.rows.length || new Set(c.rows.map(r => r[0])).size !== c.rows.length || c.rows.some(r => !r[0].trim() || !r[1].trim()))) throw new Error('invalid cells or rows');
  const policy = withOpsValues('fleet-conductor.yaml', parse(readFileSync(join(policiesDir(), 'fleet-conductor.yaml'), 'utf8'))) as { grid?: { lend?: { minutes?: unknown } } };
  const minutes = policy.grid?.lend?.minutes, tries = opsNumber('fleet-conductor.yaml#grid.reader_tries') + 1;
  if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes <= 0) throw new Error('invalid chunk time');
  const make = (cells: Asked[]): WorkEnvelope => ({ schema: 'grid-envelope@1', kind: 'part-lists', do: `${partListText}${marker}${JSON.stringify(cells)}\nWrite ${PART_LIST_PATH} as {"cells":[{"cell":"SC-1","parts":[{"row":"C1","part":"...","kind":"promise","event":"...","expect":"..."}]}]}. Commit only that file.`, verb: 'make', gives: 'code', done: [{ id: 'D1', text: 'Every row has its complete list of parts.' }], inputs: [], write: [PART_LIST_PATH], skills: [], brain: 'standard', limits: { minutes, gb: 4, tries }, result: 'commit', never: ['Do not write a scene or product code.'], ask: 'run-doctor' });
  const envelopes: WorkEnvelope[] = []; let remaining = input.cells.slice();
  while (remaining.length) {
    let take = Math.min(input.size, remaining.length), envelope = make(remaining.slice(0, take)), checked = parseEnvelope(envelope);
    while (!checked.ok && take > 1) { envelope = make(remaining.slice(0, --take)); checked = parseEnvelope(envelope); }
    if (!checked.ok) throw new Error(`invalid part-list envelope: ${checked.errors.join('; ')}`);
    envelopes.push(envelope); remaining = remaining.slice(take);
  }
  return { batch: input.batch, captain: input.captain, base: input.base, places: input.places, tries, envelopes };
}

/** The cells a part-list envelope asks for. */
export const listCells = (text: string): string[] => (JSON.parse(text.split(marker)[1]!.split('\n')[0]!) as Asked[]).map(c => c.cell);

export function partListErrors(asked: readonly Asked[], answer: unknown): string[] {
  const errors: string[] = [], input = answer && typeof answer === 'object' && !Array.isArray(answer) ? answer as { cells?: unknown } : {};
  if (!Array.isArray(input.cells)) return ['expected cells'];
  if (Object.keys(input).some(k => k !== 'cells')) errors.push('unexpected proposal field');
  const seen = new Set<string>();
  for (const item of input.cells) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) { errors.push('invalid cell'); continue; }
    const c = item as { cell?: unknown; parts?: unknown }, name = typeof c.cell === 'string' ? c.cell : '', spec = asked.find(x => x.cell === name);
    if (Object.keys(item).some(k => !['cell', 'parts'].includes(k))) errors.push(`unexpected cell field ${name}`);
    if (!spec) { errors.push(`unasked cell ${name}`); continue; }
    if (seen.has(name)) errors.push(`duplicate cell ${name}`); seen.add(name);
    if (!Array.isArray(c.parts)) { errors.push(`invalid parts ${name}`); continue; }
    const parts = new Set<string>(), covered = new Set<string>();
    for (const item of c.parts) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) { errors.push(`invalid part ${name}`); continue; }
      const p = item as Partial<LockedPart>;
      if (Object.keys(item).some(k => !['row', 'part', 'kind', 'event', 'expect'].includes(k))) errors.push(`unexpected part field ${name}`);
      if (typeof p.row !== 'string' || !spec.rows.some(r => r[0] === p.row)) { errors.push(`unasked row ${name} ${String(p.row)}`); continue; }
      if (typeof p.part !== 'string' || !p.part.trim() || !['promise', 'incident', 'live', 'not-product'].includes(p.kind ?? '') || typeof p.event !== 'string' || typeof p.expect !== 'string') { errors.push(`invalid part ${name} ${p.row}`); continue; }
      const key = JSON.stringify([p.row, p.part]); if (parts.has(key)) errors.push(`duplicate part ${name} ${p.row} ${p.part}`); parts.add(key); covered.add(p.row);
      if (p.kind === 'promise' && !(p.event.trim() && p.expect.trim())) errors.push(`promise without event or expectation ${name} ${p.row} ${p.part}`);
    }
    for (const [row] of spec.rows) if (!covered.has(row)) errors.push(`missing row ${name} ${row}`);
    if (spec.have && !errors.length && !partsStay(spec.have.parts, c.parts as LockedPart[])) errors.push(`a part of the sealed list is gone or changed ${name}`);
    else if (spec.have && !errors.length && c.parts.length <= spec.have.parts.length) errors.push(`nothing was added ${name}: ${spec.have.why}`);
  }
  for (const cell of asked) if (!seen.has(cell.cell)) errors.push(`missing cell ${cell.cell}`);
  return errors;
}

export function readPartLists(repo: string, base: string, commit: string, asked: readonly Asked[]): Accepted[] {
  if (!/^[0-9a-f]{40}$/u.test(base) || !/^[0-9a-f]{40}$/u.test(commit)) throw new Error('expected full commit ids');
  const git = (...args: string[]) => { const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' }); if (r.status !== 0) throw new Error('cannot read the body commit'); return r.stdout; };
  git('merge-base', '--is-ancestor', base, commit);
  const paths = git('diff', '--name-only', '--no-renames', '-z', base, commit).split('\0').filter(Boolean);
  if (paths.length !== 1 || paths[0] !== PART_LIST_PATH || !/^100(?:644|755) blob /u.test(git('ls-tree', commit, '--', PART_LIST_PATH))) throw new Error('the body changed another file or the proposal is not regular');
  const text = git('show', `${commit}:${PART_LIST_PATH}`); if (redactSecretText(text) !== text) throw new Error('the proposal contains secret text');
  const answer: unknown = JSON.parse(text), errors = partListErrors(asked, answer); if (errors.length) throw new Error(errors.join('; '));
  const data = answer as { cells: Answer[] };
  return asked.map(c => ({ ...c, parts: data.cells.find(x => x.cell === c.cell)!.parts }));
}

export function lockPartLists(file: string, accepted: readonly Accepted[], meta: { writtenBy: string; secondReader: string; now: Date }): string[] {
  if (!meta.writtenBy.trim() || !meta.secondReader.trim() || !Number.isFinite(meta.now.getTime())) throw new Error('writer, reader and time are required');
  const errors = partListErrors(accepted, { cells: accepted.map(c => ({ cell: c.cell, parts: c.parts })) }); if (errors.length) throw new Error(errors.join('; '));
  mkdirSync(dirname(file), { recursive: true }); const lock = `${file}.lock`;
  if (!takeSlot(lock)) throw new Error('the part-list lock is busy');
  try {
    const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
    if (text && !text.endsWith('\n')) throw new Error('the list ends in an incomplete line');
    const existing = text.split('\n').filter(Boolean).map(l => JSON.parse(l) as LockedCell);
    for (const row of existing) if (lockedHash(row) !== row.sha256) throw new Error(`locked hash mismatch ${row.cell}`);
    const added: string[] = [];
    for (const cell of accepted) {
      const was = selectLocked(existing, { [cell.cell]: cell.rows }).get(cell.cell);
      if (was?.sha256 !== cell.have?.seal) { if (!was) throw new Error(`${cell.cell} has no list to add to`); continue; }   // sealed already, or somebody added first
      const row: LockedCell = { cell: cell.cell, rows: cell.rows, parts: cell.parts, ...(cell.have ? { grows: cell.have.seal, why: cell.have.why } : {}), written_by: meta.writtenBy, second_reader: meta.secondReader, at: meta.now.toISOString(), sha256: '' }; row.sha256 = lockedHash(row);
      appendFileSync(file, `${JSON.stringify(row)}\n`); existing.push(row); added.push(row.cell);
    }
    return added;
  } finally { rmSync(lock, { recursive: true, force: true }); }
}
