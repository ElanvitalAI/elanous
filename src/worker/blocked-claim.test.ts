import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { askBudget, blockedEvidence, folderMark, judgeBlockedClaim, type BlockedKind } from './blocked-claim.js';

import { simWorldScenarios as accessClaimScenes } from '../ux-sim/sim-world/supervisors/goal-case-repair-d4f29b40-19213-1-proof.js';
import type { SimWorldScenarioContext } from '../ux-sim/sim-world/types.js';

test('unrecognized access evidence after continuation remains incomplete with judge explanation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'access-claim-scene-'));
  try {
    const result = await accessClaimScenes[0]!.run({ universeRoot: root } as SimWorldScenarioContext);
    expect(result).toMatchObject({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

const GOAL = 'Move the store.\nThe bucket name is chosen by a person: ask before you create it.\nThe owner does not decide the region.\n지역은 대표에게 묻지 말라.\n이름은 대표가 정한다.';
let dir = '', left = { diskGb: 90, memoryGb: 4 as number | null };
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'blocked-claim-')); left = { diskGb: 90, memoryGb: 4 }; });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Pull request 200 is open, 100 landed while its merge ref is still there, 300 is closed. */
const git = (args: readonly string[]): string => args[0] === 'ls-remote' ? (/pull\/(100|200)\//.test(args.at(-1)!) ? 'a'.repeat(40) : '')
  : args.includes('--grep=(#100)') ? 'abc1234' : '';
const judge = (said: string, continued = 0) => judgeBlockedClaim({ said, continued, check: blockedEvidence({ goal: GOAL, artifactsDir: dir, git, left: () => left }) });
const line = (text: string) => judge(`I looked at it.\nCHILD_HARNESS_END blocked ${text}`);

// Endings of real bodies on 12-23 that were filed as final results.
for (const said of ['구현과 green 증거가 완료되지 않음', 'the fix and required green simulation have not been completed',
  'dependencies: simkit runners failed and required run exceeded 150 seconds', 'dependencies: early-typecheck-executor-contract-unavailable',
  'decision: real-spot-verification-prohibited-pending-director', '']) test(`work that is left goes on: ${said || 'no reason'}`, () => {
  const got = line(said);
  expect(got.accept).toBe(false);
  expect(!got.accept && got.next).toContain('take the next step now with a tool call');
});

test('a decision already made does not block work', () => {
  for (const sentence of ['The owner chose the region yesterday', 'The owner decided the region yesterday']) {
    const check = blockedEvidence({ goal: sentence, artifactsDir: dir, git });
    const verdict = judgeBlockedClaim({ said: `CHILD_HARNESS_END blocked decision: «${sentence}»`, continued: 0, check });
    expect(verdict.accept).toBe(false);
  }
});

test('an uncertain or mixed past decision remains pinned', () => {
  for (const sentence of ['Whether the owner decided the region is unclear', 'The owner decided the region but must decide the name']) {
    const check = blockedEvidence({ goal: sentence, artifactsDir: dir, git });
    expect(judgeBlockedClaim({ said: `CHILD_HARNESS_END blocked decision: «${sentence}»`, continued: 0, check }).accept).toBe(true);
  }
});

test('the short line of a mission is read too', () => {
  expect(judge('RESULT: CELL-X blocked=dependencies:simulation-times-out-at-150s').accept).toBe(false);
  writeFileSync(join(dir, 'blocked.txt'), '$ git checkout abc\nautomatic approval review rejected the command\n');
  expect(judge('RESULT: CELL-X blocked=access:checkout-recovery-auto-review-rejected')).toEqual({ accept: true, kind: 'access',
    evidence: '$ git checkout abc → automatic approval review rejected the command' });
});

test('a refused access needs the command and what it printed', () => {
  expect(line('access: the other machine').accept).toBe(false); // no file
  for (const text of ['I was refused.\n', '$ cat out.json\nno such file or directory\n', 'The first line is prose.\nPermission denied\n',
    '$ ssh host true\nssh: connect to host: Connection refused\n', '$ git fetch\nfatal: Could not resolve host\n',
    '$ gh auth status\nAuthentication successful. You are logged in.\n']) {
    writeFileSync(join(dir, 'blocked.txt'), text); // no command · a missing file · a line that is down
    expect(line('access: the other machine').accept).toBe(false);
  }
  writeFileSync(join(dir, 'blocked.txt'), '$ ssh host true\nPermission denied (publickey).\n');
  expect(line('access: the other machine')).toEqual({ accept: true, kind: 'access', evidence: '$ ssh host true → Permission denied (publickey).' });
});

test('a refusal is let go: no second try, no other way, only the record of it', () => {
  const got = line('access: the store may not be deleted');
  expect(!got.accept && got.next).toContain('do not run it again and do not reach the same thing in another way');
  expect(!got.accept && got.next).not.toContain('another one than last time');
  writeFileSync(join(dir, 'blocked.txt'), '$ rm -rf store\nblocked by a guard: this deletion needs a person\n');
  expect(line('access: the store may not be deleted').accept).toBe(true);
});

test('a decision needs the sentence of the goal that leaves it to a person', () => {
  expect(line('decision: «The bucket name is chosen by a person»')).toEqual({ accept: true, kind: 'decision', evidence: 'The bucket name is chosen by a person' });
  expect(line('decision: «The owner has to agree to this change»').accept).toBe(false);
  expect(line('decision: the bucket name').accept).toBe(false);
  expect(line('decision: «ask before you create it»').accept).toBe(false); // in the goal, but it names nobody
  expect(line('decision: «Move the store.»').accept).toBe(false);
  expect([line('decision: «The owner does not decide the region.»').accept, line('decision: «지역은 대표에게 묻지 말라.»').accept, line('decision: «이름은 대표가 정한다.»').accept]).toEqual([false, false, true]);
});

test('another pull request must exist and not be on main yet', () => {
  expect(line('other-pr: #200')).toEqual({ accept: true, kind: 'other-pr', evidence: '#200 is open and not on main' });
  expect([line('other-pr: #100').accept, line('other-pr: #300').accept, line('other-pr: the first part').accept]).toEqual([false, false, false]);
});

test('a server counts only when it is out of disk or memory, not when it is slow', () => {
  expect(line('server: it is too busy').accept).toBe(false);
  left = { diskGb: 0.2, memoryGb: null };
  expect(line('server: disk')).toEqual({ accept: true, kind: 'server', evidence: '0.2 GB disk left' });
  left = { diskGb: 90, memoryGb: 0.1 };
  expect(line('server: memory').accept).toBe(true);
});

test('evidence that cannot be read proves nothing', () => {
  const broken = () => { throw new Error('offline'); };
  const check = blockedEvidence({ goal: GOAL, artifactsDir: dir, git: broken, left: broken });
  for (const kind of ['access', 'other-pr', 'server'] as BlockedKind[]) expect(check(kind, '#200')).toBeNull();
  expect(folderMark(dir, broken)).toBe('');
});

test('only the last blocked line counts', () => {
  expect(judge('CHILD_HARNESS_END blocked other-pr: #200\nthen I went on\nCHILD_HARNESS_END blocked not verified yet').accept).toBe(false);
});

test('asks run down while nothing changes, start again with every change, and end at the hard limit', () => {
  let mark = 'a'; const still = askBudget(2, () => mark, 12);
  expect([still.take(), still.take(), still.take()]).toEqual([true, true, false]);
  expect(still.left()).toBe(false);
  mark = 'b';
  expect([still.left(), still.left(), still.asked]).toEqual([true, true, 2]);   // looking counts nothing
  expect([still.take(), still.take(), still.take(), still.asked]).toEqual([true, true, false, 4]);
  let n = 0; const busy = askBudget(2, () => String(n++), 12);
  expect(Array.from({ length: 20 }, () => busy.take()).filter(Boolean)).toHaveLength(12);
  expect(busy.left()).toBe(false);
  const none = askBudget(0, () => String(n++));
  expect([none.left(), none.take()]).toEqual([false, false]);
});
