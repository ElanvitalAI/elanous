import { cellNames } from '../cell-link.js';
import { cellOwners } from '../../release-loop/feature-store.js';
import type { OpenPrRecord } from '../../kit/gh-governor/open-pr-snapshot.js';
import { proofAsks, type ProofFacts } from './proof-only.js';

/** What the PR says about itself and what the board knows of the cells it names. Whatever cannot be read is left out: it stops nobody. */
export function proofFacts(root: string, head: string, record: OpenPrRecord | undefined): Pick<ProofFacts, 'body' | 'names' | 'cells'> | null {
  if (!record || record.headRefOid !== head || typeof record.title !== 'string' || typeof record.body !== 'string') return null;
  const body = record.body, names = cellNames({ title: record.title, body });
  return { body, names, cells: cellOwners(names, root) };
}

/** Which heads set aside as «proof only» still are. A head keeps the files it was set aside for, so no file is read again: only the body and the cell can
 *  have changed, and the board is read once for all of them. */
export function proofStands(root: string, rows: readonly { pr: number; record: OpenPrRecord }[], config: Pick<ProofFacts, 'exemptKinds' | 'exemptIds'>): ReadonlySet<number> {
  const said = rows.flatMap(({ pr, record }) => typeof record.title === 'string' && typeof record.body === 'string'
    ? [{ pr, body: record.body, names: cellNames({ title: record.title, body: record.body }) }] : []);
  const board = new Map(cellOwners([...new Set(said.flatMap(s => s.names))], root).map(cell => [cell.id, cell]));
  return new Set(said.filter(s => proofAsks({ ...config, body: s.body, names: s.names, cells: s.names.flatMap(id => board.get(id) ?? []) })).map(s => s.pr));
}
