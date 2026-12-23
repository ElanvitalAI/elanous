// CUSTOMER-NAME-GUARD ratchet — a listed customer name in an added diff line or the PR title is RED («customer #k», never the name).
import { expect, test, setDefaultTimeout } from 'bun:test';
setDefaultTimeout(60_000);
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addedDiffLines, customerNameOffenders, runCustomerNameRatchet } from './customer-name-guard-ratchet.js';

const diff = (file: string, lines: string[]) => `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1,0 +10,${lines.length} @@\n${lines.map(l => `+${l}`).join('\n')}\n`;

test('added hunk lines are extracted; headers, context and deletions are not', () => {
  const d = ['diff --git a/x b/x', '--- a/x', '+++ b/x', '@@ -1,1 +1,2 @@', '+kept', ' kept', '-removed', '@@ -9,0 +20,1 @@', '+second'].join('\n');
  expect(addedDiffLines(d)).toEqual(['+kept', '+second']);
});

test('a name in an added line or the title is RED with «customer #k» only — never the name', () => {
  const names = '# the list\nAcme Leda\n김수한\n';
  expect(customerNameOffenders({ title: '', added: addedDiffLines(diff('src/x.ts', ['const client = "Acme Leda";'])), namesText: names }))
    .toEqual([{ where: 'diff', label: 'customer #1' }]);
  expect(customerNameOffenders({ title: 'acme leda: fix', added: [], namesText: names }))
    .toEqual([{ where: 'title', label: 'customer #1' }]);
  expect(customerNameOffenders({ title: '', added: addedDiffLines(diff('src/x.ts', ['// 주석에도 김수한이 남는다'])), namesText: names }))
    .toEqual([{ where: 'diff', label: 'customer #2' }]); // 주석도 RED: 이름은 git에 남는다
});

test('nameless diffs are GREEN · a missing or empty list passes', () => {
  const names = 'Acme Leda\n';
  expect(customerNameOffenders({ title: 'plain fix', added: addedDiffLines(diff('src/x.ts', ['const a = 1;'])), namesText: names })).toEqual([]);
  expect(customerNameOffenders({ title: 'Acme Leda', added: [], namesText: '# only comments\n' })).toBe('no-list');
  expect(customerNameOffenders({ title: 'Acme Leda', added: ['+x'], namesText: '' })).toBe('no-list');
});

test('a real git worktree: the gate runs on the merge-base diff and stays GREEN for a nameless commit', () => {
  const dir = mkdtempSync(join(tmpdir(), 'custname-'));
  const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const list = join(dir, 'names.txt');
  const log: string[] = [];
  try {
    git('init', '-q', '-b', 'main'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't'); git('config', 'commit.gpgsign', 'false');
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'src', 'a.ts'), 'export const a = 1;\n');
    git('add', '-A'); git('commit', '-qm', 'base'); git('checkout', '-qb', 'pr');
    writeFileSync(join(dir, 'src', 'a.ts'), 'export const a = 1;\nexport const b = 2;\n');
    git('commit', '-qam', 'nameless');
    writeFileSync(list, 'Acme Leda\n');
    expect(runCustomerNameRatchet({ cwd: dir, base: 'main', listPath: list, title: 'plain change', log: m => log.push(m) })).toBe(0);
    writeFileSync(join(dir, 'src', 'a.ts'), 'export const a = 1;\nexport const b = 2;\n// done for Acme Leda\n');
    git('commit', '-qam', 'names a customer');
    const rc = runCustomerNameRatchet({ cwd: dir, base: 'main', listPath: list, title: 'plain change', log: m => log.push(m) });
    expect(rc).toBe(1);
    expect(log.join('\n')).toContain('diff customer #1');
    expect(log.join('\n')).not.toContain('Acme Leda'); // 사유에 이름이 나오면 그 자체로 실패
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('this tree adds no listed name (live list read if present)', () => {
  const log: string[] = [];
  expect(runCustomerNameRatchet({ log: m => log.push(m) })).toBe(0);
});
