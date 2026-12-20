// OP-CEO-TICK-TIMEOUT-1218 (#47710 r1b must 1 · proof) — the real tick entry (buildLiveTick → runCeoTick, the same wiring the live
// main uses) with ONLY the external CLIs (eln · ps · lsof · git · the revive spawn) and the clock mocked: every call hangs until its own
// timeout on a fake clock. The tick must end inside tick.budget_sec (< the recipe's 180 s) and still land its ceo-ticks row and its
// decisions ledger. 12-18 04:46 KST onward the live tick died at 180 s with neither.
import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadOpDecide } from '../op-decide/index.js';
import { loadMandate } from './index.js';
import { buildLiveTick, runCeoTick, ticksPath, type Started } from './live.js';

const pol = loadOpDecide();
const m = loadMandate();
const NOW = Date.parse('2026-12-18T06:00:00Z');
const DAY = 24 * 3_600_000;
const RECIPE_TIMEOUT_MS = 180_000; // graphs/triggers/recipes.yaml op-ceo-tick-run

function world() {
  const base = mkdtempSync(join(tmpdir(), 'op-ceo-tick-live-'));
  const root = join(base, 'state');
  const hqRoot = join(base, 'hq');
  // 114 OP worktrees (the 12-18 count) — 104 untouched for days · 10 just touched
  const wt = join(hqRoot, m.hq_overload.worktrees.seats, 'OP', m.hq_overload.worktrees.sub);
  for (let n = 0; n < 114; n++) {
    const d = join(wt, `w${String(n).padStart(3, '0')}`);
    mkdirSync(d, { recursive: true });
    const t = (n < 104 ? NOW - 2 * DAY - n * 60_000 : NOW - 60_000) / 1000;
    utimesSync(d, t, t);
  }
  // the decide inbox: super-cover cases (relaunch ⊕ order doors — the second 12-18 cost after the sweep)
  const inbox = join(root, pol.paths.inbox);
  mkdirSync(join(inbox, '..'), { recursive: true });
  writeFileSync(inbox, ['JUDGE-BUTLER', 'RAIL-CANARY', 'TRAIN-MANAGER'].map(sub =>
    JSON.stringify({ at: new Date(NOW - 60_000).toISOString(), from: 'TC', key: `breach:${sub}`, body: `${sub} silent`, ref: `super-cover:TC:breach:${sub}:2026-12-17T18:00:00.000Z` })).join('\n') + '\n');
  return { root, hqRoot, close: () => rmSync(base, { recursive: true, force: true }) };
}

/** every external call hangs for its whole timeout on one fake clock */
function hangingIo(w: { root: string; hqRoot: string }) {
  let t = 0;
  const log: { what: string; ms: number }[] = [];
  const hang = (what: string, ms: number) => { log.push({ what, ms }); t += ms; };
  const start = (_argv: readonly string[]): Started => ({ pid: 4242, exited: new Promise<number | null>(() => {}), unref: () => {}, tail: () => '' });
  return {
    log, clock: () => t,
    io: {
      root: w.root, hqRoot: w.hqRoot, nowMs: NOW, clock: () => t, readbackMs: 1,
      loadPerCpu: () => 100, // the HQ overloaded → the cause probes run too (ps · lsof · git)
      spawn: (argv: readonly string[], ms: number) => { hang(`eln ${argv.slice(0, 3).join(' ')}`, ms); return { status: null, stdout: '', stderr: '' }; },
      ps: (ms: number) => { hang('ps', ms); return null; },
      git: (_cwd: string, args: readonly string[], ms: number) => { hang(`git ${args[0]}`, ms); return null; },
      cwds: (ms: number) => { hang('lsof', ms); return [] as string[]; },
      start,
    },
  };
}

test('worst-case live tick: every external call hangs to its timeout — the tick ends inside tick.budget_sec and lands its row and decisions', async () => {
  const w = world();
  try {
    const h = hangingIo(w);
    const t = await buildLiveTick(h.io);
    const row = await runCeoTick({ root: w.root, nowMs: NOW, version: '0.4.19', door: t.door, detach: t.detach, ports: t.ports, mandate: t.mandate, noReader: t.noReader, decide: t.decide });
    // elapsed on the real call order ≤ the tick budget · the budget leaves 30 s of the recipe timeout for bun start ⊕ in-process ⊕ append
    expect(h.clock()).toBeLessThanOrEqual(pol.tick.budget_sec * 1000);
    expect(pol.tick.budget_sec * 1000 + 30_000).toBeLessThanOrEqual(RECIPE_TIMEOUT_MS);
    expect(h.log.length).toBeGreaterThan(0);
    // the ceo-ticks row landed (one row · this tick)
    const rows = readFileSync(ticksPath(w.root, m), 'utf8').trim().split('\n');
    expect(rows.length).toBe(1);
    expect((JSON.parse(rows[0]!) as { at: string }).at).toBe(row.at);
    // the decisions ledger landed with this tick's decisions (the inbox cases at least)
    const ledger = join(w.root, pol.paths.ledger);
    expect(existsSync(ledger)).toBe(true);
    const decided = readFileSync(ledger, 'utf8').trim().split('\n').map(l => JSON.parse(l) as { key: string });
    expect(decided.some(d => d.key.startsWith('breach:'))).toBe(true);
  } finally { w.close(); }
});

test('quiet live tick (every call answers at once) — same wiring, row and ledger land, nothing deferred by the budget', async () => {
  const w = world();
  try {
    const h = hangingIo(w);
    const io = { ...h.io, spawn: (_a: readonly string[], _ms: number) => ({ status: 0, stdout: 'null', stderr: '' }), ps: () => '', git: () => null, cwds: () => [] as string[] };
    const t = await buildLiveTick(io);
    await runCeoTick({ root: w.root, nowMs: NOW, version: '0.4.19', door: t.door, detach: t.detach, ports: t.ports, mandate: t.mandate, noReader: t.noReader, decide: t.decide });
    expect(h.clock()).toBe(0);
    expect(readFileSync(ticksPath(w.root, m), 'utf8').trim().split('\n').length).toBe(1);
    expect(existsSync(join(w.root, pol.paths.ledger))).toBe(true);
  } finally { w.close(); }
});

test('OP-ELAN-IDLE-HAND-AUDIT: the flow audit rides the same tick — worst case stays inside the budget · an init failure is flow.error, the row still lands', async () => {
  const w = world();
  try {
    const h = hangingIo(w);
    const t = await buildLiveTick(h.io);
    const row = await runCeoTick({ root: w.root, nowMs: NOW, version: '0.4.19', door: t.door, detach: t.detach, ports: t.ports, mandate: t.mandate, noReader: t.noReader, decide: t.decide, flow: t.flow }) as { flow?: { red?: unknown; error?: string } };
    expect(h.clock()).toBeLessThanOrEqual(pol.tick.budget_sec * 1000);
    expect(row.flow?.error).toBeUndefined();
    expect(row.flow?.red).toEqual({ lands: false, idle: false }); // every read hung → unmeasured, never a guessed violation
    const broken = { facts: (): never => { throw new Error('op-flow-audit.yaml: lands.floor must be a number ≥ 0'); }, ports: {} };
    const again = await runCeoTick({ root: w.root, nowMs: NOW + 900_000, version: '0.4.19', door: t.door, ports: t.ports, mandate: t.mandate, flow: broken }) as { flow?: { error?: string } };
    expect(again.flow?.error).toContain('lands.floor');
    expect(readFileSync(ticksPath(w.root, m), 'utf8').trim().split('\n').length).toBe(2);
  } finally { w.close(); }
});
