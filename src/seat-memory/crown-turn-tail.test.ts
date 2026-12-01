// ELN-OP-CROWN-MEMORY S1/S2 (+ MEMORY-CORE-BLOCK FU 11-29) — the turn tail over a real seat store (temp dir). Expectations are
// independent literals (rule 11).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pinSeatMemory, saveSeatMemory } from './seat-memory.js';
import { crownTurnTail } from './seat-memory-layers.js';

const CAPS = { prefix: 'crown-', turnMaxCards: 15, turnMaxChars: 1500, turnCardChars: 70, updateMaxChars: 1500 };
const T = Date.parse('2026-11-28T12:00:00.000Z');
const card = (name: string, until: string, body: string) => ({ name, description: `범위 · 대상 MK · 만료 ${until}`, type: 'feedback', body });
const crownGate = (name: string) => ({
  origin: 'test.crown-tail',
  meta: { kind: '교정' as const, scope: 'seat' as const, sourceEventId: `decision:${name}`, reason: 'test directive' },
});
const withDir = (fn: (dir: string) => void): void => {
  const dir = mkdtempSync(join(tmpdir(), 'crown-tail-'));
  try { fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
};
const stamp = (dir: string, name: string, iso: string): void => { const t = new Date(iso); utimesSync(join(dir, `${name}.md`), t, t); };

describe('crown turn tail', () => {
  test('S2: one description line per live card (body stays out) · expired skipped · S1: lines after the snapshot', () => withDir((dir) => {
    saveSeatMemory({ name: 'old-fact', description: 'an old fact', type: 'project', body: 'old body' }, dir, 'OP');
    const snapshot = '- [old-fact](old-fact.md) — an old fact';
    saveSeatMemory(card('crown-1128-mk-docs-only-aaaaaa', '2026-11-28T14:00:00.000Z', 'A body'), dir, 'OP', crownGate('crown-1128-mk-docs-only-aaaaaa'));
    saveSeatMemory(card('crown-1128-tc-release-never-bbbbbb', '2026-11-29T12:00:00.000Z', 'B body'), dir, 'OP', crownGate('crown-1128-tc-release-never-bbbbbb'));
    saveSeatMemory(card('crown-1127-ux-pwa-only-cccccc', '2026-11-28T11:00:00.000Z', 'C body'), dir, 'OP', crownGate('crown-1127-ux-pwa-only-cccccc'));
    saveSeatMemory({ name: 'new-fact', description: 'a new fact', type: 'project', body: 'new body' }, dir, 'OP');
    stamp(dir, 'crown-1128-mk-docs-only-aaaaaa', '2026-11-28T10:00:00.000Z');
    stamp(dir, 'crown-1128-tc-release-never-bbbbbb', '2026-11-28T09:00:00.000Z');
    const tail = crownTurnTail({ seat: 'OP', dir, nowMs: T, snapshot }, CAPS)!;
    expect(tail.cards).toEqual(['crown-1128-mk-docs-only-aaaaaa', 'crown-1128-tc-release-never-bbbbbb']);
    expect(tail.text.split('\n')).toContain('- crown-1128-mk-docs-only-aaaaaa — 범위 · 대상 MK · 만료 2026-11-28T14:00:00.000Z');
    expect(tail.text).not.toContain('A body');
    expect(tail.text).not.toContain('- crown-1127-ux-pwa-only-cccccc —'); // expired: not a tail card (S1 may still list its new index line)
    expect(tail.text).toContain('- [new-fact](new-fact.md) — a new fact');
    expect(tail.text).not.toContain('- [old-fact]');
    expect(tail.text).not.toContain('- [crown-1128-mk-docs-only-aaaaaa]'); // already carried by S2
    expect(crownTurnTail({ seat: 'OP', dir, nowMs: Date.parse('2026-11-30T00:00:00.000Z'), snapshot: null }, CAPS)).toBeNull();
  }));

  test('40 cards with no expiry: pinned first → newest write · superseded skipped · ≤15 cards · ≤1500 chars', () => withDir((dir) => {
    const save = (name: string, iso: string, description = `\u{1F451} 지시 ${name} · ${'설명'.repeat(60)}`) => {
      saveSeatMemory({ name, description, type: 'feedback', body: `본문 ${name} ${'b'.repeat(1300)}` }, dir, 'OP', crownGate(name)); stamp(dir, name, iso);
    };
    save('crown-1120-pin-a', '2026-11-20T00:00:00.000Z'); pinSeatMemory('crown-1120-pin-a', dir); stamp(dir, 'crown-1120-pin-a', '2026-11-20T00:00:00.000Z');
    save('crown-1120-pin-b', '2026-11-20T00:01:00.000Z'); pinSeatMemory('crown-1120-pin-b', dir); stamp(dir, 'crown-1120-pin-b', '2026-11-20T00:01:00.000Z');
    for (let i = 0; i < 31; i++) save(`crown-1121-old-${String(i).padStart(2, '0')}`, `2026-11-21T00:${String(i).padStart(2, '0')}:00.000Z`);
    for (let i = 1; i <= 5; i++) save(`crown-1129-new-${i}`, `2026-11-29T10:0${i}:00.000Z`);
    for (const n of ['crown-1129-sup-a', 'crown-1129-sup-b']) {
      save(n, '2026-11-29T11:00:00.000Z');
      const path = join(dir, `${n}.md`);
      const text = readFileSync(path, 'utf8');
      const m = /^triage: (\{.*\})$/mu.exec(text);
      const triage = { ...(m ? JSON.parse(m[1]!) as Record<string, unknown> : { kind: '교정', scope: 'seat', source: 'decision:x', reason: 'r', seat: 'OP', day: '2026-11-29', hash: '0000000000000000', count: 1 }), supersededBy: 'crown-1129-new-5.md' };
      writeFileSync(path, m ? text.replace(m[0], `triage: ${JSON.stringify(triage)}`) : text.replace('\ntype: feedback\n', `\ntype: feedback\ntriage: ${JSON.stringify(triage)}\n`));
      stamp(dir, n, '2026-11-29T11:00:00.000Z');
    }
    const tail = crownTurnTail({ seat: 'OP', dir, nowMs: T, snapshot: null }, CAPS)!;
    expect(tail.cards.slice(0, 7)).toEqual(['crown-1120-pin-b', 'crown-1120-pin-a', 'crown-1129-new-5', 'crown-1129-new-4', 'crown-1129-new-3', 'crown-1129-new-2', 'crown-1129-new-1']);
    expect(tail.cards.filter((n) => n.includes('sup-'))).toEqual([]);
    expect(tail.cards.length).toBeGreaterThanOrEqual(12);
    expect(tail.cards.length).toBeLessThanOrEqual(15);
    expect(tail.text).not.toContain('본문 ');
    const lines = tail.text.split('\n').slice(1);
    expect(lines.join('\n').length).toBeLessThanOrEqual(1500);
    // the description is clipped to 70 code points (69 ⊕ «…»)
    expect(lines[0]).toBe(`- crown-1120-pin-b — \u{1F451} 지시 crown-1120-pin-b · ${'설명'.repeat(22)}설…`);
  }));

  test('a pin survives a same-name update (the mark is in the card)', () => withDir((dir) => {
    saveSeatMemory(card('crown-1120-keep', '2099-01-01T00:00:00.000Z', 'v1'), dir, 'OP', crownGate('crown-1120-keep'));
    pinSeatMemory('crown-1120-keep', dir);
    saveSeatMemory(card('crown-1120-keep', '2099-01-01T00:00:00.000Z', 'v2'), dir, 'OP', crownGate('crown-1120-keep'));
    expect(readFileSync(join(dir, 'crown-1120-keep.md'), 'utf8')).toContain('\npinned: true\n');
  }));
});
