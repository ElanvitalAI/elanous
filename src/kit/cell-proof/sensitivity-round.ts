import { readFileSync } from 'node:fs';
import { gitAt } from '../../git-fs/smart-run.js';
import type { CellIn, PrFacts } from '../../judge-butler/done-when.js';
import type { GoalContract } from '../goal-contract/index.js';
import { sealedOnly } from '../undo-records/seal.js';
import { contractHash, proofsFile } from './index.js';
import { sensitivityEvidence, sensitivityPromiseHash, type SensitivityRecord } from './sensitivity-reading.js';

/** Read once per judge round, and never use older evidence after an unreadable record. */
export function sensitivityRound(repo: string, main: string, root: string) {
  let records: SensitivityRecord[] = [];
  try {
    const text = readFileSync(proofsFile(root), 'utf8');
    const parsed = text.split('\n').filter(Boolean).map(line => JSON.parse(line));
    const sealed = sealedOnly(root, parsed);
    if (sealed.unsealed) throw new Error('unsealed proof ledger');
    records = sealed.records.filter((r): r is SensitivityRecord & { seal: string } => r?.kind === 'sensitivity-reading');
  } catch { records = []; }
  const git = gitAt(repo);
  return (cell: CellIn, contract: GoalContract, facts: readonly PrFacts[]): SensitivityRecord | null => {
    try {
      if (!facts.length || facts.some(f => !f.merged || !f.landedHead || !f.files || f.landingFilesUnread)) return null;
      const landings = facts.map(f => f.landedHead!);
      if (landings.some(c => git(['merge-base', '--is-ancestor', c, main]).status !== 0)) return null;
      const r = records.filter(x => x.cell === cell.id).at(-1);
      return r && r.promiseHash === sensitivityPromiseHash(cell, contract) && sensitivityEvidence(git, cell.id, contract, contractHash(contract), landings, r) ? r : null;
    } catch { return null; }
  };
}

export const sensitivityNote = (r: SensitivityRecord): string => `not sensitive: ${r.readers.map(x => `${x.brain} (${x.conversation}) ${x.commit} ${x.file}: ${x.line}`).join('; ')}`;
