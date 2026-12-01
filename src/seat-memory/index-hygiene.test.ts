// MEMORY-INDEX-HYGIENE (내부 문서 `MEMORY-CONTRACT` §6a ①②) — a real seat store in a temp dir. Literal expectations (rule 11).
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildSeatMemoryIndexBlock, saveSeatMemory } from './seat-memory.js';

const NOW = Date.parse('2026-11-29T00:00:00.000Z');
const withDir = (fn: (dir: string) => void): void => {
  const dir = mkdtempSync(join(tmpdir(), 'mem-hygiene-'));
  try { fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
};
const card = (dir: string, name: string, until: string): void => {
  saveSeatMemory({ name, description: `지시 · 대상 MK · 만료 ${until}`, type: 'feedback', body: `${name} body` }, dir, 'OP', {
    origin: 'test.index-hygiene',
    meta: { kind: '교정', scope: 'seat', sourceEventId: `decision:${name}`, reason: 'test directive' },
  });
};
const filler = (n: number): string => Array.from({ length: n }, (_, i) => `- [old-${i}](old-${i}.md) — ${'o'.repeat(40)}`).join('\n');

describe('② a new index line goes to the live list, never under a heading', () => {
  test('above the first heading, below the last live line (the blank separator stays)', () => withDir((dir) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'MEMORY.md'), '- [live-rule](live-rule.md) — live\n\n## 무효로 한 것\n- [old-rule](old-rule.md) — invalid\n');
    saveSeatMemory({ name: 'new-rule', description: 'new', type: 'feedback', body: 'new body' }, dir, 'OP');
    expect(readFileSync(join(dir, 'MEMORY.md'), 'utf8')).toBe(
      '- [live-rule](live-rule.md) — live\n- [new-rule](new-rule.md) — new\n\n## 무효로 한 것\n- [old-rule](old-rule.md) — invalid\n');
  }));

  test('no heading → appended at the end (unchanged behaviour) · an existing line is replaced in place', () => withDir((dir) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'MEMORY.md'), '- [a](a.md) — a\n');
    saveSeatMemory({ name: 'b', description: 'b', type: 'feedback', body: 'b body' }, dir, 'OP');
    saveSeatMemory({ name: 'a', description: 'a2', type: 'feedback', body: 'a body' }, dir, 'OP');
    expect(readFileSync(join(dir, 'MEMORY.md'), 'utf8')).toBe('- [a](a.md) — a2\n- [b](b.md) — b\n');
  }));
});

describe('① an overflowing session-start index keeps live crown- cards', () => {
  test('a live crown card at the bottom survives the byte cap · an expired one does not · order stays', () => withDir((dir) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'MEMORY.md'), `${filler(10)}\n`);
    card(dir, 'crown-1128-mk-docs-only', '2099-01-01T00:00:00.000Z');
    card(dir, 'crown-1101-mk-old', '2026-11-02T00:00:00.000Z');
    const built = buildSeatMemoryIndexBlock('OP', dir, { maxBytes: 300, nowMs: NOW })!;
    expect(built.truncated).toBe(true);
    expect(built.block).toContain('[crown-1128-mk-docs-only]');
    expect(built.block).not.toContain('[crown-1101-mk-old]');
    expect(built.block).toContain('- [old-0](old-0.md)');
    expect(built.block).not.toContain('- [old-9](old-9.md)');
    expect(built.block.indexOf('- [old-0]')).toBeLessThan(built.block.indexOf('[crown-1128-mk-docs-only]'));
    expect(built.bytes).toBeLessThanOrEqual(300);
  }));

  test('the line cap also leaves room for the live card', () => withDir((dir) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'MEMORY.md'), `${filler(5)}\n`);
    card(dir, 'crown-1128-tc-never-release', '2099-01-01T00:00:00.000Z');
    const built = buildSeatMemoryIndexBlock('OP', dir, { maxLines: 3, nowMs: NOW })!;
    expect(built.lines).toBe(3);
    expect(built.block).toContain('- [old-0](old-0.md)');
    expect(built.block).toContain('- [old-1](old-1.md)');
    expect(built.block).not.toContain('- [old-2](old-2.md)');
    expect(built.block).toContain('[crown-1128-tc-never-release]');
  }));

  test('no overflow → every line, same order as the file', () => withDir((dir) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'MEMORY.md'), `${filler(2)}\n`);
    card(dir, 'crown-1128-ux-pwa-only', '2099-01-01T00:00:00.000Z');
    const built = buildSeatMemoryIndexBlock('OP', dir, { nowMs: NOW })!;
    expect(built.truncated).toBe(false);
    expect(built.lines).toBe(3);
    expect(built.block.indexOf('- [old-1]')).toBeLessThan(built.block.indexOf('[crown-1128-ux-pwa-only]'));
  }));
});

describe('① FU (11-29) — the charter bundle first, then the newest write', () => {
  test('the headed sections at the bottom survive the cap · the newest entry is kept · old top lines go first', () => withDir((dir) => {
    mkdirSync(dir, { recursive: true });
    const charter = '# OP 기억 색인 (공용 헌장이 먼저)\n- 공용 헌장 = ../_common/charter-common.md\n- [character](character.md) — 캐릭터\n## 무효로 한 것\n- «옛 규칙» → 무효';
    writeFileSync(join(dir, 'MEMORY.md'), `${filler(10)}\n\n${charter}\n`);
    saveSeatMemory({ name: 'newest', description: 'n', type: 'project', body: 'newest body' }, dir, 'OP');
    const built = buildSeatMemoryIndexBlock('OP', dir, { maxBytes: 420, nowMs: NOW })!;
    expect(built.truncated).toBe(true);
    for (const line of charter.split('\n')) expect(built.block.split('\n')).toContain(line);
    expect(built.block).toContain('- [newest](newest.md) — n');
    expect(built.block).toContain('- [old-0](old-0.md)');
    expect(built.block).not.toContain('- [old-9](old-9.md)');
    expect(built.bytes).toBeLessThanOrEqual(420);
  }));

  test('the rest from both ends: the index top (pin zone) and the newest write · the old middle goes first', () => withDir((dir) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'MEMORY.md'), '');
    for (const n of ['a', 'b', 'c', 'd']) saveSeatMemory({ name: n, description: n.repeat(30), type: 'project', body: `${n} body` }, dir, 'OP');
    const set = (n: string, iso: string) => utimesSync(join(dir, `${n}.md`), new Date(iso), new Date(iso));
    set('a', '2026-11-01T00:00:00Z'); set('b', '2026-11-10T00:00:00Z'); set('c', '2026-11-05T00:00:00Z'); set('d', '2026-11-29T00:00:00Z');
    const built = buildSeatMemoryIndexBlock('OP', dir, { maxLines: 2, nowMs: NOW })!;
    expect(built.block).toContain('- [a](a.md)'); // index top = pin zone, however old
    expect(built.block).toContain('- [d](d.md)'); // newest write
    expect(built.block).not.toContain('- [b](b.md)');
    expect(built.block).not.toContain('- [c](c.md)');
  }));
});
