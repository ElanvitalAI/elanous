import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { keptForPerson, readByDirector, reviewIsClear } from './director-read.js';
import { loadLandTrainPolicyFile } from './live.js';
import { parseLandTrainPolicy } from './plan.js';

const dirs: string[] = [], head = 'a1b2c3d4e5f6'.padEnd(40, '0'), other = 'f'.repeat(40);
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const seat = (...rows: string[][]) => {
  const root = mkdtempSync(join(tmpdir(), 'read-')); dirs.push(root); mkdirSync(join(root, 'seats', 'OP'), { recursive: true });
  writeFileSync(join(root, 'seats', 'OP', 'DECISIONS-OP.tsv'), rows.map(r => ['2026-12-24T02:00:00Z', ...r].join('\t')).join('\n') + '\n'); return join(root, 'seat-state');
};
const D = 'DIRECTOR', yes = ['REVIEW-7-EDGE', '@a1b2c3d4e5f6 Read all.', D, D];

test('only DIRECTOR\'s own standing row for this very head is a reading', () => {
  const said = (...rows: string[][]) => readByDirector(seat(...rows), 7, head);
  expect(said(yes)).toBe(true);
  expect(said(['REVIEW-7-EDGE', '@a1b2c3d4e5f6 Read all.', D])).toBe(true);
  for (const row of [['REVIEW-70-EDGE', yes[1]!, D, D], ['REVIEW-7-CARRY', yes[1]!, D, D], ['REVIEW-7-PROOF-OK', yes[1]!, D, D], ['REVIEW-7-EDGE', yes[1]!, 'a43d', 'OP'], ['REVIEW-7-EDGE', yes[1]!, D, 'DIRECTOR(a43d)'],
    ['REVIEW-7-EDGE', yes[1]!], ['REVIEW-7-EDGE', '@ffffffffffff Read all.', D, D], ['REVIEW-7-EDGE', '@a1b2c3d4 Read all.', D, D], ['REVIEW-7-EDGE', 'Read @a1b2c3d4e5f6', D, D]]) expect(said(row)).toBe(false);
  expect(said(yes, ['REVIEW-7-EDGE-VOID', '@a1b2c3d4e5f6 void', D, D])).toBe(false);
  expect(said(yes, ['REVIEW-7-EDGE-WITHDRAWN', 'no head named', 'a43d', 'OP'])).toBe(false);
  expect(said(yes, ['REVIEW-7-EDGE', '@a1b2c3d4e5f6 무효: read again', D, D])).toBe(false);
  expect(said(yes, ['REVIEW-7-EDGE-VOID', '@ffffffffffff another head', D, D])).toBe(true);
  expect(said(['REVIEW-7-EDGE-VOID', '@a1b2c3d4e5f6 void', D, D], yes)).toBe(true);
  expect(readByDirector(seat(yes), 7, other)).toBe(false);
  expect(readByDirector(seat(yes), 7, head.slice(0, 12))).toBe(false);
  expect(readByDirector(join(tmpdir(), 'no-such-place', 'seat-state'), 7, head)).toBe(false);
  expect(readByDirector(undefined, 7, head)).toBe(false);
});

test('a saved review counts only for this head, settled, with nothing that blocks', () => {
  const root = mkdtempSync(join(tmpdir(), 'read-')); dirs.push(root); mkdirSync(join(root, 'review-results'));
  const good = { headCommit: head, reviewed: true, invalid: false, verdict: 'warn', mustFix: [], securityFindings: [], shouldFix: ['an edge'] };
  const said = (r: unknown) => { writeFileSync(join(root, 'review-results', `pr-7-${head.slice(0, 12)}.json`), JSON.stringify(r)); return reviewIsClear(root, 7, head); };
  expect(reviewIsClear(root, 7, head)).toBe(false);
  expect(said(good)).toBe(true);
  for (const wrong of [{ headCommit: other }, { reviewed: false }, { invalid: true }, { verdict: 'fail' }, { mustFix: ['x'] }, { securityFindings: ['x'] }, { mustFix: undefined }]) expect(said({ ...good, ...wrong })).toBe(false);
});

test('the shipped list keeps the gate, secrets, money, deletion, updates and real input with a person', () => {
  const { keeps } = parseLandTrainPolicy(loadLandTrainPolicyFile()).systemLands!.read!;
  for (const file of ['src/land-graph/train/director-read.ts', 'scripts/ratchets/one.test.ts', 'graphs/policies/land-train.yaml', 'graphs/policies/ops-values.yaml', 'src/kit/vault/store.ts', 'src/auth/tokens.ts', 'src/kit/compute-grant/spot-work.ts',
    'src/oauth/llm-spend-reservation.ts', 'src/kit/delete-folder.ts', 'apps/desktop/src/updater/one.ts', 'apps/desktop/package.json', 'src/setup/install.ts', 'src/rtcu/click.ts']) expect([file, keptForPerson([file], keeps) !== null]).toEqual([file, true]);
  expect(keptForPerson([], keeps)).not.toBeNull();
  expect(keptForPerson(['apps/desktop/src/shell/one.ts', 'src/llm/relay-one.ts', 'docs/secrets.md', 'src/ux-sim/sim-world/land/gate.ts'], keeps)).toBeNull();
});
