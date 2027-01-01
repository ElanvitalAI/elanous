// A cell whose scene proof waits for DIRECTOR, for its readers or for a new run was refused with «the reader does not see it measured»,
// so its owner looked at the scene, where nothing is missing. The refusal says as well what the scene proof waits for.
import { missingCheck } from '../../../kit/requirement-judge/scene-row-review.js';
import type { SimWorldScenario } from '../types.js';
import { withSceneProofs } from './GREEN-BY-SCENE-PROOF.js';

const ROW = 'C1: '; // what the refusal said before of each row that has no answer
const run = withSceneProofs(async ({ yellow, green, rows, want }) => {
  const proof = { kind: 'sim', ref: 'supervisors/SETTLED-FORMULA-ONE', status: 'exists' } as const, claim = 'The approval keeps the evidence';
  const guarded = { claim, rowsUnseen: true, instead: { core: [{ id: 'C1', claim, security4: 'data-loss' as const, proof }] } };
  const both = (why: readonly string[], words: RegExp): boolean => why.some(line => line.includes(ROW) && words.test(line));
  const person = await yellow('waits-for-director', /waits for DIRECTOR's reading/u, guarded);
  // Since #64935 such a cell is refused for this alone: nothing is said of the scene, where nothing is missing.
  want('only the wait is said, and nothing of the scene', person.why.length > 0 && person.why.every(line => /waits for DIRECTOR's reading/u.test(line) && !line.includes(ROW)), person.why);
  const reading = await yellow('waits-for-its-readers', /not read yet/u, { rowsUnseen: true, onlyProof: true });
  want('a proof that nobody read is named', both(reading.why, /not read yet/u), reading.why);
  // «the scene needs a check» sent people to scenes that were whole. RED-BEFORE-IS-NO-CONDITION shows the word in a whole round.
  const word = (state: string, next?: string): string => missingCheck(['C1', 'U1'], { state, ...(next ? { next } : {}) });
  want('no check is called missing while the proof waits for its reading or a new run', word('waits', 'read') === '' && word('waits', 'prove') === '' && word('waits') === '', [word('waits', 'read'), word('waits', 'prove'), word('waits')]);
  want('it is still named where no proof waits, and where the scene itself is to be repaired', ['none', 'refused'].every(s => word(s) === ' — the scene needs a check that measures C1, U1') && word('waits', 'repair') === word('none') && missingCheck([], { state: 'none' }) === '', [word('none'), word('waits', 'repair')]);
  await yellow('nothing-in-the-scene', /critical|C1/u, { rowsUnseen: true, readers: [rows({ C1: 'critical' }, 'C1'), rows({ C1: 'critical' }, 'C1')] });
  await green('a-good-proof-needs-no-reason', { rowsUnseen: true });
});

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'THE-HIDDEN-REASON-IS-SAID', title: 'A refusal says what the scene proof waits for', run },
];
