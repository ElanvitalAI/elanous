// ELAN-LEDGER-STALE-CLAIM units — expectations are literals; the dead pid is a real exited process.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElanLedger, orphanWhy, type ElanRow } from './elan-ledger.js';

const dirs: string[] = [];
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), 'elan-ledger-')); dirs.push(d); return d; };
const deadPid = (): number => Bun.spawnSync(['true']).pid;
// 출처: #42511 — fixture: a one-hour wall budget (the run4 promo template's wall_min) · max_active 3
const base = { template: 'promo-video', goal: 'g', owner: 'o', parent: null, maxActive: 3, staleMs: 3_600_000, reuse: null };

test('a broken ledger is not mistaken for an empty pool', () => {
  const root = tmp();
  const l = createElanLedger(root, () => new Date('2026-12-04T00:00:00Z'));
  for (const broken of ['{', 'null', '{"rows":null}']) {
    writeFileSync(join(root, 'promo-video.json'), broken);
    expect(() => l.claim({ ...base, area: 'x', holder: 'p' })).toThrow();
  }
});

test('an organ role does not take a dormant Elan belonging to another role', () => {
  const l = createElanLedger(tmp(), () => new Date('2026-12-04T00:00:00Z'));
  const probe = l.claim({ ...base, area: 'x', holder: 'p', role: 'probe' });
  if (!probe.ok) throw new Error(probe.detail);
  l.end(probe.row.id, 'p', 'done', null, 60, 3);
  const repro = l.claim({ ...base, area: 'x', holder: 'r', role: 'repro' });
  if (!repro.ok) throw new Error(repro.detail);
  expect(repro.row.id).toBe('elan-promo-video-2');
  expect(repro.warm).toBe(false);
  l.end(repro.row.id, 'r', 'done', null, 60, 3);
  const again = l.claim({ ...base, area: 'x', holder: 'p2', role: 'probe' });
  if (!again.ok) throw new Error(again.detail);
  expect(again.row.id).toBe('elan-promo-video-1');
  expect(again.warm).toBe(true);
  expect(l.end(again.row.id, 'p2', 'done', null, 60, 3)?.state).toBe('dormant');
  const third = l.claim({ ...base, area: 'x', holder: 'p3', role: 'probe' });
  if (!third.ok) throw new Error(third.detail);
  expect(third.row.id).toBe('elan-promo-video-1');
  expect(third.row.generation).toBe(3);
});

test('legacy unknown roles are fallback only and explicit mismatched wakes remain locked', () => {
  const l = createElanLedger(tmp(), () => new Date('2026-12-04T00:00:00Z'));
  const known = l.claim({ ...base, area: 'x', holder: 'known', role: 'probe', lane: '1' });
  const unknown = l.claim({ ...base, area: 'x', holder: 'unknown', lane: '2' });
  if (!known.ok || !unknown.ok) throw new Error('fixture claims failed');
  l.end(known.row.id, 'known', 'done', null, 60, 3);
  l.end(unknown.row.id, 'unknown', 'done', null, 60, 3);
  const preferred = l.claim({ ...base, area: 'x', holder: 'preferred', role: 'probe' });
  expect(preferred).toMatchObject({ ok: true, warm: true, row: { id: known.row.id } });
  l.end(known.row.id, 'preferred', 'done', null, 60, 3);
  expect(l.claim({ ...base, area: 'x', holder: 'wrong', role: 'repro', reuse: known.row.id })).toMatchObject({ ok: false, refused: 'locked' });
  const fallback = l.claim({ ...base, area: 'x', holder: 'fallback', role: 'repro', reuse: unknown.row.id });
  expect(fallback).toMatchObject({ ok: true, warm: true, row: { id: unknown.row.id, role: 'repro', generation: 2 } });
});

describe('ELAN-LEDGER-STALE-CLAIM', () => {
  test('a dead holder pid on this host is retired at the next claim, long before wall_min', () => {
    let t = Date.parse('2026-12-04T00:00:00Z');
    const l = createElanLedger(tmp(), () => new Date(t), { host: 'h1' });
    const a = l.claim({ ...base, area: 'x', holder: 'dead', holderPid: deadPid(), leaseMs: 120_000 });
    expect(a.ok).toBe(true);
    t += 30_000;
    const b = l.claim({ ...base, area: 'x', holder: 'next', leaseMs: 120_000 });
    expect(b.ok).toBe(true);
    if (b.ok && a.ok) expect(b.orphansRetired).toEqual([a.row.id]);
    if (a.ok) expect(l.get(a.row.id)?.state).toBe('retired');
  });

  test('a live holder on this host is kept even when the clock passed its lease', () => {
    let t = Date.parse('2026-12-04T00:00:00Z');
    const l = createElanLedger(tmp(), () => new Date(t), { host: 'h1' });
    expect(l.claim({ ...base, area: 'x', holder: 'me', leaseMs: 1_000 }).ok).toBe(true);
    t += 600_000;
    const b = l.claim({ ...base, area: 'x', holder: 'other', leaseMs: 1_000 });
    expect(b).toMatchObject({ ok: false, refused: 'locked' });
  });

  test('another host: fresh heartbeat kept · lapsed lease retired · heartbeat() renews', () => {
    const row = { state: 'active', holderPid: 1, holderHost: 'h2', heartbeatAt: '2026-12-04T00:00:00.000Z', leaseMs: 120_000, lastTickAt: '2026-12-04T00:00:00.000Z' } as ElanRow;
    const here = { host: 'h1', alive: () => false };
    expect(orphanWhy(row, Date.parse('2026-12-04T00:01:00Z'), 3_600_000, here)).toBeNull();
    expect(orphanWhy(row, Date.parse('2026-12-04T00:03:00Z'), 3_600_000, here)).toContain('lease lapsed');
    // same host: the pid decides, never the lease
    expect(orphanWhy({ ...row, holderHost: 'h1' }, Date.parse('2026-12-04T00:03:00Z'), 3_600_000, { host: 'h1', alive: () => true })).toBeNull();
    let t = Date.parse('2026-12-04T00:00:00Z');
    const l = createElanLedger(tmp(), () => new Date(t), { host: 'h1' });
    const c = l.claim({ ...base, area: 'y', holder: 'me', leaseMs: 120_000 });
    if (!c.ok) throw new Error(c.detail);
    t += 90_000;
    expect(l.heartbeat(c.row.id, 'me')?.heartbeatAt).toBe('2026-12-04T00:01:30.000Z');
    expect(l.heartbeat(c.row.id, 'not-me')).toBeNull();
  });

  test('rows written before heartbeats (no pid · no lease) keep the wall rule', () => {
    const row = { state: 'active', lastTickAt: '2026-12-04T00:00:00.000Z' } as ElanRow;
    const here = { host: 'h1', alive: () => false };
    expect(orphanWhy(row, Date.parse('2026-12-04T00:30:00Z'), 3_600_000, here)).toBeNull();
    expect(orphanWhy(row, Date.parse('2026-12-04T01:01:00Z'), 3_600_000, here)).toContain('no tick since');
  });
});
