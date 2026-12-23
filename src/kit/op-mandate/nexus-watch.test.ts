// ESCALATION-LADDER-FIELD-FIRST R1 — the nexus sweep that keeps OP alive: restart once per CEO tick · Director once per episode ·
// recovered closes the episode · hosts without the OP organ are skipped. Independent literals (mandate: stale 30 · attempts 2 · tick 15).
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadMandate } from './index.js';
import { runOpRevivalWatch, type OpWatchPorts, type OpWatchState } from './nexus-watch.js';

const m = loadMandate();
const T0 = Date.parse('2026-12-09T05:00:00Z');

function world(o: { installed?: boolean; restartOk?: boolean } = {}) {
  let state: OpWatchState = { staleSince: null, restarts: 0, lastRestartAt: null, fallbackAt: null };
  const rows: Array<Record<string, unknown>> = [];
  const restarts: string[] = [];
  const mails: Array<{ to: string; body: string }> = [];
  let age: number | null = 5;
  const sweep = (min: number) => runOpRevivalWatch(m, {
    now: new Date(T0 + min * 60_000),
    opTickAgeMin: () => age,
    installed: () => o.installed !== false,
    restart: async (argv) => { restarts.push(argv.join(' ')); return { ok: o.restartOk !== false, line: 'rc=0' }; },
    handOff: async (to, body) => { mails.push({ to, body }); return `msg#${mails.length}`; },
    readState: () => state,
    writeState: (s) => { state = s; },
    ledger: (r) => { rows.push(r); },
  } satisfies OpWatchPorts);
  return { sweep, rows, restarts, mails, setAge: (a: number | null) => { age = a; }, state: () => state };
}

describe('nexus keeps OP alive (revival R1)', () => {
  test('a host without op-ceo-tick is not this watch\'s', async () => {
    const w = world({ installed: false }); w.setAge(null);
    expect((await w.sweep(0)).status).toBe('not-installed');
    expect(w.restarts).toEqual([]);
  });

  test('fresh → ok · stale → restart once per CEO tick → Director once → recovered closes the episode', async () => {
    const w = world();
    expect((await w.sweep(0)).status).toBe('ok');
    w.setAge(45);
    expect((await w.sweep(5)).status).toBe('restarted');
    expect((await w.sweep(10)).status).toBe('stale');          // inside one CEO tick: no second restart
    expect((await w.sweep(20)).status).toBe('restarted');      // 15 min later: attempt 2
    expect(w.restarts).toEqual(['loop trigger tick --only op-ceo-tick', 'loop trigger tick --only op-ceo-tick']);
    const f = await w.sweep(35);
    expect(f.status).toBe('fallback');
    expect(w.mails.map(x => x.to)).toEqual(['OP']); // the Director reads the OP box (OP-ELAN-DECIDES-FIRST)
    expect(w.mails[0]!.body.startsWith('[NEXUS · OP 부활 실패 → Director 승계]')).toBe(true);
    expect((await w.sweep(40)).status).toBe('stale');          // one mail per episode
    expect(w.mails.length).toBe(1);
    w.setAge(3);
    expect((await w.sweep(45)).status).toBe('recovered');
    expect(w.state()).toEqual({ staleSince: null, restarts: 0, lastRestartAt: null, fallbackAt: null });
    expect(w.rows.map(r => r.act)).toEqual(['restart', 'restart', 'fallback', 'recovered']);
  });

  test('a restart that brings OP back never reaches the Director', async () => {
    const w = world(); w.setAge(null);
    expect((await w.sweep(0)).status).toBe('restarted');
    w.setAge(1);
    expect((await w.sweep(5)).status).toBe('recovered');
    expect(w.mails).toEqual([]);
  });

  test('live ports: a state root without a registry is skipped and writes nothing', async () => {
    const { sweepOpRevival } = await import('./nexus-watch.js');
    const root = mkdtempSync(join(tmpdir(), 'op-nexus-watch-'));
    try {
      const r = await sweepOpRevival({ stateRoot: root, spawn: async () => ({ code: 0 }) });
      expect(r.status).toBe('not-installed');
      expect(existsSync(join(root, 'elan', 'organs', 'op', 'nexus-watch.jsonl'))).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
    expect(readFileSync(join(import.meta.dir, '../../nexus/index.ts'), 'utf8')).toContain("import('../kit/op-mandate/nexus-watch.js')");
  });
});
