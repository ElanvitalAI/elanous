// ELAN-LEDGER-STALE-CLAIM units — expectations are literals; the dead pid is a real exited process.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElanLedger, orphanWhy, type ElanRow } from './elan-ledger.js';

const dirs: string[] = [];
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), 'elan-ledger-')); dirs.push(d); return d; };
const deadPid = (): number => Bun.spawnSync(['true']).pid;
// 출처: #42511 — fixture: a one-hour wall budget (the run4 promo template's wall_min) · max_active 3
const base = { template: 'promo-video', goal: 'g', owner: 'o', parent: null, maxActive: 3, staleMs: 3_600_000, reuse: null };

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
