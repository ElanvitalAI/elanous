// Run the shipped graph and read the product ledger; no operating resources are touched.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { goalFlowLedger, liveFlowPorts, runGoalFlow } from '../../../land-graph/goal-flow/live.js';
import type { FlowPorts, FlowRow } from '../../../land-graph/goal-flow/index.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'FLEET-GRAPH-CLEANUP', title: 'A finished goal preserves resources and records why cleanup is unconfirmed',
  async run(ctx): Promise<SimWorldScenarioOutcome> {
    const root = join(ctx.universeRoot, `cleanup-${ctx.engine}-${ctx.seed}`);
    const walk = async (run: string, dir = root, repo = dir) => {
      const live = liveFlowPorts(dir, repo, { pr: 7, wait: true }, run);
      const ports: FlowPorts = { ...live,
        implemented: async () => 7, headOf: async () => 'a'.repeat(40),
        gate: async () => ({ ok: true, evidence: 'pass' }), repair: async () => null,
        seats: async () => {}, landed: async () => ({ ok: true, landed: true, evidence: 'landed' }),
        confirm: async () => ({ ok: true, evidence: 'confirmed' }), now: () => 0, sleep: async () => {},
      };
      return runGoalFlow(ports, false);
    };
    const runs = [await walk('first'), await walk('second'), ...await Promise.all([walk('parallel-a'), walk('parallel-b')])];
    const rows = readFileSync(goalFlowLedger(root), 'utf8').trim().split('\n').map(line => JSON.parse(line) as FlowRow & { run: string });
    const expected = ['branch', 'folder', 'key', 'lease', 'seat'];
    for (const run of ['first', 'second', 'parallel-a', 'parallel-b']) {
      const cleanup = rows.filter(row => row.run === run && row.node === 'cleanup');
      if (cleanup.length !== expected.length || JSON.stringify(cleanup.map(row => row.resource).sort()) !== JSON.stringify(expected)
        || cleanup.some(row => row.outcome !== 'retained' || row.code !== 'ownership-unavailable' || !row.why?.includes('recheck')))
        return { ok: false, reason: `missing or misleading cleanup receipt for ${run}`, diff: JSON.stringify(cleanup) };
    }
    for (const [name, contents, codeIncludes, whyIncludes] of [
      ['active', JSON.stringify({ goals: { g: { pr: 7, status: 'placed', batch: 'b' } }, batches: { b: { state: 'placed' } } }), ['body-active'], ['placed']],
      ['lost', JSON.stringify({ goals: { g: { pr: 7, status: 'done', batch: 'b' } }, batches: { b: { state: 'lost' } } }), ['host-unavailable'], ['lost']],
      ['placed-lost', JSON.stringify({ goals: { g: { pr: 7, status: 'placed', batch: 'b' } }, batches: { b: { state: 'lost' } } }), ['body-active', 'host-unavailable'], ['placed', 'lost']],
      ['placed-unreadable', JSON.stringify({ goals: { g: { pr: 7, status: 'placed', batch: 'b' } }, batches: { b: { state: 'unreadable' } } }), ['body-active', 'host-unavailable'], ['placed', 'unreadable']],
      ['broken', '{', ['ledger-unavailable'], ['recheck']],
      ['ambiguous', JSON.stringify({ goals: { a: { pr: 7 }, b: { pr: 7 } }, batches: {} }), ['ownership-ambiguous'], ['recheck']],
    ] as const) {
      const dir = join(root, name), ledgerDir = join(dir, 'loop-agents', 'fleet-conductor');
      mkdirSync(ledgerDir, { recursive: true }); writeFileSync(join(ledgerDir, 'ledger.json'), contents);
      await walk(name, dir);
      const recorded = readFileSync(goalFlowLedger(dir), 'utf8').trim().split('\n').map(line => JSON.parse(line) as FlowRow);
      const cleanup = recorded.filter(row => row.node === 'cleanup');
      if (cleanup.length !== 5 || JSON.stringify(cleanup.map(r => r.resource).sort()) !== JSON.stringify(expected)
        || cleanup.some(row => row.outcome !== 'retained' || !codeIncludes.every(c => row.code?.includes(c))
          || !whyIncludes.every(w => row.why?.includes(w)) || !row.why?.includes('recheck')))
        return { ok: false, reason: `${name} did not retain every resource with its full cause`, diff: JSON.stringify(cleanup) };
    }
    // A ledger naming resources is not proof that deletion or release is safe.
    const ownedDir = join(root, 'owned'), ownedRepo = join(ownedDir, 'repo'), worktree = join(ownedDir, 'worktree-g');
    const keyFile = join(ownedDir, 'loop-agents', 'fleet-conductor', 'keys', 'g.json');
    const leasePath = join(ownedDir, 'nexus', 'cell-writer-leases.jsonl');
    mkdirSync(ownedRepo, { recursive: true }); mkdirSync(worktree, { recursive: true });
    mkdirSync(join(ownedDir, 'loop-agents', 'fleet-conductor', 'keys'), { recursive: true });
    mkdirSync(join(ownedDir, 'nexus'), { recursive: true });
    const git = (args: string[]) => execFileSync('git', args, { cwd: ownedRepo, encoding: 'utf8' });
    git(['init', '-b', 'main']);
    git(['config', 'user.email', 'sim@elanous.test']);
    git(['config', 'user.name', 'Sim']);
    writeFileSync(join(ownedRepo, 'README.md'), 'init\n');
    git(['add', 'README.md']); git(['commit', '-m', 'init']);
    git(['branch', 'goal-g-branch']);
    writeFileSync(keyFile, JSON.stringify({ key: 'k-1' }));
    writeFileSync(leasePath, JSON.stringify({
      cell: 'g', version: 'v1', seat: 'SEAT-1', worktree, head: 'a'.repeat(40),
      startedAt: '2026-12-23T00:00:00.000Z', endedAt: null, lastReceiptAt: null, lastReceipt: null,
    }) + '\n');
    const leaseBefore = readFileSync(leasePath, 'utf8');
    writeFileSync(join(ownedDir, 'loop-agents', 'fleet-conductor', 'ledger.json'), JSON.stringify({
      goals: { g: { id: 'g', pr: 7, status: 'done', seat: 'SEAT-1', batch: 'b', worktree, keyFile, ship: { branch: 'goal-g-branch' } } },
      batches: { b: { id: 'b', state: 'harvested' } },
    }));
    await walk('owned-1', ownedDir, ownedRepo);
    await walk('owned-2', ownedDir, ownedRepo);
    const ownedRows = readFileSync(goalFlowLedger(ownedDir), 'utf8').trim().split('\n').map(line => JSON.parse(line) as FlowRow & { run: string });
    for (const run of ['owned-1', 'owned-2']) {
      const cleanup = ownedRows.filter(row => row.run === run && row.node === 'cleanup');
      if (cleanup.length !== 5 || JSON.stringify(cleanup.map(r => r.resource).sort()) !== JSON.stringify(expected)
        || cleanup.some(row => row.outcome !== 'retained' || row.code !== (row.resource === 'folder' ? 'pr-not-ended' : 'ownership-unavailable') || !row.why?.includes('recheck')))
        return { ok: false, reason: `${run} did not retain all five resources with an unconfirmed ownership reason`, diff: JSON.stringify(cleanup) };
    }
    if (!existsSync(worktree) || !existsSync(keyFile))
      return { ok: false, reason: 'folder or key file was removed', diff: JSON.stringify({ worktree: existsSync(worktree), keyFile: existsSync(keyFile) }) };
    if (readFileSync(leasePath, 'utf8') !== leaseBefore)
      return { ok: false, reason: 'writer lease was released', diff: readFileSync(leasePath, 'utf8') };
    if (git(['branch', '--list', 'goal-g-branch']).trim() === '')
      return { ok: false, reason: 'branch was deleted', diff: git(['branch', '--list', 'goal-g-branch']) };
    // Exercise malformed snapshots through the graph with real resources still present.
    const goal = { id: 'g', pr: 7, status: 'done', seat: 'SEAT-1', batch: 'b', worktree, keyFile, ship: { branch: 'goal-g-branch' } };
    const cases: [string, unknown, string][] = [
      ['missing-status', { goals: { g: { ...goal, status: undefined } }, batches: { b: { state: 'harvested' } } }, 'goal status'],
      ['bad-status', { goals: { g: { ...goal, status: 'mystery' } }, batches: { b: { state: 'harvested' } } }, 'goal status'],
      ['missing-batch-ref', { goals: { g: { ...goal, batch: undefined } }, batches: {} }, 'batch reference'],
      ['bad-batch-ref', { goals: { g: { ...goal, batch: 1 } }, batches: {} }, 'batch reference'],
      ['missing-batch', { goals: { g: goal }, batches: {} }, 'batch'],
      ['bad-batch', { goals: { g: goal }, batches: { b: null } }, 'batch'],
      ['missing-batch-state', { goals: { g: goal }, batches: { b: {} } }, 'batch state'],
      ['bad-batch-state', { goals: { g: goal }, batches: { b: { state: 'mystery' } } }, 'batch state'],
    ];
    for (const [name, snapshot, cause] of cases) {
      writeFileSync(join(ownedDir, 'loop-agents', 'fleet-conductor', 'ledger.json'), JSON.stringify(snapshot));
      await walk(name, ownedDir, ownedRepo);
      const rows = readFileSync(goalFlowLedger(ownedDir), 'utf8').trim().split('\n').map(line => JSON.parse(line) as FlowRow & { run: string });
      const cleanup = rows.filter(row => row.run === name && row.node === 'cleanup');
      if (cleanup.length !== 5 || JSON.stringify(cleanup.map(row => row.resource).sort()) !== JSON.stringify(expected)
        || cleanup.some(row => row.outcome !== 'retained' || row.code !== 'ledger-unavailable' || !row.why?.includes(cause)))
        return { ok: false, reason: `${name} did not preserve uncertainty for every resource`, diff: JSON.stringify(cleanup) };
      if (!existsSync(worktree) || !existsSync(keyFile) || readFileSync(leasePath, 'utf8') !== leaseBefore
        || !git(['branch', '--list', 'goal-g-branch']).trim())
        return { ok: false, reason: `${name} changed a resource`, diff: name };
    }
    // A seat name without a matching lease is not evidence that a seat was released.
    const seatDir = join(root, 'seat-only');
    mkdirSync(join(seatDir, 'loop-agents', 'fleet-conductor'), { recursive: true });
    writeFileSync(join(seatDir, 'loop-agents', 'fleet-conductor', 'ledger.json'), JSON.stringify({
      goals: { g: { id: 'g', pr: 7, status: 'done', seat: 'SEAT-1', batch: 'b' } }, batches: { b: { state: 'harvested' } },
    }));
    await walk('seat-only', seatDir, ownedRepo);
    const seatRows = readFileSync(goalFlowLedger(seatDir), 'utf8').trim().split('\n').map(line => JSON.parse(line) as FlowRow);
    const seat = seatRows.find(row => row.node === 'cleanup' && row.resource === 'seat');
    if (seat?.outcome !== 'retained' || seat.code !== 'ownership-unavailable' || !seat.why?.includes('recheck'))
      return { ok: false, reason: 'a seat without release evidence was reported as released', diff: JSON.stringify(seat) };
    // Unsafe targets (repo root, protected branch, key outside root) must be retained, never deleted.
    const unsafeDir = join(root, 'unsafe');
    mkdirSync(join(unsafeDir, 'loop-agents', 'fleet-conductor'), { recursive: true });
    writeFileSync(join(unsafeDir, 'loop-agents', 'fleet-conductor', 'ledger.json'), JSON.stringify({
      goals: { g: { id: 'g', pr: 7, status: 'done', batch: 'b', worktree: ownedRepo, keyFile: join(root, 'outside.json'), ship: { branch: 'main' } } },
      batches: { b: { id: 'b', state: 'harvested' } },
    }));
    await walk('unsafe', unsafeDir, ownedRepo);
    const unsafeRows = readFileSync(goalFlowLedger(unsafeDir), 'utf8').trim().split('\n').map(line => JSON.parse(line) as FlowRow).filter(r => r.node === 'cleanup');
    if (unsafeRows.length !== 5 || unsafeRows.some(r => r.outcome !== 'retained'))
      return { ok: false, reason: 'unsafe targets were not retained', diff: JSON.stringify(unsafeRows) };
    if (!existsSync(ownedRepo) || git(['branch', '--list', 'main']).trim() === '')
      return { ok: false, reason: 'unsafe cleanup deleted protected repo or main branch', diff: JSON.stringify({ repo: existsSync(ownedRepo), main: git(['branch', '--list', 'main']).trim() }) };
    return runs.every(run => run.green && run.run.path.includes('cleanup'))
      ? { ok: true } : { ok: false, reason: 'graph did not reach cleanup', diff: JSON.stringify(runs.map(run => run.run.path)) };
  },
}];
