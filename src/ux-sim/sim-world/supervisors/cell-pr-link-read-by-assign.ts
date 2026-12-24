// Partial evidence: work-next refuses an unreadable PR snapshot.
import { liveBusyOf } from '../../../kit/cell-busy/live.js';
import { mkdirSync, writeFileSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { liveGhTargetDeps, resolveGhTarget } from '../../../steward/space/sources.js';
import { seatAssign, type SeatAssignDeps } from '../../../seat/seat-assign.js';
import { liveSeatAssignDeps } from '../../../seat/seat-assign-live.js';
import type { ChecklistItem } from '../../../release-loop/checklist.js';
import type { WorkNextContext } from '../../../kit/work-pull/board-walk-live.js';
import type { BoardCell } from '../../../steward/space/work-next.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CELL-PR-LINK-READ-BY-ASSIGN',
  title: 'Work next blocks an unreadable PR snapshot',
  async run(ctx) {
    const source = { knownSeats: () => new Set<string>(), openPrs: () => { throw new Error('offline'); } } as unknown as WorkNextContext;
    const busy = liveBusyOf('HAND-1', '0.4.25', 0, source, ctx.universeRoot);
    const result = busy?.({ id: 'CELL-A' } as BoardCell, 'HAND-1');
    ctx.recorder.event('unreadable-pr-list', { result });
    return result === 'PR status unknown' ? { ok: true } : { ok: false, diff: `expected PR status unknown, got ${String(result)}` };
  },
}, {
  id: 'CELL-PR-LINK-AT-ASSIGN',
  title: 'Assignment reads local PR facts and continues when unavailable',
  async run(ctx) {
    const oldRoot = process.env.ELANOUS_STATE_DIR, oldSource = process.env.ELANOUS_STATE_DIR_SOURCE;
    const oldPath = process.env.PATH;
    process.env.ELANOUS_STATE_DIR = ctx.universeRoot;
    process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
    try {
      const target = resolveGhTarget(undefined, liveGhTargetDeps());
      const slug = target.args[0] === '--repo' ? target.args[1]! : null;
      const snapshot = snapshotPath(ctx.universeRoot, { slug, ...(target.cwd ? { cwd: target.cwd } : {}) });
      const ledger = join(ctx.universeRoot, 'loop-agents/fleet-conductor/ledger.json');
      mkdirSync(dirname(snapshot), { recursive: true }); mkdirSync(dirname(ledger), { recursive: true });
      const putLedger = (goals: unknown) => writeFileSync(ledger, JSON.stringify({ goals }));
      const putPrs = (prs: unknown[]) => writeFileSync(snapshot, JSON.stringify({ v: 1, slug, fetchedAt: Date.now(), prs }));
      const bin = join(ctx.universeRoot, 'fake-bin'); mkdirSync(bin, { recursive: true });
      const calls = join(ctx.universeRoot, 'gh-calls');
      // A repository with 50,000 historical PRs: each hypothetical page is slow.
      writeFileSync(join(bin, 'gh'), `#!/bin/sh\necho "$*" >> '${calls}'\ntotal=50000\npage=0\nwhile [ "$page" -lt "$total" ]; do sleep 5; page=$((page + 100)); done\nexit 1\n`, { mode: 0o755 });
      process.env.PATH = `${bin}:${oldPath ?? ''}`;
      const id = 'SIM-ASSIGN-PR-LINK';
      const item: ChecklistItem = { id, title: 'test', status: 'yellow', priority: 'P0', updatedAt: new Date().toISOString(), updatedBy: 'OP' };
      const logs: { event: string; data: Record<string, unknown> }[] = [];
      const deps: SeatAssignDeps = { now: () => new Date(), coordinators: () => ({ hq: 'OP', spaces: [] }),
        federationSeats: () => new Set(['OP', 'HAND-1']), findCell: () => ({ version: '0.4.27', item }),
        writers: liveSeatAssignDeps().writers, assign: () => ({ from: null, outcome: 'assigned' }), post: () => ({ id: 1 }),
        wake: async () => ({ result: 'injected' }), pool: () => ({ hosts: [], scope: 'test', source: 'code-default' }),
        log: (event, data) => logs.push({ event, data }), cellPrLink: liveSeatAssignDeps().cellPrLink };
      const run = () => seatAssign({ seat: 'HAND-1', actor: 'OP', cellId: id }, deps);
      const row = (number: number, title: string, body: string, headRefName: string) => ({ number, title, body, headRefName, headRefOid: 'a'.repeat(40), updatedAt: new Date().toISOString(), files: [] });
      putLedger({});
      for (const [label, pr] of [
        ['title', row(101, `${id} — test`, '', 'feature/other')],
        ['body', row(102, 'test', `칸: ${id}`, 'feature/other')],
        ['branch', row(103, 'test', '', `feature/${id.toLowerCase()}`)],
      ] as const) {
        putPrs([pr]); const result = await run();
        if (result.ok || !result.reason.includes(`#${pr.number}`)) return { ok: false, diff: `${label}: expected refusal with #${pr.number}, observed ${JSON.stringify(result)}` };
      }
      putPrs([row(999999104, 'test', '', 'other')]); putLedger({ [id]: { id, version: '0.4.27', status: 'placed', pr: 999999104 } });
      let result = await run();
      if (result.ok || !result.reason.includes('#999999104')) return { ok: false, diff: `ledger open: expected refusal with #999999104, observed ${JSON.stringify(result)}` };
      putPrs([]); putLedger({ [id]: { id, version: '0.4.27', status: 'done', pr: 105 } });
      result = await run();
      if (result.ok || !result.reason.includes('#105')) return { ok: false, diff: `ledger landed: expected refusal with #105, observed ${JSON.stringify(result)}` };
      putLedger({ [id]: { id, version: '0.4.27', status: 'placed', pr: 123456789 } });
      const closed = await run();
      if (!closed.ok) return { ok: false, diff: `closed unlanded PR #123456789: expected assignment, observed ${JSON.stringify(closed)}` };
      putLedger({});
      const evidenceResult = await seatAssign({ seat: 'HAND-1', actor: 'OP', cellId: id }, { ...deps, findCell: () => ({ version: '0.4.27', item: { ...item, evidence: 'landed pr:107' } }) });
      if (evidenceResult.ok || !evidenceResult.reason.includes('#107')) return { ok: false, diff: `landed evidence: expected refusal with #107, observed ${JSON.stringify(evidenceResult)}` };
      result = await run();
      if (!result.ok) return { ok: false, diff: `unlinked: expected assigned, observed ${JSON.stringify(result)}` };
      putPrs([{ ...row(106, `${id} — test`, '', 'feature/other'), files: [{ path: 'src/SC-1046-unique.ts' }] }]);
      const repairDeps: SeatAssignDeps = { ...deps, findCell: () => ({ version: '0.4.27', item: { ...item, body: '대상 경로: src/SC-1046-unique.ts' } }) };
      const repair = await seatAssign({ seat: 'HAND-1', actor: 'OP', cellId: id, caller: 'elan-implement', repairPr: 106 }, repairDeps);
      if (!repair.ok) return { ok: false, diff: `named repair: expected assignment continuing #106, observed ${JSON.stringify(repair)}` };
      if (repair.writerCheck !== 'checked' || !repair.writers.some(writer => writer.kind === 'pr' && writer.ref === '#106')) return { ok: false, diff: `named repair writer check: expected checked with real writer #106, observed ${JSON.stringify(repair)}` };
      putPrs([{ ...row(106, `${id} — test`, '', 'feature/other'), files: [{ path: 'src/SC-1046-unique.ts' }] }, { ...row(109, 'unrelated', '', 'feature/another'), files: [{ path: 'src/SC-1046-unique.ts' }] }]);
      const conflictingRepair = await seatAssign({ seat: 'HAND-1', actor: 'OP', cellId: id, caller: 'elan-implement', repairPr: 106 }, repairDeps);
      if (conflictingRepair.ok || !conflictingRepair.reason.includes('#109')) return { ok: false, diff: `other writer during repair: expected refusal with #109, observed ${JSON.stringify(conflictingRepair)}` };
      putPrs([{ ...row(106, `${id} — test`, '', 'feature/other'), files: [{ path: 'src/SC-1046-unique.ts' }] }]);
      const wrongRepair = await seatAssign({ seat: 'HAND-1', actor: 'OP', cellId: id, caller: 'elan-implement', repairPr: 999 }, deps);
      if (wrongRepair.ok || !wrongRepair.reason.includes('#106')) return { ok: false, diff: `wrong repair: expected refusal with #106, observed ${JSON.stringify(wrongRepair)}` };
      const forced = await seatAssign({ seat: 'HAND-1', actor: 'OP', cellId: id, force: true, why: 'human takeover' }, deps);
      if (!forced.ok) return { ok: false, diff: `forced assignment: expected assigned past #106, observed ${JSON.stringify(forced)}` };
      if (!logs.some(entry => entry.event === 'seat.assign.force-past-pr' && String(entry.data.reason).includes('#106'))) return { ok: false, diff: 'forced assignment log: expected #106, observed no matching log' };
      putPrs([]);
      unlinkSync(snapshot);
      putLedger({ [id]: { id, version: '0.4.27', status: 'placed', pr: 108 } });
      result = await run();
      if (!result.ok || !result.lines.join(' ').includes('pull requests not checked')) return { ok: false, diff: `ledger with unreadable list: expected assignment and pull requests not checked for #108, observed ${JSON.stringify(result)}` };
      putLedger({});
      const missingStart = Date.now();
      for (let i = 0; i < 2; i++) {
        result = await run();
        if (!result.ok || !result.lines.join(' ').includes('pull requests not checked') || !result.lines.join(' ').includes('open PR list:')) return { ok: false, diff: `unreadable attempt ${i + 1}: expected assignment and pull requests not checked with open PR list reason, observed ${JSON.stringify(result)}` };
      }
      const missingElapsed = Date.now() - missingStart;
      if (missingElapsed >= 1000) return { ok: false, diff: `unreadable list with 50000 historical PRs: expected two assignments under 1000ms, observed ${missingElapsed}ms` };
      if (!logs.some(row => row.event === 'seat.assign.pr-unchecked' && String(row.data.reason).includes('pull requests not checked'))) return { ok: false, diff: 'unreadable log: expected pull requests not checked, observed no warning' };
      putPrs([]);
      const start = Date.now();
      for (let i = 0; i < 20; i++) { result = await run(); if (!result.ok) return { ok: false, diff: `assignment ${i + 1}: expected success, observed ${JSON.stringify(result)}` }; }
      const elapsed = Date.now() - start;
      if (elapsed >= 1000) return { ok: false, diff: `20 cached assignments: expected under 1000ms, observed ${elapsed}ms` };
      if (require('node:fs').existsSync(calls)) return { ok: false, diff: `gh calls: expected 0, observed ${require('node:fs').readFileSync(calls, 'utf8')}` };
      ctx.recorder.event('assign-pr-link', { elapsed, assignments: 20 });
      return { ok: true };
    } finally {
      if (oldRoot === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldRoot;
      if (oldSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE; else process.env.ELANOUS_STATE_DIR_SOURCE = oldSource;
      if (oldPath === undefined) delete process.env.PATH; else process.env.PATH = oldPath;
    }
  },
}];
