import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setElanousConfigDir } from '../../../elanous-config-dir.js';
import { loadPullPolicy, readRoster, rosterRank, writeRoster } from '../../../kit/work-pull/index.js';
import { tickAgent } from '../../../loop-agent/runtime.js';
import { world } from '../../../loop-agent/v3/rights-turn-kind.fixture.js';
import { rightsTurnSpecOf } from '../../../loop-agent/v3/rights-turn-kind.js';
import { listChecklist, setMust, type ChecklistItem } from '../../../release-loop/checklist.js';
import { mutate, writeSchedule } from '../../../release-loop/feature-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const current = '0.4.20', next = '0.4.21', after = '0.4.22';
const expected = ['B', 'D', 'F', 'A', 'C'];

async function scene(mode: 'next' | 'empty' | 'split' | 'candidate' | 'overflow' | 'tail' | 'breach' | 'long' | 'cut') {
  const root = mkdtempSync(join(process.platform === 'win32' ? tmpdir() : '/tmp', 'brd-refill-'));
  setElanousConfigDir(root);
  try {
    const now = new Date();
    const sizes = loadPullPolicy().roster!;
    const cap = sizes.main + sizes.reserve;
    const ids = Array.from({ length: cap + (mode === 'long' ? 20 : Number(mode === 'tail')) }, (_, i) => 'CELL-' + i);
    const item = (id: string): ChecklistItem => ({ id, title: id, updatedAt: now.toISOString(), updatedBy: 'OP', status: 'yellow' });
    for (const [i, v] of [current, next, after].entries()) {
      writeSchedule(v, { cutAt: new Date(now.getTime() + (i + 1) * 86400000).toISOString() }, 'OP');
      mutate(v, '', current, data => {
        if (v === current) {
          ids.forEach((id, j) => {
            data.items.push({ ...item(id), ...(j >= sizes.main ? { reserve: true } : {}) });
            if (j < sizes.must) data.history.push({ id, at: now.toISOString(), by: 'OP', field: 'must', from: null,
              to: { version: v, reason: id, effect: id, setBy: 'OP', setAt: now.toISOString() }, released: '', dev: current });
          });
        } else if (v !== next || mode !== 'empty') {
          const prefix = v === after && mode === 'next' ? 'EARLY-' : '';
          data.items.push({ ...item(prefix + '0'), priority: 'P0', owner: 'OP' });
          const source = mode === 'split' ? (v === next ? 'BD' : 'ACEF') : 'ABCDEF';
          for (const id of source) data.items.push({ ...item(prefix + id), priority: 'BDF'.includes(id) ? 'P0' : 'P1' });
        }
        return true;
      });
    }
    // cut: the list was written for the board before this one, and an older list is still there
    if (mode === 'cut') writeRoster(root, { version: '0.4.18', cells: ['A'], by: 'OP', nowMs: now.getTime() });
    writeRoster(root, { version: mode === 'cut' ? '0.4.19' : current, cells: ids, by: 'OP', nowMs: now.getTime() });
    const mark = (v: string, id: string) => setMust(v, id, { version: v, reason: id, effect: id }, 'OP');
    if (mode === 'candidate' || mode === 'overflow') mark(next, 'B');
    if (mode === 'tail') mark(current, ids[cap]!);
    if (mode === 'breach') mark(current, ids[sizes.must]!);
    const breach = mode === 'breach';
    const w = world({ root, ready: cap, claims: breach ? 0 : cap, spec: rightsTurnSpecOf('brd'),
      boards: { [current]: [{ id: 'CELL-55', priority: 'P0' }] }, rosterBoards: { current, next, later: [after] } });
    const completed = mode === 'overflow' ? [ids[sizes.must]!] : breach || mode === 'tail' ? [] : ids.slice(0, 5);
    mutate(current, '', current, data => {
      for (const c of data.items) if (completed.includes(c.id)) c.status = 'done';
      return true;
    });
    if (breach || mode === 'tail' || mode === 'overflow') {
      const first = await tickAgent(w.card, w.body, w.agentPorts, now);
      assert(first.failed.length > 0, mode);
      assert.match(JSON.stringify(w.memory.readState().failStreak), /OP review required/);
      assert.deepEqual(readRoster(root)!.cells, ids);
      assert(!listChecklist(current).history.some(e => e.field === 'move'));
      if (mode === 'overflow') assert(listChecklist(next).items.some(c => c.id === 'B' && c.must));
      if (breach) {
        for (const ms of [1000, 2000]) await tickAgent(w.card, w.body, w.agentPorts, new Date(now.getTime() + ms));
        assert(w.log.length > 0, 'KPI turn starved');
        assert(w.calls.some(c => c.includes('CELL-55')), 'next lever starved');
      }
      return;
    }
    if (mode === 'long') {
      // five finished, fifteen more than the roster size still open: the order stays whole and nothing is pulled
      await tickAgent(w.card, w.body, w.agentPorts, now);
      assert.deepEqual(readRoster(root)!.cells, ids);
      assert.equal(readRoster(root)!.by, 'OP');
      assert.equal(rosterRank(readRoster(root), current)?.get(ids.at(-1)!), ids.length - 1);
      assert(!listChecklist(current).history.some(e => e.field === 'move'));
      // short again after fifteen more are done and one besides: BRD fills it as before
      mutate(current, '', current, data => { for (const c of data.items) if (ids.slice(0, 21).includes(c.id)) c.status = 'done'; return true; });
      await tickAgent(w.card, w.body, w.agentPorts, new Date(now.getTime() + 1));
      assert.equal(readRoster(root)!.by, 'BRD');
      assert.equal(readRoster(root)!.cells.length, cap);
      return;
    }
    for (const offset of [0, 1]) {
      const tick = await tickAgent(w.card, w.body, w.agentPorts, new Date(now.getTime() + offset));
      const ledger = readRoster(root)!;
      const board = listChecklist(current);
      const moved = board.history.filter(e => e.field === 'move');
      assert.deepEqual(moved.map(e => e.id), expected, JSON.stringify(tick).slice(0, 1600));
      assert(moved.every((e, i) => e.from === (mode === 'empty' || (mode === 'split' && i >= 2) ? after : next) && e.by === 'BRD' && e.reason?.includes('roster refill')));
      const rank = ids.slice(5);
      if (mode === 'candidate') {
        rank.splice(sizes.main - 1, 0, 'B');
        assert.equal(board.items.find(c => c.id === 'B')?.must?.effect, 'B');
      }
      assert.deepEqual(ledger.cells, [...rank, ...expected.filter(id => !rank.includes(id))]);
      const open = board.items.filter(c => c.status !== 'done');
      assert.equal(open.length, cap);
      assert.equal(open.filter(c => c.must).length, sizes.must);
      assert.equal(open.filter(c => c.reserve).length, sizes.reserve);
      assert(!open.some(c => c.must && c.reserve));
      // cut: OP's own list for the board before still gives the order of all its cells
      assert.equal(rosterRank(ledger, current)?.size, mode === 'cut' ? cap : sizes.main);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}

// A separate process owns the config override so concurrent worlds never see this checklist.
if (import.meta.main) {
  for (const mode of ['next', 'empty', 'split', 'candidate', 'overflow', 'tail', 'breach', 'long', 'cut'] as const) {
    try { await scene(mode); }
    catch (error) { console.error(mode, error); process.exitCode = 1; }
  }
}
export async function runProof() {
  const child = Bun.spawn([process.execPath, import.meta.path], { stdout: 'ignore', stderr: 'pipe' });
  const err = await new Response(child.stderr).text();
  return await child.exited === 0 ? { ok: true as const } : simWorldFailure(err.slice(-3000));
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ROSTER-REFILL-AUTO-PROOF',
  title: 'BRD replaces completed ranks from the nearest eligible board and replay holds capacity',
  async run() { return runProof(); },
}];
