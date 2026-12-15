import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { contractDocumentBlock, contractFromDocument, type GoalContract } from './index.js';
import { appendContractEdges, diffSurface, loadSelfTriagePolicy, predictedOverlap, predictFindings, runSelfTriage, triageAgainstContract } from './self-triage.js';

const policy = loadSelfTriagePolicy();
const proof = { kind: 'sim', ref: 'supervisors/PRINCIPLES-DOOR', status: 'exists' } as const;
const contract: GoalContract = {
  contract: 'goal-contract@1', goal: 'WATCHDOG-ONE',
  core: [{ id: 'C1', claim: 'One watchdog child per agent', security4: 'none', proof }],
  sim: { device: 'supervisors', status: 'exists' },
  edges: [{ id: 'E1', case: 'setsid child survives', expect: 'fixed', proof }],
  universe: [{ id: 'U1', universe: 'test', event: 'Dispatch the watchdog twice', proof }],
};
const spawnDiff = ['+++ b/src/loops/watchdog.ts', '+  const child = spawn(process.execPath, [entry], { detached: true });'].join('\n');
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

test('a spawn diff predicts the whole process-lifecycle catalogue; the listed edge stays, the rest are appended with planned scenes', () => {
  const predicted = predictFindings(spawnDiff, policy);
  expect(predicted.map((f) => f.key)).toEqual(['proc-lifecycle/setsid', 'proc-lifecycle/double-fork', 'proc-lifecycle/sync-busy',
    'proc-lifecycle/reaper', 'proc-lifecycle/windows', 'proc-lifecycle/inherited-fd']);
  const t = triageAgainstContract(contract, predicted, policy);
  expect(t.outcome).toBe('amend');
  expect(t.inContract.map((f) => f.key)).toEqual(['proc-lifecycle/setsid']);
  expect(t.amended?.edges.map((e) => [e.id, e.from_catalogue, e.proof.ref, e.proof.status])).toEqual([
    ['E1', undefined, 'supervisors/PRINCIPLES-DOOR', 'exists'],
    ['E2', 'proc-lifecycle/double-fork', 'supervisors/WATCHDOG-ONE-EDGE-DOUBLE-FORK', 'new'],
    ['E3', 'proc-lifecycle/sync-busy', 'supervisors/WATCHDOG-ONE-EDGE-SYNC-BUSY', 'new'],
    ['E4', 'proc-lifecycle/reaper', 'supervisors/WATCHDOG-ONE-EDGE-REAPER', 'new'],
    ['E5', 'proc-lifecycle/windows', 'supervisors/WATCHDOG-ONE-EDGE-WINDOWS', 'new'],
    ['E6', 'proc-lifecycle/inherited-fd', 'supervisors/WATCHDOG-ONE-EDGE-INHERITED-FD', 'new'],
  ]);
  // the appended contract still parses (the door reads it back)
  expect('value' in contractFromDocument(contractDocumentBlock(t.amended!))).toBe(true);
  // a second triage over the amended contract finds nothing new — append is idempotent
  expect(triageAgainstContract(t.amended, predicted, policy).outcome).toBe('ready');
});

test('a security-4 hit is post-land (never back to implement · REVIEW-TRIAGE-AT-HAND-DOOR); declared → in contract', () => {
  const diff = 'diff --git a/src/kit/x.ts b/src/kit/x.ts\n+++ b/src/kit/x.ts\n+  git(cwd, \'reset\', \'--hard\'); // git reset --hard origin/main';
  const t = triageAgainstContract(contract, predictFindings(diff, policy), policy);
  expect(t.outcome).toBe('ready');
  expect(t.newCore).toEqual([]);
  expect(t.postLand.map((f) => f.key)).toEqual(['security4/data-loss']);
  const declared = { ...contract, core: [...contract.core, { id: 'C2', claim: 'Deletes only its own scratch dir', security4: 'data-loss' as const, proof }] };
  expect(triageAgainstContract(declared, predictFindings(diff, policy), policy).outcome).toBe('ready');
});

test('removed lines are not predicted (only added lines and changed paths are new behaviour)', () => {
  expect(predictFindings('+++ b/src/a.ts\n-  spawn(x)\n+  const y = 1;', policy)).toEqual([]);
});

test('overlap: the predicted keys against the actual review findings', () => {
  const predicted = predictFindings(spawnDiff, policy);
  expect(predictedOverlap(predicted, ['proc-lifecycle/sync-busy', 'proc-lifecycle/reaper', 'proc-lifecycle/windows'])).toBe(1);
  expect(predictedOverlap(predicted, ['proc-lifecycle/sync-busy', 'other/x'])).toBe(0.5);
});

test('live step: rewrites the goal document contract (append-only) and writes one receipt row', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'self-triage-')); roots.push(dir);
  const goalFile = join(dir, 'GOAL.md');
  writeFileSync(goalFile, `# Goal\n\n## PROBLEM\nWatchdog.\n\n${contractDocumentBlock(contract)}\n\n## NOTES\nkeep\n`);
  const ledgerPath = join(dir, 'land-graph', 'receipts.jsonl');
  const r = await runSelfTriage({ cwd: dir, goalFile, ledgerPath, diff: spawnDiff, pr: 7, now: () => new Date('2026-12-09T00:00:00Z') });
  expect(r.goalFileAmended).toBe(true);
  const doc = readFileSync(goalFile, 'utf8');
  expect(doc).toContain('## NOTES\nkeep');
  const after = contractFromDocument(doc);
  expect('value' in after && after.value.edges.length).toBe(6);
  expect(r.section).toContain('Outcome: **amend**');
  const rows = readFileSync(ledgerPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  expect(rows).toEqual([{ at: '2026-12-09T00:00:00.000Z', kind: 'self-triage', goal: 'WATCHDOG-ONE', pr: 7, outcome: 'amend', contract: 'present', goalFileAmended: true,
    predicted: r.predicted.map((f) => f.key), newEdges: r.newEdges.map((f) => f.key), newCore: [] }]);
});

// #44542 terra r1 must-fix
const git = (cwd: string, ...args: string[]) => { const r = spawnSync('git', args, { cwd, encoding: 'utf8' }); if (r.status !== 0) throw new Error(r.stderr); return r.stdout; };
const repo = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'self-triage-git-')); roots.push(dir);
  git(dir, 'init', '-q', '-b', 'main'); git(dir, 'config', 'user.email', 't@t'); git(dir, 'config', 'user.name', 't');
  writeFileSync(join(dir, 'README.md'), 'x\n'); git(dir, 'add', '.'); git(dir, 'commit', '-qm', 'base');
  return dir;
};

test('an untracked new file the PR will ship is part of the own diff (open-pr stages the worktree)', async () => {
  const dir = repo();
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'src', 'new.ts'), 'export const go = () => spawn(cmd);\n');
  const r = await runSelfTriage({ cwd: dir, base: 'main', ledgerPath: join(dir, '.state', 'receipts.jsonl') });
  expect(r.predicted.map((f) => f.key)).toContain('proc-lifecycle/setsid');
  expect(r.outcome).toBe('no-contract');
  expect(r.section).toContain('the goal has no contract — nothing appended');
});

test('a relative goal file is the worktree\'s copy — the amended contract ships in the PR', async () => {
  const dir = repo();
  mkdirSync(join(dir, 'docs'));
  writeFileSync(join(dir, 'docs', 'GOAL.md'), `# Goal\n\n${contractDocumentBlock(contract)}\n`);
  // the process cwd is this repo (where the test runs), not the worktree — a relative goal path still resolves to the worktree
  const r = await runSelfTriage({ cwd: dir, goalFile: 'docs/GOAL.md', ledgerPath: join(dir, '.state', 'r.jsonl'), diff: spawnDiff });
  expect(process.cwd()).not.toBe(dir);
  expect(r.goalFile).toBe(join(dir, 'docs', 'GOAL.md'));
  expect(r.goalFileAmended).toBe(true);
  const after = contractFromDocument(readFileSync(join(dir, 'docs', 'GOAL.md'), 'utf8'));
  expect('value' in after && after.value.edges.length).toBe(6);
});

test('append keeps the existing YAML (comments, rows, order) and only adds edges · twice = no duplicate', () => {
  const doc = ['## CONTRACT', '```yaml', 'contract: goal-contract@1', '# why this goal exists', 'goal: KEEP', 'core:',
    '  - id: C1 # the one claim', '    claim: keep me', '    security4: none', '    proof: { kind: sim, ref: supervisors/PRINCIPLES-DOOR, status: exists }',
    'edges_none_reason: none yet', '```', 'after'].join('\n');
  const row = { id: 'E1', case: 'double fork', expect: 'fixed' as const, from_catalogue: 'proc-lifecycle/double-fork', proof: { kind: 'sim' as const, ref: 'supervisors/KEEP-EDGE-DOUBLE-FORK', status: 'new' as const } };
  const next = appendContractEdges(doc, [row])!;
  expect(next).toContain('# why this goal exists');
  expect(next).toContain('- id: C1 # the one claim');
  expect(next).not.toContain('edges_none_reason');
  expect(next.endsWith('```\nafter')).toBe(true);
  const parsed = contractFromDocument(next);
  expect('value' in parsed && parsed.value.edges).toEqual([row]);
  const policy2 = loadSelfTriagePolicy();
  const again = triageAgainstContract('value' in parsed ? parsed.value : undefined, predictFindings(spawnDiff, policy2), policy2);
  expect(again.newEdges.map((f) => f.key)).not.toContain('proc-lifecycle/double-fork');
});

test('a deleted file\'s path is still on the review surface', () => {
  expect(diffSurface('diff --git a/src/watchdog.ts b/src/watchdog.ts\ndeleted file mode 100644\n--- a/src/watchdog.ts\n+++ /dev/null\n-old')).toEqual(['src/watchdog.ts']);
  expect(predictFindings('diff --git a/src/watchdog.ts b/src/watchdog.ts\n+++ /dev/null', policy).map((f) => f.key)).toContain('proc-lifecycle/reaper');
});

test('security 4 is not predicted from test files or a temp-dir cleanup', () => {
  const diff = ['diff --git a/src/a.test.ts b/src/a.test.ts', '+  execSync("git reset --hard")', 'diff --git a/src/a.ts b/src/a.ts', '+  rmSync(tmp, { recursive: true, force: true });'].join('\n');
  expect(predictFindings(diff, policy).filter((f) => f.class !== 'edge')).toEqual([]);
});

test('a goal document outside the worktree is never edited — reported as not written', async () => {
  const wt = repo();
  const outside = mkdtempSync(join(tmpdir(), 'self-triage-outside-')); roots.push(outside);
  const goalFile = join(outside, 'GOAL.md');
  const before = `# Goal\n\n${contractDocumentBlock(contract)}\n`;
  writeFileSync(goalFile, before);
  const r = await runSelfTriage({ cwd: wt, goalFile, ledgerPath: join(wt, '.state', 'r.jsonl'), diff: spawnDiff });
  expect(r.goalFileAmended).toBe(false);
  expect(readFileSync(goalFile, 'utf8')).toBe(before);
  expect(r.section).toContain('not written: the goal document is outside the worktree');
  expect(JSON.parse(readFileSync(join(wt, '.state', 'r.jsonl'), 'utf8').trim()).notWritten).toContain('outside the worktree');
});
