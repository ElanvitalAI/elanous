// DSP-ACT-HOT-PATH — foldCases is linear and folds every ledger exactly as the copy-per-row fold did (same cases, same key
// order, same history, same meta). Reference = the pre-12-15 fold, updated for explicit incident owner handoffs.
import { describe, expect, test } from 'bun:test';
import { foldCases, type Case, type CaseRow, type CaseState } from './index.js';

/** The copy-per-row fold (O(n²) in one case's rows) — the decision oracle. */
function referenceFold(rows: readonly CaseRow[]): Case[] {
  const by = new Map<string, Case>();
  for (const r of rows) {
    if (!r || typeof r.id !== 'string' || !r.state) continue;
    const prev = by.get(r.id);
    if (r.note) {
      // changeOwner persists an explicit owner on a note; ordinary notes retain the existing owner.
      if (prev) by.set(r.id, { ...prev, owner: r.owner ?? prev.owner, updatedAt: r.at, meta: { ...prev.meta, ...(r.meta ?? {}) }, history: [...prev.history, { state: prev.state, at: r.at, by: r.by, why: r.why, note: true }] });
      continue;
    }
    if (r.state === 'detected') {
      by.set(r.id, { id: r.id, domain: r.domain, subject: r.subject ?? prev?.subject ?? r.id, owner: r.owner ?? prev?.owner ?? '?', slaMin: r.slaMin ?? prev?.slaMin ?? 60,
        state: 'detected', detectedAt: r.at, updatedAt: r.at, meta: { ...(r.meta ?? {}) }, history: [...(prev?.history ?? []), { state: r.state, at: r.at, by: r.by, why: r.why }] });
    } else if (prev) {
      by.set(r.id, { ...prev, state: r.state, updatedAt: r.at, meta: { ...prev.meta, ...(r.meta ?? {}) }, history: [...prev.history, { state: r.state, at: r.at, by: r.by, why: r.why }] });
    }
  }
  return [...by.values()];
}

/** Deterministic rows: notes before any detection · re-detection after resolve · overlapping meta keys · torn rows. */
function rowsFor(seed: number, n: number): CaseRow[] {
  let x = seed;
  const rnd = (k: number): number => { x = (x * 1103515245 + 12345) % 2147483648; return x % k; };
  const states: CaseState[] = ['detected', 'acting', 'resolved', 'escalated'];
  const out: CaseRow[] = [];
  for (let i = 0; i < n; i++) {
    const id = `k-${rnd(7)}`; const at = new Date(Date.UTC(2026, 11, 15, 0, 0, i)).toISOString();
    const meta = rnd(3) === 0 ? undefined : { count: i, [`f${rnd(4)}`]: rnd(100), ...(rnd(5) === 0 ? { detectors: ['DSP', `S${rnd(3)}`] } : {}) };
    if (rnd(11) === 0) { out.push(null as unknown as CaseRow); continue; }
    if (rnd(13) === 0) { out.push({ id, domain: 'incident', at, by: 'X', why: 'stateless' } as unknown as CaseRow); continue; }
    const note = rnd(2) === 0;
    out.push({ id, domain: 'incident', state: note ? 'detected' : states[rnd(4)]!, at, by: `B${rnd(3)}`, why: `w${i}`,
      ...(note ? { note: true as const } : {}), ...(rnd(4) === 0 ? { subject: `s${i}`, owner: `O${rnd(3)}`, slaMin: 10 + rnd(50) } : {}), ...(meta ? { meta } : {}) });
  }
  return out;
}

describe('foldCases (linear) = the copy-per-row fold', () => {
  test('seeds 1..20 · 400 rows each: identical cases, key order and JSON', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const rows = rowsFor(seed, 400);
      expect(JSON.stringify(foldCases(rows))).toBe(JSON.stringify(referenceFold(rows)));
      expect(foldCases(rows)).toEqual(referenceFold(rows));
    }
  });

  test('owner handoff notes override the prior owner in both folds', () => {
    const rows: CaseRow[] = [
      { id: 'handoff', domain: 'incident', state: 'detected', at: '2026-12-22T00:00:00Z', by: 'sensor', why: 'open', owner: 'O1' },
      { id: 'handoff', domain: 'incident', state: 'detected', note: true, at: '2026-12-22T00:01:00Z', by: 'OP', why: 'handoff', owner: 'O0' },
    ];
    expect(foldCases(rows)[0]!.owner).toBe('O0');
    expect(referenceFold(rows)[0]!.owner).toBe('O0');
  });

  test('a JSON-parsed `__proto__` meta key stays an own data property (as the spread did) · the prototype is untouched', () => {
    const rows = [
      JSON.parse('{"id":"p","domain":"incident","state":"detected","at":"2026-12-15T00:00:00.000Z","by":"A","why":"w","meta":{"__proto__":{"polluted":true},"a":1}}'),
      JSON.parse('{"id":"p","domain":"incident","state":"detected","note":true,"at":"2026-12-15T00:00:01.000Z","by":"B","why":"n","meta":{"__proto__":{"x":2},"b":2}}'),
    ] as CaseRow[];
    const got = foldCases(rows)[0]!;
    expect(JSON.stringify(got)).toBe(JSON.stringify(referenceFold(rows)[0]));
    expect(Object.getPrototypeOf(got.meta)).toBe(Object.prototype);
    expect((got.meta as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.keys(got.meta)).toEqual(['__proto__', 'a', 'b']);
  });

  test('a row never shares its meta object with the folded case (the fold owns what it merges into)', () => {
    const meta = { a: 1 };
    const rows: CaseRow[] = [
      { id: 'm', domain: 'incident', state: 'detected', at: '2026-12-15T00:00:00.000Z', by: 'A', why: 'w', meta },
      { id: 'm', domain: 'incident', state: 'acting', at: '2026-12-15T00:00:01.000Z', by: 'A', why: 'x', meta: { b: 2 } },
    ];
    foldCases(rows);
    expect(meta).toEqual({ a: 1 });
  });

  test('one case with 60,000 merge notes folds in linear time (12-15: flood:WORK-STIMULUS-PULL 57,913 notes · 4–13 s per read)', () => {
    const rows: CaseRow[] = [{ id: 'flood:W', domain: 'incident', state: 'detected', at: '2026-12-15T00:00:00.000Z', by: 'W', why: 'open', meta: { count: 1 } }];
    for (let i = 0; i < 60_000; i++) rows.push({ id: 'flood:W', domain: 'incident', state: 'detected', note: true, at: '2026-12-15T00:00:01.000Z', by: 'W', why: `merged ${i}`, meta: { count: i + 2 } });
    const t0 = performance.now();
    const [c] = foldCases(rows);
    const ms = performance.now() - t0;
    expect([c!.history.length, c!.meta.count]).toEqual([60_001, 60_001]);
    expect(ms).toBeLessThan(1_500); // the copy-per-row fold: ~1.8e9 entry copies (seconds); linear: tens of ms
  });
});
