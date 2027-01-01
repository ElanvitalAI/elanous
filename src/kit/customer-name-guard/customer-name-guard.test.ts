import { expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cachedNameGuard, maskNames, nameList, parseDenylist, readNames, scanForNames, shortForms } from './index.js';
import { gitAt } from '../../git-fs/smart-run.js';
import { commitMayNotLeave } from './commit.js';
import { trainSquashMessage } from './squash-message.js';
import { vetoFor } from '../../land-graph/land-graph.js';

// Fictional names only — the real list lives outside git.
const names = parseDenylist('# comment\nAcmeco\n아크미\n\n  Zeta Labs  \n');

test('CUSTOMER-NAME-SCRUB denylist: comments and blanks dropped · trimmed', () => {
  expect(names).toEqual(['Acmeco', '아크미', 'Zeta Labs']);
});

test('CUSTOMER-NAME-SCRUB scan: PR title · added diff lines only · case-insensitive · names never echoed (customer #k)', () => {
  expect(scanForNames({ title: 'fix: ACMECO parts', added: ['+const a = 1;', '+// 아크미 rehearsal', '-// Zeta Labs removed'] }, names))
    .toEqual([{ where: 'title', label: 'customer #1' }, { where: 'diff', label: 'customer #2' }]);
  expect(scanForNames({ title: 'Zeta  Labs launch', added: [] }, names)).toEqual([{ where: 'title', label: 'customer #3' }]);
  // a Latin name inside a longer word is not a hit (word boundaries) · a Korean name keeps its particle (아크미가 = hit)
  expect(scanForNames({ title: 'acmecorporation', added: [] }, names)).toEqual([]);
  expect(scanForNames({ title: '아크미가 요청', added: [] }, names)).toEqual([{ where: 'title', label: 'customer #2' }]);
  expect(scanForNames({ title: 'clean', added: ['+ok', '+++ b/acmeco.ts'] }, names)).toEqual([]);
});

test('CUSTOMER-NAME-SCRUB squash message: title (#N) · one clean summary line · cell · PR — a summary naming a customer is dropped', () => {
  expect(trainSquashMessage({ number: 9, title: 'feat: page', body: '## S\n**S** — The team writes its page.\n\n칸: ORGAN-HTML-REPORT\n' }, names))
    .toEqual({ subject: 'feat: page (#9)', body: 'S — The team writes its page.\n\n칸: ORGAN-HTML-REPORT\nPR: #9' });
  expect(trainSquashMessage({ number: 9, title: 'feat: page (#9)', body: 'Built for Acmeco rehearsal.\n칸: X-1' }, names))
    .toEqual({ subject: 'feat: page (#9)', body: '칸: X-1\nPR: #9' });
  expect(trainSquashMessage({ number: 3, title: 't', body: null }, names)).toEqual({ subject: 't (#3)', body: 'PR: #3' });
});

test('CUSTOMER-NAME-SCRUB land veto: a car whose title or added lines name a customer is held «customer-name» · another car is not · cached per head', () => {
  const dir = mkdtempSync(join(tmpdir(), 'name-guard-'));
  try {
    const list = join(dir, 'customer-names.txt');
    writeFileSync(list, 'Acmeco\n');
    let reads = 0;
    const guard = cachedNameGuard({ listPath: list, cacheDir: join(dir, 'cache'),
      read: (pr) => { reads++; return pr.number === 7 ? { added: ['+// Acmeco rehearsal'] } : { added: ['+x'] }; } });
    const base = { head: 'a'.repeat(40), base: 'main', draft: false, state: 'OPEN' as const, title: 't', author: 'OP', files: [] };
    const d = { org: undefined, judHold: () => null, nameGuard: guard } as never;
    expect(vetoFor(d, {}, { ...base, number: 7 })).toBe('customer-name: diff customer #1 — rename the PR title / drop the name from the added lines (a new commit · no history rewrite)');
    expect(vetoFor(d, {}, { ...base, number: 8, head: 'b'.repeat(40) })).toBeNull();
    vetoFor(d, {}, { ...base, number: 7 });
    expect(reads).toBe(2);
    // no list → no hold (unconfigured is observable, never a stop of every car)
    const none = cachedNameGuard({ listPath: join(dir, 'absent.txt'), cacheDir: join(dir, 'c2'), read: () => ({ added: ['+Acmeco'] }) });
    expect(none({ ...base, number: 9 })).toBeNull();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('CUSTOMER-NAMES-LAST-GOOD-COPY: a list that is away is answered by its last good copy · an empty list is an answer · the copy is owner-only', () => {
  const dir = mkdtempSync(join(tmpdir(), 'name-copy-'));
  try {
    const list = join(dir, 'customer-names.txt'), copy = `${list}.last-good`;
    expect(readNames(list)).toBeNull(); // neither is there
    writeFileSync(list, 'Acmeco\n');
    expect(readNames(list)).toEqual(['Acmeco']);
    expect([readFileSync(copy, 'utf8'), statSync(copy).mode & 0o777]).toEqual(['Acmeco\n', 0o600]);
    writeFileSync(list, 'Acmeco\nZeta Labs\n'); readNames(list);
    const away: Record<string, () => void> = { missing: () => {}, directory: () => mkdirSync(list), notUtf8: () => writeFileSync(list, Buffer.from([0xff, 0xfe, 0x41])) };
    if (process.getuid?.() !== 0) away.permission = () => { writeFileSync(list, 'Other\n'); chmodSync(list, 0); };
    for (const [name, make] of Object.entries(away)) {
      rmSync(list, { recursive: true, force: true }); make();
      expect([name, readNames(list)]).toEqual([name, ['Acmeco', 'Zeta Labs']]);
    }
    const guard = cachedNameGuard({ listPath: list, cacheDir: join(dir, 'cache'), read: () => ({ added: [] }) });
    expect(guard({ number: 1, head: 'a'.repeat(40), title: 'Zeta Labs page' })).toStartWith('customer-name: title customer #2');
    rmSync(list, { force: true }); writeFileSync(list, '# nobody\n');
    expect(readNames(list)).toEqual([]);
    expect(readFileSync(copy, 'utf8')).toBe('Acmeco\nZeta Labs\n');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('CUSTOMER-NAMES-LAST-GOOD-COPY: a corrected title lets the same head go · an added line stays held · an older scan is read anew', () => {
  const dir = mkdtempSync(join(tmpdir(), 'name-title-'));
  try {
    const list = join(dir, 'customer-names.txt'), cacheDir = join(dir, 'cache'), head = 'a'.repeat(40);
    writeFileSync(list, 'Acmeco\nZeta Labs\n');
    let reads = 0;
    const guard = cachedNameGuard({ listPath: list, cacheDir, read: pr => { reads++; return { added: pr.number === 2 ? ['+Acmeco'] : [] }; } });
    expect(guard({ number: 1, head, title: 'Acmeco page' })).toStartWith('customer-name: title customer #1 —');
    expect(guard({ number: 1, head, title: 'page' })).toBeNull();
    expect(reads).toBe(1);
    expect(guard({ number: 2, head, title: 'Zeta Labs page' })).toStartWith('customer-name: title customer #2 · diff customer #1 —');
    writeFileSync(join(cacheDir, `2-${head}.json`), JSON.stringify([{ where: 'title', label: 'customer #1' }]));
    expect(guard({ number: 2, head, title: 'page' })).toStartWith('customer-name: diff customer #1 —');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('CUSTOMER-NAMES-LOST: a list that is gone with its copy is «lost», one that never was is «none», and a list nobody can read is no absence', () => {
  const dir = mkdtempSync(join(tmpdir(), 'name-lost-'));
  try {
    const list = join(dir, 'customer-names.txt'), state = () => nameList(list, () => {}).state;
    expect(state()).toBe('none');
    mkdirSync(list);
    expect(state()).toBe('lost');
    rmSync(list, { recursive: true }); writeFileSync(list, 'Acmeco\n');
    expect([state(), readFileSync(`${list}.was-read`, 'utf8').includes('Acmeco'), statSync(`${list}.was-read`).mode & 0o777]).toEqual(['read', false, 0o600]);
    rmSync(list);
    expect(state()).toBe('read');
    rmSync(`${list}.last-good`);
    expect(state()).toBe('lost');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('CUSTOMER-NAMES-LOST: a commit with a listed name in any file does not leave, and neither does one that cannot be looked through', () => {
  const dir = mkdtempSync(join(tmpdir(), 'name-commit-'));
  try {
    const list = join(dir, 'customer-names.txt'), repo = join(dir, 'repo'), sh = (...a: string[]) => Bun.spawnSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: repo }).stdout.toString().trim();
    mkdirSync(repo); sh('init', '-qb', 'main');
    const commit = (text: string) => { writeFileSync(join(repo, 'a page.ts'), text); sh('add', '-A'); sh('commit', '-qm', 'x'); return sh('rev-parse', 'HEAD'); };
    const clean = commit('labs only, zetalabsother\n'), named = commit('made for Zeta  Labs\n'), why = (at: string) => commitMayNotLeave(gitAt(repo), at, list);
    expect(why(named)).toBeNull();   // this install has no list
    writeFileSync(list, 'Acmeco\nZeta Labs\n');
    expect([why(clean), why(named)]).toEqual([null, 'customer names stand in the files of the release: customer #2 in 1 files']);
    expect(why('f'.repeat(40))).toContain('could not be looked through');
    expect(commitMayNotLeave(gitAt(repo), undefined, list)).toContain('not known which commit');
    expect(commitMayNotLeave(gitAt(repo), undefined, join(dir, 'no-list.txt'))).toBeNull();
    rmSync(list); rmSync(`${list}.last-good`, { force: true }); rmSync(`${list}.was-read`, { force: true }); mkdirSync(list);
    expect(why(clean)).toContain('is gone');
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 60_000);

test('CUSTOMER-NAMES-LOST: a name with letters outside ASCII, in either way of writing, or only in the name of a file, is found', () => {
  const dir = mkdtempSync(join(tmpdir(), 'name-letters-'));
  try {
    const list = join(dir, 'customer-names.txt'), repo = join(dir, 'repo'), sh = (...a: string[]) => Bun.spawnSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: repo }).stdout.toString().trim();
    mkdirSync(repo); sh('init', '-qb', 'main');
    const why = (text: string, path = 'page.ts') => {
      sh('rm', '-rqf', '--ignore-unmatch', '.'); mkdirSync(repo, { recursive: true });
      writeFileSync(join(repo, path), text); sh('add', '-A'); sh('commit', '-qm', 'x', '--allow-empty');
      return commitMayNotLeave(gitAt(repo), sh('rev-parse', 'HEAD'), list)?.match(/customer #\d in \d files/u)?.[0] ?? null;
    };
    writeFileSync(list, '가상조르플리\nÉtoilé Zorplï\nÅÉ\n');
    for (const form of ['NFC', 'NFD']) {
      const written = (text: string) => text.normalize(form);
      expect([why(written('가상조르플리는 여기\n')), why(written('for ÉTOILÉ ZORPLÏ\n')), why(written('for étoilé zorplï\n')), why(written('to Åé.\n'))])
        .toEqual(['customer #1 in 1 files', 'customer #2 in 1 files', 'customer #2 in 1 files', 'customer #3 in 1 files']);
      expect(why('nothing\n', written('가상조르플리.ts'))).toBe('customer #1 in 1 files');
      expect(maskNames(written('for étoilé zorplï'), ['Étoilé Zorplï'])).toBe('for [customer #1]');
    }
    expect(why('etoile zorpli, 가상 조르\n')).toBeNull();
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 60_000);

test('CUSTOMER-NAMES-LOST: a short form belongs to the name above it, and the names stay what they were', () => {
  const text = '# short: nobody\nAcmeco\n# short: ac, AC3\n# a remark\nZeta Labs\n\n#Short: zl\n';
  expect(parseDenylist(text)).toEqual(['Acmeco', 'Zeta Labs']);
  expect(shortForms(text)).toEqual([['ac', 'AC3'], ['zl']]);
});
