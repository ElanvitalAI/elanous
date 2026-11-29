// Separate, opt-in load measurement for the 20-hand contract scene; not a CI latency gate.
// Run each size in a fresh process: bun src/ux-sim/hand-tab-contract-load.ts 200 3
import { strict as assert } from 'node:assert';
import { auditSeatContracts, type ContractLadder, type SeatBindingRow } from '../kit/seat-area/contract.js';
import { loadSeatRoles } from '../kit/seat-area/index.js';
import { workNext, type BoardCell } from '../steward/space/work-next.js';

const size = Number(process.argv[2] ?? 200);
const repetitions = Number(process.argv[3] ?? 3);
if (!Number.isSafeInteger(size) || size < 1 || size > 10000 || !Number.isSafeInteger(repetitions) || repetitions < 1 || repetitions > 20) throw new Error('usage: <hands 1..10000> <repetitions 1..20>');
const policy = loadSeatRoles();
const ladder: ContractLadder = { parentOf: (s) => s === 'TC' ? 'OP' : 'TC', depthOf: (s) => s === 'TC' ? 2 : 3 };
const bindings: SeatBindingRow[] = Array.from({ length: size }, (_, i) => ({ address: `TC-H-${String(i + 1).padStart(2, '0')}`, host: 'local', target: `els:w1/t1/p${i}`, wake: 'els', runtime: i % 2 ? 'codex' : 'eln' }));
const now = Date.parse('2026-11-29T02:00:00.000Z');
const results = [];
for (let rep = 0; rep < repetitions; rep++) {
  const board: BoardCell[] = Array.from({ length: size }, (_, i) => ({ id: `TC-CELL-${String(i + 1).padStart(6, '0')}`, title: `tc cell ${i + 1}`, status: 'yellow', owner: 'TC', priority: 'P1', doneCriterion: 'focused test green', updatedAt: new Date(now - size * 1000 + i * 1000).toISOString() }));
  const rssBefore = process.memoryUsage().rss;
  let sampledRssMax = rssBefore;
  let t = performance.now();
  const { contracts, anomalies } = auditSeatContracts(bindings, { policy, ladder, defaultLeaseMin: 45, seatsRoot: '/sim/hq' });
  const auditMs = performance.now() - t;
  sampledRssMax = Math.max(sampledRssMax, process.memoryUsage().rss);
  assert.equal(contracts.length, size);
  assert.ok(contracts.every((c, i) => c.registered && c.scope === 'TC' && c.scopeSource === 'declared' && c.handRaise === 'TC' && c.wake === (i % 2 ? 'els-input' : 'eln-queue')));
  assert.equal(anomalies.length, size);
  assert.ok(anomalies.every((a) => a.kind === 'legacy-name'));
  const rows: Record<string, unknown>[] = [];
  t = performance.now();
  for (const c of contracts) {
    const r = workNext(c.seat, {
      now: () => now, version: '0.3.40', cells: () => board,
      scopeOf: (s) => ladder.parentOf(s), homeScope: c.scope, lastActiveMs: () => now, isCoordinator: (s) => s === 'TC' || s === 'OP',
      swap: (id, input) => { const cell = board.find((x) => x.id === id); if (!cell || (cell.owner ?? null) !== input.expectedOwner) return { outcome: 'lost' }; (cell as { owner?: string }).owner = input.to; return { outcome: 'swapped' }; },
      record: (row) => { rows.push(row); },
    });
    assert.equal(r.code, 0, `${c.seat}: claim failed`);
    sampledRssMax = Math.max(sampledRssMax, process.memoryUsage().rss);
  }
  const claimMs = performance.now() - t;
  const claims = rows.filter((r) => r.outcome === 'claimed');
  assert.equal(claims.length, size);
  assert.ok(claims.every((r) => r.scope === 'TC' && r.tier === 'home'));
  assert.deepEqual(new Set(board.map((c) => c.owner)), new Set(bindings.map((b) => b.address)));
  assert.equal(board[0]?.owner, bindings[0]?.address);
  assert.equal(board[size - 1]?.owner, bindings[size - 1]?.address);
  results.push({ rep: rep + 1, auditMs, claimMs, rssBeforeBytes: rssBefore, sampledRssMaxBytes: sampledRssMax, claims: claims.length, anomalies: anomalies.length });
}
console.log(JSON.stringify({ size, boardCells: size, repetitions, bun: Bun.version, platform: process.platform, arch: process.arch, processPeakRssKiB: process.resourceUsage().maxRSS, results }, null, 2));
