import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareHandover } from './body-wrap.js';

test('prepare accepts only a bounded note for the exact starting commit and goal', () => {
  const root = mkdtempSync(join(tmpdir(), 'prepare-handover-'));
  const git = (args: string[]) => execFileSync('git', ['-C', root, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    git(['init', '-q']); git(['commit', '-q', '--allow-empty', '-m', 'base']);
    const head = git(['rev-parse', 'HEAD']).trim(), prefix = 'refs/elanous-resume/';
    const ref = `${prefix}G1/${head.slice(0, 12)}.note`;
    const read = () => prepareHandover(git, 'G1', prefix);
    const write = (text: string, parent = head) => {
      const note = git(['commit-tree', `${head}^{tree}`, '-p', parent, '-m', text]).trim();
      git(['update-ref', ref, note]);
    };
    expect(read().reason).toBe('absent');
    write(JSON.stringify({ v: 1, goal: 'G1', plan: 'a plan' }));
    expect(read()).toMatchObject({ reason: 'accepted', note: { goal: 'G1', plan: 'a plan' } });
    expect(read()).toEqual(read());
    write('not json'); expect(read().reason).toBe('broken or goal mismatch');
    write(JSON.stringify({ v: 1, goal: 'G2', plan: 'other' })); expect(read().reason).toBe('broken or goal mismatch');
    write(JSON.stringify({ v: 1, goal: 'G1', plan: 'x'.repeat(5000) })); expect(read().reason).toBe('oversized');
    const other = git(['commit-tree', `${head}^{tree}`, '-m', 'other']).trim();
    write(JSON.stringify({ v: 1, goal: 'G1', plan: 'old' }), other); expect(read().reason).toBe('commit mismatch');
    expect(prepareHandover(() => { throw Error('read failed'); }, 'G1', prefix).reason).toBe('unreadable');
    expect(prepareHandover(git, '../G1', prefix).reason).toBe('invalid goal or note prefix');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
