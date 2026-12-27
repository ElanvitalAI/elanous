import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addItem } from '../release-loop/checklist.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { sharedGuardReachGate } from './shared-guard-reach.js';

test('landing ratchet compares the PR body to the live board and exempts unchanged guard words', () => {
  const root = mkdtempSync(join(tmpdir(), 'shared-reach-gate-'));
  const repo = join(root, 'repo'), board = join(root, 'board'), file = 'src/worker/wrap-author.ts';
  mkdirSync(join(repo, 'src/worker'), { recursive: true });
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const commit = () => { git('add', '.'); git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture'); return git('rev-parse', 'HEAD'); };
  try {
    git('init', '-q');
    const guard = readFileSync(join(import.meta.dir, '../worker/wrap-author.ts'), 'utf8');
    writeFileSync(join(repo, file), guard); const main = commit();
    setElanousConfigDir(board);
    try { addItem('9.9.9', { id: 'A', title: 'deleting temporary records', dispatchKind: 'ops' }); }
    finally { resetElanousConfigDir(); }
    writeFileSync(join(repo, file), guard.replace('delet(?:e|es|ion)', 'delet(?:e|es|ion|ing)')); const head = commit();
    const check = (body: string | null, root = board, h = head) => sharedGuardReachGate({ repo, main, head: h, body, root, version: '9.9.9' });
    expect(check('').ok).toBe(false);
    const wrong = check('shared-guard-reach: {"version":"9.9.9","total":7,"words":{"deleting":7}}');
    expect(wrong.ok).toBe(false); expect(wrong.message).toContain('"total":7'); expect(wrong.message).toContain('"total":1');
    expect(check('shared-guard-reach: {"version":"9.9.9","total":1,"words":{"deleting":1}}').ok).toBe(true);
    expect(check('shared-guard-reach: {"version":"9.9.9","total":1,"words":{}}').ok).toBe(false);
    expect(check(null).message).toContain('body unreadable');
    expect(check('', join(root, 'missing')).message).toContain('unknown');
    expect(check('', join(root, 'missing'), main).ok).toBe(true);
    writeFileSync(join(repo, file), guard + '\n// unchanged words\n'); const comment = commit();
    expect(check('', join(root, 'missing'), comment).ok).toBe(true);
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});
