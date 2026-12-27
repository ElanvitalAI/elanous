// 출처: 내부 문서 `DISPATCH-LINE` — the judge walked the whole history of main for each cell (2026-12-28).
import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitAt, type GitRun } from '../../git-fs/smart-run.js';
import { landedIn } from './delta.js';

const root = mkdtempSync(join(tmpdir(), 'history-once-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const raw = gitAt(root), asked: string[] = [];
const git: GitRun = (args, opts) => { asked.push(args.join(' ')); return raw(args, opts); };
const run = (...args: string[]): string => { const r = raw(['-c', 'user.name=t', '-c', 'user.email=t@t', ...args]); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
const write = (name: string, text: string, said: string): string => { writeFileSync(join(root, name), text); run('add', '.'); run('commit', '-q', '-m', said); return run('rev-parse', 'HEAD'); };

test('one reading of main answers which commit landed a PR, for every tip', () => {
  run('init', '-q', '-b', 'main');
  const base = write('a.txt', 'a\n', 'start');
  run('checkout', '-q', '-b', 'pr'); const head = write('b.txt', 'b\n', 'work');
  run('checkout', '-q', 'main'); const before = write('c.txt', 'c\n', 'other (#6)');
  const squash = write('b.txt', 'b\n', 'the work (#7)\n\nmore words'); const later = write('d.txt', 'd\n', 'after it, see (#7)');
  run('update-ref', 'refs/remotes/origin/main', later);
  expect(landedIn(git, 7, head, later)).toEqual({ ok: true, via: 'squash', commit: squash });
  expect(landedIn(git, 7, head, squash)).toEqual({ ok: true, via: 'squash', commit: squash });
  expect(landedIn(git, 7, head, before)).toMatchObject({ ok: false, reason: `no commit of #7 on ${before.slice(0, 12)}` });
  expect(landedIn(git, 8, head, later)).toMatchObject({ ok: false, reason: `no commit of #8 on ${later.slice(0, 12)}` });
  expect(asked.filter(a => a.startsWith('log '))).toHaveLength(1);

  // A tip beside main is asked by itself, and main is not read again for it.
  run('checkout', '-q', '-b', 'side', base); const side = write('b.txt', 'b\n', 'beside (#7)');
  expect(landedIn(git, 7, head, side)).toEqual({ ok: true, via: 'squash', commit: side });
  expect(asked.filter(a => a.startsWith('log ')).slice(1).map(a => a.includes('--grep=(#7)'))).toEqual([true]);

  // Main moved on: the new tip is found.
  run('checkout', '-q', 'main'); const next = write('e.txt', 'e\n', 'next (#9)'); run('update-ref', 'refs/remotes/origin/main', next);
  expect(landedIn(git, 7, head, next)).toEqual({ ok: true, via: 'squash', commit: squash });
});
