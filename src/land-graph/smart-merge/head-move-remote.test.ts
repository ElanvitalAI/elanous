import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { TYPE_CHECKER } from './tests-here.js';
import { GitWorld } from '../../kit/smart-merge/fixture.js';
import { pushHeadMoveReceipt } from './head-move-receipt.js';

test('the offload entry runs the shipped graph without a relay and returns its pinned receipt', () => {
  const w = new GitWorld({ 'story.txt': 'base\n' });
  try {
    const base = w.a(['rev-parse', 'HEAD']);
    const head = w.onBranch('feature', { 'story.txt': 'base\nauthor\n' }, 'author', base);
    const main = w.onMain({ 'story.txt': 'base\nmain fix\n' });
    w.l(['fetch', '-q', 'origin', 'main', 'feature']);
    mkdirSync(dirname(join(w.land, TYPE_CHECKER)), { recursive: true }); writeFileSync(join(w.land, TYPE_CHECKER), 'process.exit(0);\n'); // a checker that finds nothing
    const pr = { number: 1, head, headRef: 'feature', body: '' }; // not-policy: fixture PR number
    const child = spawnSync(process.execPath, [join(import.meta.dir, 'head-move-remote.ts'), JSON.stringify({ pr, main, green: false })],
      { cwd: w.land, encoding: 'utf8', env: { ...process.env, ELANOUS_BRAIN_RELAY_URL: '', TMPDIR: w.root } });
    expect(child.status).toBe(0); // not-policy: process success code
    const answer = JSON.parse(child.stdout.trim().split('\n').at(-1)!); // not-policy: receipt is the last line
    expect(answer.result?.outcome).toBe('merged');
    expect(w.remoteHead('feature')).toBe(head);
    const merged = pushHeadMoveReceipt(w.landRun, w.root, 'origin', { pr: pr.number, head, main, branch: 'feature' }, answer.receipt);
    expect(w.remoteHead('feature')).toBe(merged);
    expect(w.show(merged, 'story.txt')).toContain('main fix');
    expect(w.show(merged, 'story.txt')).toContain('author');
  } finally { w.dispose(); }
}, 60_000); // not-policy: a small Git graph may run slowly on a shared check server
