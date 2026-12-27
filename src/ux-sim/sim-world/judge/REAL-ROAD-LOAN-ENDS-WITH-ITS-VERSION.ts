import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { KEEPER, withSceneProofs } from './GREEN-BY-SCENE-PROOF.js';

// A failed external board write leaves the real runTick's loan behind. Read the
// append-only record, rather than inferring settlement from the board status.
const run = withSceneProofs(async ({ example, want, at: { born, otherFunction } }) => {
  const time = (minutes: number) => new Date(born + 3_600_000 + minutes * 60_000).toISOString();
  type Row = { kind: string; cell: string; at: string; version?: string; signedAt?: string; outcome?: string };
  const snapshots: Row[][] = [];
  await example('real-road-loan', {
    proof: { reverted: [KEEPER] }, at: otherFunction, now: time(0), failSign: true, version: '9.9.8',
    later: [{ now: time(5), version: '9.9.9' }, { now: time(11) }],
    observe: (root, round) => {
      try { snapshots[round] = readFileSync(join(root, 'undo-records', 'signed-without-a-run.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)); }
      catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; snapshots[round] = []; }
    },
  });
  const [initial = [], before = [], after = []] = snapshots;
  const old = initial.find(row => row.kind === 'signed' && row.version === '9.9.8');
  const current = before.find(row => row.kind === 'signed' && row.version === '9.9.9');
  want('the failed signature produced its own old-version loan', !!old, snapshots);
  want('before ten minutes the old loan has no settlement', !!old && !before.some(row => row.kind === 'settled' && row.cell === old.cell && row.signedAt === old.at), snapshots);
  want('today gets a distinct loan while the old one remains open', !!old && !!current && current.cell === old.cell && current.at !== old.at && before.filter(row => row.kind === 'signed').length === 2, snapshots);
  want('after eleven minutes the missing old board settles that very loan as not-signed', !!old && after.some(row => row.kind === 'settled' && row.cell === old.cell && row.signedAt === old.at && row.outcome === 'not-signed' && row.at === time(11)), snapshots);
  want('the current loan remains unsettled', !!current && !after.some(row => row.kind === 'settled' && row.cell === current.cell && row.signedAt === current.at), snapshots);
});

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'REAL-ROAD-LOAN-ENDS-WITH-ITS-VERSION', title: 'An unsigned loan ends on its own version', run }];
