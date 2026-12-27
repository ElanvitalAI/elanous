// A small HQ for the live round: a real repository with landed cells, real stamps and part lists, the conductor's ledger of CONDUCTOR-LENDS-A-CHUNK, and
// servers, a clock and brain answers that are made up. The round, the plan, the lending loop, the doors' book and the store are the shipped ones.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { liveLend } from '../../../kit/fleet-conductor/lend-chunk-live.js';
import type { ConductorDeps } from '../../../kit/fleet-conductor/graph-nodes.js';
import { FOR_CAPTAINS } from '../../../kit/grid/green-command-types.js';
import { liveRound, type HqFacts } from '../../../kit/grid/green-command-live.js';
import { lockedHash } from '../../../kit/grid/green-measure.js';
import { contractRows } from '../../../kit/grid/green-rows.js';
import type { BoardCell } from '../../../kit/grid/green-state-live.js';
import { greenDoorsDir } from '../../../kit/grid/green-status.js';
import { world } from '../fleet/CONDUCTOR-LENDS-A-CHUNK.js';
import { hq, type Truth } from './green-command-scenes.js';

export const contractOf = (c: string, claim = `${c} is fixed`): unknown => ({ contract: 'goal-contract@1', goal: c, sim: { device: 'fleet', status: 'exists' }, core: [{ id: 'C1', claim, security4: 'none', proof: { kind: 'sim', ref: `gg/${c}`, status: 'new' } }], edges: [], edges_none_reason: 'made up for this scene', universe: [{ id: 'U1', universe: 'test', event: `Somebody looks at ${c}`, proof: { kind: 'sim', ref: `gg/${c}`, status: 'new' } }] });
export const listOf = (c: string, claim = `${c} is fixed`) => ({ cell: c, rows: [['C1', claim], ['U1', `Somebody looks at ${c}`]], parts: [{ row: 'C1', part: 'it is fixed', kind: 'promise', event: 'a look', expect: 'fixed' }], written_by: 'a', second_reader: 'b', at: 't' });
const sealed = (c: string): string => { const list = listOf(c); return `${JSON.stringify({ ...list, sha256: lockedHash(list as never) })}\n`; };

export function liveHq(root: string, name: string, truth: Readonly<Record<string, Truth>>, listed: readonly string[]) {
  const q = world(root, name, piece => piece === 0 ? { settled: 'agreed' } : null, { policy: { loopSec: 900, atOnce: 1 } }), home = join(root, name), h = hq(join(home, 'hq'), { first: 'red', ...truth });
  h.collect(h.chunk('first', ['first'])); h.w.opened.length = 0;   // one stamp stands already: a store without any is a first start
  const board: BoardCell[] = Object.keys(truth).map(id => ({ id, status: 'yellow', evidence: 'landed #1001', contract: contractOf(id) })), put = (path: string, text: string): string => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); return path; };
  const locked = put(join(home, 'lists.jsonl'), listed.map(sealed).join('')), busy = put(join(home, 'busy.txt'), '# nobody\n'), fresh = (): ConductorDeps => { const d = q.d(); return { ...d, policy: { ...d.policy, ship: { ...d.policy.ship, cwd: h.repo }, grid: { ...d.policy.grid, lend: { ...d.policy.grid.lend, locked, busy } } } }; };
  q.w.hosts = ['s1', 's2', 's3', 's4']; const cellOf = (id: string): BoardCell | undefined => board.find(c => c.id === id);
  const facts: HqFacts = { root: home, version: '9.9.9', captains: FOR_CAPTAINS, repo: h.repo, stampRoot: h.stampRoot, now: () => q.w.now, fresh, board: () => board, locked, busy, load: () => 10, daySpend: () => 5, fleet: () => ({ workers: [], preemptions: [] }),
    doors: hosts => { h.w.now = q.w.now; return { ...h.ports, dir: greenDoorsDir(home), hosts, now: () => q.w.now }; } };
  const lend = liveLend(fresh, { evidenceOf: id => cellOf(id)?.evidence, rowsOf: id => { const c = cellOf(id); return c && contractRows(c.contract).map(r => [r.id, r.text]); } }); Object.assign(q.p, { plan: lend.plan, work: lend.work });
  /** window after window, as the trigger starts them, until every lent chunk is over */
  const lent = async (): Promise<ReturnType<typeof q.rows>[number]> => { let said: unknown; for (let n = 0; n < 60; n++) { said = await q.loop(); const rows = q.rows(); if (rows.length && rows.every(r => r.end)) return rows.at(-1)!; q.w.now += 60_000; } throw new Error(`no chunk came to its end: ${JSON.stringify(said)}`); };
  return { lent, q, h, home, board, locked, busy, facts, put, lend, round: (x: Partial<HqFacts> = {}) => liveRound({ ...facts, ...x }) };
}
