// OWNER-BODY-RESOLVE — the verdict ⊕ the breadth-first walk ⊕ the stand-in row (pure · plus the policy parse).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bodyVerdictOf, loadOwnerBodyPolicy, parseOwnerBodyPolicy, proxyRequestRow, recordProxyRequest, resolveOwnerBody, resolvedBodyField, type OwnerBodyFacts } from './index.js';
import { actBodyOf } from './act-body.js';

const P = loadOwnerBodyPolicy();
const facts = (act: Record<string, 'act' | 'observe-only' | 'not-a-loop'>, tick: Record<string, boolean>, map: Record<string, { deputy?: string; up?: string }> = {}): OwnerBodyFacts =>
  ({ act: a => act[a] ?? 'act', ticking: a => tick[a] ?? false, deputy: a => map[a]?.deputy ?? null, up: a => map[a]?.up ?? null });

describe('owner-body verdict', () => {
  test('a seat acts · a bodiless seat does not · observe-only never acts · a loop acts only while it ticks', () => {
    const f = facts({ OP: 'not-a-loop', OLD: 'not-a-loop', TC: 'observe-only' }, { TC: true, DSP: true });
    expect(bodyVerdictOf('OP', f, P).verdict).toBe('acting');
    expect(bodyVerdictOf('OLD', f, { seatsWithoutBody: ['OLD'] }).verdict).toBe('no-body');
    expect(bodyVerdictOf('TC', f, P).verdict).toBe('observe-only');
    expect(bodyVerdictOf('DSP', f, P).verdict).toBe('acting');
    expect(bodyVerdictOf('BRD', f, P).verdict).toBe('silent');
  });
  test('act-body: the observe-only kinds of the policy · a card with no kind and no registered body observes', () => {
    const af = { agentOf: (a: string) => (a === 'OP' ? null : a.toLowerCase()), entryKind: (id: string) => (id === 'tc' ? 'elan-organ.observe' : id === 'dsp' ? 'dsp.observe' : null), registered: (id: string) => id === 'g' };
    expect([actBodyOf('OP', af, P.observeOnlyBodies), actBodyOf('TC', af, P.observeOnlyBodies), actBodyOf('DSP', af, P.observeOnlyBodies), actBodyOf('G', af, P.observeOnlyBodies), actBodyOf('X', af, P.observeOnlyBodies)])
      .toEqual(['not-a-loop', 'observe-only', 'act', 'act', 'observe-only']);
  });
});

describe('owner-body walk', () => {
  const map = { A: { deputy: 'B', up: 'C' }, B: { up: 'D' }, C: { up: 'E' } };
  test('self · deputy · breadth-first (a dead deputy branch never hides an acting up)', () => {
    expect(resolveOwnerBody('A', facts({}, { A: true }, map), P)).toMatchObject({ resolved_body: 'A', via: 'self', why: null });
    expect(resolveOwnerBody('A', facts({}, { B: true }, map), P)).toMatchObject({ resolved_body: 'B', via: 'deputy' });
    // B (deputy) silent · C (up of A) acting — found before D (up of B), breadth-first
    expect(resolveOwnerBody('a', facts({}, { C: true, D: true }, map), P)).toMatchObject({ owner: 'A', resolved_body: 'C', via: 'up', path: ['A', 'B', 'C'] });
  });
  test('exclude: never returned, still walked through', () => {
    expect(resolveOwnerBody('A', facts({}, { A: true, C: true, E: true }, map), P, { exclude: ['A', 'C'] })).toMatchObject({ resolved_body: 'E', via: 'up' });
  });
  test('nobody acts → the stand-in body · one row ⊕ one card per key', () => {
    const r = resolveOwnerBody('A', facts({ A: 'observe-only' }, {}, map), P);
    expect([r.resolved_body, r.via, r.proxy]).toEqual([P.proxy.body, 'proxy', true]);
    expect(resolvedBodyField(r)).toMatchObject({ resolved_body: P.proxy.body, resolved_via: 'proxy' });
    const root = mkdtempSync(join(tmpdir(), 'owner-body-'));
    const cards: string[] = [];
    const port = { card: (_t: string, _f: string, b: string) => { cards.push(b); return true; } };
    const row = proxyRequestRow({ key: 'k1', door: 'rx', ask: 'do it', resolved: r, now: new Date('2026-12-18T14:00:00Z') }, P);
    expect(recordProxyRequest(root, row, P, port)).toEqual({ written: true, carded: true });
    expect(recordProxyRequest(root, row, P, port)).toEqual({ written: false, carded: false });
    expect(cards.length).toBe(1);
  });
  test('policy: a broken file is loud', () => {
    expect(() => parseOwnerBodyPolicy({ observe_only_bodies: [], proxy: { body: 'X', ledger: '../x.jsonl', card_to: 'OP', card_from: 'Y' } })).toThrow(/proxy.ledger/);
    expect(() => parseOwnerBodyPolicy({ observe_only_bodies: 'x', proxy: {} })).toThrow();
  });
  test('r1: parallel callers of one key (separate processes) write one row and send one card', async () => {
    const root = mkdtempSync(join(tmpdir(), 'owner-body-par-'));
    const script = join(root, 'call.ts');
    writeFileSync(script, `import { appendFileSync } from 'node:fs';
import { loadOwnerBodyPolicy, proxyRequestRow, recordProxyRequest } from ${JSON.stringify(join(import.meta.dir, 'index.ts'))};
const P = loadOwnerBodyPolicy();
const r = { owner: 'A', resolved_body: P.proxy.body, via: 'proxy' as const, path: ['A'], why: 'x', proxy: true as const };
recordProxyRequest(${JSON.stringify(root)}, proxyRequestRow({ key: 'par', door: 'rx', ask: 'x', resolved: r, now: new Date() }, P), P,
  { card: () => { appendFileSync(${JSON.stringify(join(root, 'cards.txt'))}, 'c\\n'); return true; } });
`);
    const procs = Array.from({ length: 6 }, () => Bun.spawn([process.execPath, script], { stdout: 'ignore', stderr: 'inherit' }));
    await Promise.all(procs.map(p => p.exited));
    const rows = readFileSync(join(root, P.proxy.ledger), 'utf8').trim().split('\n').filter(l => l.includes('"par"'));
    expect([rows.length, readFileSync(join(root, 'cards.txt'), 'utf8').trim().split('\n').length]).toEqual([1, 1]);
  }, 30_000);
});
