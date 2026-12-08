import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cachedNameGuard, parseDenylist, scanForNames } from './index.js';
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
