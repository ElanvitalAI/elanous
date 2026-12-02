// END-STATE-DEVICE — preserve-then-dispose (preserve.ts) on a real git repository in a temp dir, ⊕ the raised-hand kind.
// Falsification first: a failed bundle write keeps the original · files removed after the archive refuse the door · the
// bundle restores the abandoned work in a fresh repository and the patch re-applies the uncommitted edit.
import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { judgePin, loadLivenessPolicy, parseLivenessPolicy, ruleOf } from './index.js';
import { dirFence, disposePin, fileJournal } from './dispose.js';
import { readWorktreeFacts, realGit, worktreePort, type GitRunner, type GitWorktreeFacts, type WorktreeOwnerFacts } from './git.js';
import { planRaisedHand, raisedHandSpec, type RaisedHandFacts } from './kinds.js';
import { preservationGap, preservedFilesOf, preservingPort } from './preserve.js';

const ROOT = mkdtempSync(join(tmpdir(), 'pin-preserve-'));
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));
const MS_PER_MIN = 60_000;
const NOW = Math.floor(Date.now() / 1000) * 1000;
const LATER = NOW + 600 * MS_PER_MIN;
// 출처: src/kit/pin-liveness/policy.yaml worktree rule shape (sim-sized numbers · one literal)
const POLICY = parseLivenessPolicy('schema: pin-liveness-policy/1\nkinds:\n  worktree: { grace_min: 60, half_life_min: 60, suspect_below: 0.25, unknown_weight: 1 }\n');

const env = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
const sh = (cwd: string, args: string[]): string => {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return String(r.stdout).trim();
};
const REPO = join(ROOT, 'repo');
mkdirSync(REPO);
sh(REPO, ['init', '-q', '-b', 'main']);
writeFileSync(join(REPO, 'a.txt'), 'main\n'); sh(REPO, ['add', '-A']); sh(REPO, ['commit', '-qm', 'main']);
const tree = (name: string): string => {
  const p = join(ROOT, name);
  sh(REPO, ['worktree', 'add', '-q', '-b', name, p, 'main']);
  writeFileSync(join(p, 'a.txt'), `${name} committed\n`); sh(p, ['commit', '-qam', name]);
  writeFileSync(join(p, 'a.txt'), `${name} edited\n`); writeFileSync(join(p, 'new.txt'), `${name} untracked\n`);
  return p;
};
const failing = new Set<string>();
const base = realGit(join(REPO, '.git'));
const git: GitRunner = (args, opts) => (args[0] === 'bundle' && args[1] === 'create' && [...failing].some((f) => args.some((a) => a.includes(f)))
  ? { ok: false, out: '', err: 'fatal: disk full (injected)' } : base(args, opts));
const owner = (): WorktreeOwnerFacts => ({ owner: 'T', ownerTabAtMs: NOW, openPrUpdatedMs: null, released: false });
const DIR = join(ROOT, 'preserved');
const opts = { dir: DIR, base: 'refs/heads/main', patchBase: (w: GitWorktreeFacts) => (w.dirty ? w.head : null) };
const port = preservingPort(git, worktreePort(git, owner), opts);
const ctx = () => ({ rule: ruleOf(POLICY, 'worktree'), nowMs: LATER, fence: dirFence(join(ROOT, 'fence')), journal: fileJournal(join(ROOT, 'journal.jsonl')), approve: () => true });

describe('preservingPort — the uncommitted patch and the unpushed bundle before the door', () => {
  test('a failed bundle write keeps the worktree (kept-archive-failed · reason named)', () => {
    const p = tree('wt-fail'); failing.add('wt-fail');
    const r = disposePin(readWorktreeFacts(git, p, owner()), port, ctx());
    expect([r.outcome, r.why, existsSync(p)]).toEqual(['kept-archive-failed', 'archive failed — original kept: bundle create: fatal: disk full (injected)', true]);
    failing.clear();
  });

  test('disposed only after bundle ⊕ patch are on disk · the bundle restores the work elsewhere · the patch re-applies', () => {
    const p = tree('wt-ok');
    const r = disposePin(readWorktreeFacts(git, p, owner()), port, ctx());
    expect([r.outcome, existsSync(p)]).toEqual(['disposed', false]);
    const files = preservedFilesOf(DIR, r.archived!);
    expect([existsSync(files.bundle), existsSync(files.patch)]).toEqual([true, true]);
    const clone = join(ROOT, 'restore');
    sh(ROOT, ['clone', '-q', '--mirror', REPO, clone]);
    sh(clone, ['fetch', '-q', files.bundle, `${r.archived!}:refs/restored`]);
    expect([sh(clone, ['show', 'refs/restored:a.txt']), sh(clone, ['show', 'refs/restored:new.txt']), sh(clone, ['show', 'refs/restored~1:a.txt'])])
      .toEqual(['wt-ok edited', 'wt-ok untracked', 'wt-ok committed']);
    const check = join(ROOT, 'apply');
    sh(REPO, ['worktree', 'add', '-q', '--detach', check, `${r.archived!}~1`]);
    sh(check, ['apply', files.patch]);
    expect([readFileSync(join(check, 'a.txt'), 'utf8'), readFileSync(join(check, 'new.txt'), 'utf8')]).toEqual(['wt-ok edited\n', 'wt-ok untracked\n']);
  });

  test('files removed between the archive and the door → the door refuses (original kept)', () => {
    const p = tree('wt-gap');
    const facts = readWorktreeFacts(git, p, owner());
    const v = judgePin(facts, port.spec, POLICY, LATER);
    const plan = port.plan(facts, v);
    const archived = port.archive!(facts, plan, null);
    rmSync(preservedFilesOf(DIR, archived).bundle);
    expect(preservationGap(git, facts, archived, opts)).toBe('bundle missing or unverifiable (2 unpushed)');
    expect(() => port.dispose(facts, plan, archived)).toThrow('preservation not on disk — refused: bundle missing or unverifiable (2 unpushed)');
    expect(existsSync(p)).toBe(true);
    // the restart path: archive again with the earlier receipt rewrites the bundle, then the door runs
    expect(port.archive!(facts, plan, archived)).toBe(archived);
    expect(preservationGap(git, facts, archived, opts)).toBe(null);
  });
});

describe('raised-hand — an open ✋ whose asker left (shipped policy: deadline 1440 min = the escalation lookback)', () => {
  const policy = loadLivenessPolicy();
  const hand = (over: Partial<RaisedHandFacts>): RaisedHandFacts => ({ id: 'm1', seat: 'H-1', to: 'TC', raisedMs: NOW, askerActivityMs: null, answered: false, withdrawn: false, ...over });
  test('live inside the lookback · suspect at it · the asker\'s activity renews it · answered / withdrawn end it · nothing readable = unknown', () => {
    expect(judgePin(hand({}), raisedHandSpec, policy, NOW + 1439 * MS_PER_MIN).state).toBe('live');
    expect(judgePin(hand({}), raisedHandSpec, policy, NOW + 1440 * MS_PER_MIN)).toMatchObject({ state: 'suspect', basis: 'raised' });
    expect(judgePin(hand({ askerActivityMs: NOW + 600 * MS_PER_MIN }), raisedHandSpec, policy, NOW + 1440 * MS_PER_MIN)).toMatchObject({ state: 'live', basis: 'asker-activity' });
    expect([judgePin(hand({ answered: true }), raisedHandSpec, policy, NOW).basis, judgePin(hand({ withdrawn: true }), raisedHandSpec, policy, NOW).basis]).toEqual(['answered', 'withdrawn']);
    expect(judgePin(hand({ raisedMs: null }), raisedHandSpec, policy, NOW).state).toBe('unknown');
    const v = judgePin(hand({}), raisedHandSpec, policy, NOW + 1500 * MS_PER_MIN);
    expect(planRaisedHand(hand({}), v)).toEqual({ id: 'raised-hand:m1', door: 'hand-close', destructive: false, why: '✋ H-1 → TC · idle 1500 min (raised)' });
  });
});
