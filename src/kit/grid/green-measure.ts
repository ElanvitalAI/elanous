// A locked list is an input to HQ, not a claim made by the body.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { opsNumber } from '../ops-values/reader.js';
import { keepsParts } from '../undo-records/store.js';
import { redactSecretText } from '../../debug/secret-redaction.js';
import { isLandedProduct, sampleCells } from './green-chunk.js';
import { measureOnHost, measureProposals, type MeasurePorts, type MeasurementResult, type Proposal } from '../undo-records/measure.js';
import type { execOnHost } from '../host-exec/index.js';

export type LockedPart = { row: string; part: string; kind: 'promise' | 'incident' | 'live' | 'not-product'; event: string; expect: string };
export type LockedCell = { cell: string; rows: [string, string][]; parts: LockedPart[]; written_by: string; second_reader: string; at: string; sha256: string; /** seal of the list this one adds parts to, and why it had to */ grows?: string; why?: string };
const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  return JSON.stringify(value);
};
export const lockedHash = (row: Pick<LockedCell, 'cell' | 'rows' | 'parts'>) => createHash('sha256').update(canonical({ cell: row.cell, rows: row.rows, parts: row.parts })).digest('hex');

/** What makes a locked cell impossible to measure whatever a body does. Only a promise is measured, so only a promise needs its event and what is expected. */
const unusable = (c: LockedCell): string | null => {
  const seen = new Set<string>();
  for (const p of c.parts) {
    if (p.kind === 'promise' && !(p.event?.trim() && p.expect?.trim())) return `a promise without an event or an expectation: ${p.row} ${p.part}`;
    if (seen.has(key(c.cell, p.row, p.part))) return `the same part twice: ${p.row} ${p.part}`;
    seen.add(key(c.cell, p.row, p.part));
  }
  return c.parts.some(p => p.kind === 'promise') ? null : 'no promise to measure';
};

const asText = (p: LockedPart) => ({ text: JSON.stringify([p.row, p.part, p.kind, p.event, p.expect]) });
/** Every part of the list before is still there, word for word and of the same kind. */
export const partsStay = (before: readonly LockedPart[], after: readonly LockedPart[]): boolean => keepsParts(before.map(asText), after.map(asText));
const adds = (was: LockedCell, row: LockedCell): boolean => row.grows === was.sha256 && !!row.why?.trim() && lockedHash(was) === was.sha256 && lockedHash(row) === row.sha256 && row.parts.length > was.parts.length && partsStay(was.parts, row.parts);

/** The first seal of each exact contract wins; a later contract selects its own first seal. A list may only grow: a later seal of the same contract counts when it
 *  names the seal it adds to, says why, and leaves every part of it in place.
 *  `now` = the contract rows as they stand: a cell whose text has no seal yet gets none, whatever older text was sealed. */
export function selectLocked(list: readonly LockedCell[], now: Readonly<Record<string, readonly (readonly string[])[]>> = {}): Map<string, LockedCell> {
  const versions = new Map<string, LockedCell>(), selected = new Map<string, LockedCell>();
  for (const row of list) {
    const id = JSON.stringify([row.cell, row.rows]);
    const was = versions.get(id); if (!was || adds(was, row)) versions.set(id, row);
    selected.set(row.cell, versions.get(id)!);
  }
  for (const [cell, rows] of Object.entries(now)) { const seal = versions.get(JSON.stringify([cell, rows])); if (seal) selected.set(cell, seal); else selected.delete(cell); }
  return selected;
}

/** Cells that share product files stay together up to the size of a piece. */
export function makePieces(names: readonly string[], list: readonly LockedCell[], files: Readonly<Record<string, readonly string[]>>, size = opsNumber('grid-green-measure.yaml#piece_cells'), most = opsNumber('grid-green-measure.yaml#piece_promises'), now: Readonly<Record<string, readonly (readonly string[])[]>> = {}) {
  if (![size, most].every(n => Number.isInteger(n) && n > 0)) throw new Error('invalid piece size');
  const first = selectLocked(list, now);
  const omitted: { cell: string; reason: string }[] = [], valid: LockedCell[] = [];
  for (const cell of new Set(names)) {
    const row = first.get(cell);
    if (!row) omitted.push({ cell, reason: 'missing locked row' });
    else if (lockedHash(row) !== row.sha256) omitted.push({ cell, reason: 'locked hash mismatch' });
    else if (unusable(row)) omitted.push({ cell, reason: unusable(row)! });
    else if (!Object.hasOwn(files, cell)) omitted.push({ cell, reason: 'product files unknown' });
    else { const { grows: _grows, why: _why, ...list } = row; valid.push(list); }
  }
  const groups: LockedCell[][] = [];
  for (const row of valid) {
    const paths = new Set(files[row.cell] ?? []);
    const matches = groups.filter(g => g.some(c => (files[c.cell] ?? []).some(p => paths.has(p))));
    const group = matches[0] ?? [];
    if (!matches.length) groups.push(group);
    group.push(row);
    for (const other of matches.slice(1)) { group.push(...other); groups.splice(groups.indexOf(other), 1); }
  }
  // Cells of the same product files go together as far as a piece holds them. On the real list two hundred cells hang together
  // over a few files; a piece measures only and changes no product file, so such a group can be cut.
  // The time of a piece goes with its promises, not with its cells. A cell with more promises than a piece holds stands alone: a cell is measured whole or not at all.
  const promises = (cells: readonly LockedCell[]) => cells.reduce((n, c) => n + c.parts.filter(p => p.kind === 'promise').length, 0);
  const fits = (a: readonly LockedCell[], b: readonly LockedCell[]) => a.length + b.length <= size && promises(a) + promises(b) <= most;
  const pieces: LockedCell[][] = [];
  for (const group of groups) {
    const whole = fits(group, []);
    if (whole && pieces.length && fits(pieces.at(-1)!, group)) { pieces.at(-1)!.push(...group); continue; }
    group.forEach((c, n) => { if (n && fits(pieces.at(-1)!, [c])) pieces.at(-1)!.push(c); else pieces.push([c]); });
  }
  return { pieces, omitted };
}

export type Unmeasured = { cell: string; row: string; part: string; reason: string };
export type StoredPart = { cell: string; row: string; part: string; without: string };
const key = (cell: string, row: string, part: string) => JSON.stringify([cell, row, part]);
/** Use landed objects already on this server. An unusable patch is never handed to a body as if it applied. */
export function landedReversePatch(repo: string, base: string, landed: string): string | null {
  if (!/^[a-f0-9]{40}$/u.test(base) || !/^[a-f0-9]{40}$/u.test(landed)) throw new Error('expected full commit ids');
  const run = (args: string[], input?: string, index?: string) => spawnSync('git', ['-C', repo, ...args], { input, encoding: 'utf8', timeout: 120_000, maxBuffer: 32 * 1024 * 1024, env: index ? { ...process.env, GIT_INDEX_FILE: index } : process.env });
  if (run(['merge-base', '--is-ancestor', landed, base]).status !== 0) return null;
  const names = run(['diff-tree', '--no-commit-id', '--name-only', '-r', '--no-renames', '-z', `${landed}^`, landed]);
  if (names.status !== 0) return null;
  const paths = names.stdout.split('\0').filter(p => p && isLandedProduct(p));
  if (!paths.length) return null;
  const patch = run(['--literal-pathspecs', 'diff', '--binary', '--no-renames', landed, `${landed}^`, '--', ...paths]);
  if (patch.status !== 0 || !patch.stdout || /^(?:rename |copy |new file mode |deleted file mode |old mode |new mode |GIT binary patch|Binary files )/mu.test(patch.stdout) || /^\+(?!\+\+).*\b(?:throw\b|process\s*\.\s*exit\b)/mu.test(patch.stdout)) return null;
  const dir = mkdtempSync(join(tmpdir(), 'grid-index-'));
  try {
    const index = join(dir, 'index');
    if (run(['read-tree', base], undefined, index).status !== 0) return null;
    return run(['apply', '--cached', '--check', '--recount', '-'], patch.stdout, index).status === 0 ? patch.stdout : null;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** Reject extras and omissions rather than trusting the body to describe completeness. */
export function checkParts(locked: readonly LockedCell[], proposals: readonly Proposal[], missing: readonly Unmeasured[], stored: readonly StoredPart[] = []): string[] {
  const want = new Map<string, LockedPart>();
  const errors: string[] = [];
  const cells = new Set<string>();
  for (const cell of locked) {
    if (cells.has(cell.cell)) errors.push(`duplicate cell ${cell.cell}`);
    cells.add(cell.cell);
    if (lockedHash(cell) !== cell.sha256) errors.push(`locked hash mismatch ${cell.cell}`);
    for (const part of cell.parts) {
      const k = key(cell.cell, part.row, part.part);
      if (want.has(k)) errors.push(`duplicate locked part ${cell.cell} ${part.row} ${part.part}`);
      if (!cell.rows.some(r => r[0] === part.row)) errors.push(`missing locked row ${cell.cell} ${part.row}`);
      want.set(k, part);
    }
  }
  const seen = new Set<string>();
  const add = (cell: string, row: string, part: string, measured: boolean) => {
    const k = key(cell, row, part), spec = want.get(k);
    if (!spec) errors.push(`extra part ${cell} ${row} ${part}`);
    else if (measured && spec.kind !== 'promise') errors.push(`not a promise ${cell} ${row} ${part}`);
    if (seen.has(k)) errors.push(`duplicate part ${cell} ${row} ${part}`);
    seen.add(k);
  };
  for (const item of stored) add(item.cell, item.row, item.part, true);
  for (const proposal of proposals) {
    const row = locked.find(c => c.cell === proposal.cell)?.rows.find(r => r[0] === proposal.row);
    if (!row || row[1] !== proposal.text) errors.push(`wrong row ${proposal.cell} ${proposal.row}`);
    for (const part of proposal.parts) add(proposal.cell, proposal.row, part.text, true);
  }
  for (const item of missing) { add(item.cell, item.row, item.part, false); if (!item.reason.trim()) errors.push(`missing reason ${item.cell} ${item.row} ${item.part}`); }
  for (const [k, part] of want) if (!seen.has(k)) errors.push(`missing part ${JSON.parse(k).join(' ')} (${part.kind})`);
  return errors.map(redactSecretText);
}

/** Measurements come from the captain's runner, never from a body receipt. */
export function measurePiece(input: { repo: string; stateRoot: string; commit: string; locked: readonly LockedCell[]; proposals: readonly Proposal[]; missing: readonly Unmeasured[]; stored?: readonly StoredPart[] }, ports: MeasurePorts) {
  const errors = checkParts(input.locked, input.proposals, input.missing, input.stored);
  if (errors.length) return { errors, results: [] as MeasurementResult[], whole: [] as string[], left: [] as Unmeasured[] };
  const results = measureProposals({ repo: input.repo, stateRoot: input.stateRoot, commit: input.commit, rows: input.proposals, noStore: true, server: 'measuring server' }, ports);
  const left: Unmeasured[] = input.missing.filter(m => input.locked.find(c => c.cell === m.cell)?.parts.some(p => p.row === m.row && p.part === m.part && p.kind === 'promise')).map(m => ({ ...m, reason: redactSecretText(m.reason) }));
  for (const item of input.stored ?? []) if (item.without !== 'red') left.push({ cell: item.cell, row: item.row, part: item.part, reason: 'stored measurement was not red' });
  for (const result of results) if (result.record.without !== 'red') left.push({ cell: result.record.cell, row: result.record.row, part: result.record.part, reason: redactSecretText(result.reason || 'other') });
  const whole = input.locked.filter(c => c.parts.some(p => p.kind === 'promise') && !left.some(x => x.cell === c.cell)).map(c => c.cell);
  return { errors, results, whole, left };
}

/** HQ repeats complete cells on a different server. Failure or disagreement returns the whole piece. */
export function recheckPiece(input: { repo: string; stateRoot: string; commit: string; captainHost: string; checkHost: string; proposals: readonly Proposal[]; results: readonly MeasurementResult[]; whole: readonly string[] }, execute?: typeof execOnHost, count = opsNumber('grid-green-measure.yaml#sample_cells')): { ok: boolean; sampled: string[]; reason: string } {
  if (!input.captainHost || !input.checkHost || input.captainHost === input.checkHost) return { ok: false, sampled: [], reason: 'a different server is required' };
  if (!Number.isInteger(count) || count < 1) return { ok: false, sampled: [], reason: 'invalid sample size' };
  if (!/^[0-9a-f]{40}$/u.test(input.commit)) return { ok: false, sampled: [], reason: 'invalid commit' };
  const sampled = sampleCells(input.commit, input.whole, count);
  if (!sampled.length) return { ok: false, sampled, reason: 'no whole cell to sample' };
  const rows = input.proposals.filter(p => sampled.includes(p.cell));
  const expected = rows.flatMap(r => r.parts.map(p => key(r.cell, r.row, p.text)));
  const first = input.results.filter(r => sampled.includes(r.record.cell));
  if (!expected.length || first.length !== expected.length || expected.some(k => first.filter(r => key(r.record.cell, r.record.row, r.record.part) === k && r.record.without === 'red').length !== 1)) return { ok: false, sampled, reason: 'sample is not fully measured' };
  try {
    const second = measureOnHost({ repo: input.repo, stateRoot: input.stateRoot, rows, host: input.checkHost, evidenceOf: () => undefined, commit: input.commit, noStore: true }, execute);
    const same = second.length === first.length && second.every(r => {
      const before = first.find(f => key(f.record.cell, f.record.row, f.record.part) === key(r.record.cell, r.record.row, r.record.part));
      const sameFiles = (a: Record<string, string>, b: Record<string, string>) => !!a && !!b && Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(k => a[k] === b[k]);
      return before && before.record.scene === r.record.scene && before.record.rowHash === r.record.rowHash && before.record.patch === r.record.patch && sameFiles(before.record.sceneFiles, r.record.sceneFiles) && sameFiles(before.record.productFiles, r.record.productFiles) && before.record.without === r.record.without && JSON.stringify(before.record.number ?? null) === JSON.stringify(r.record.number ?? null);
    });
    return { ok: !!same, sampled, reason: same ? 'sample agrees' : 'sample differs' };
  } catch { return { ok: false, sampled, reason: 'sample not measured' }; }
}
