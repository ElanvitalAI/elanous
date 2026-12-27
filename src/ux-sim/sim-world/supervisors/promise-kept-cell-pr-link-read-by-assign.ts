// PROMISE-KEPT-CELL-PR-LINK-READ-BY-ASSIGN — Seat assignment blocks open/landed PRs with numbers and blocks unreadable PR lists as unknown
import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import type { ChecklistItem } from '../../../release-loop/checklist.js';
import { seatAssign, type SeatAssignDeps } from '../../../seat/seat-assign.js';
import { liveSeatAssignDeps } from '../../../seat/seat-assign-live.js';
import { liveGhTargetDeps, resolveGhTarget } from '../../../steward/space/sources.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-CELL-PR-LINK-READ-BY-ASSIGN',
    title: 'Seat assignment blocks open/landed PRs with numbers and blocks unreadable PR lists as unknown',
    async run(ctx) {
      const oldRoot = process.env.ELANOUS_STATE_DIR;
      const oldSource = process.env.ELANOUS_STATE_DIR_SOURCE;
      process.env.ELANOUS_STATE_DIR = ctx.universeRoot;
      process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
      try {
        const target = resolveGhTarget(undefined, liveGhTargetDeps());
        const slug = target.args[0] === '--repo' ? target.args[1]! : null;
        const snapshot = snapshotPath(ctx.universeRoot, { slug, ...(target.cwd ? { cwd: target.cwd } : {}) });
        const ledger = join(ctx.universeRoot, 'loop-agents', 'fleet-conductor', 'ledger.json');
        mkdirSync(dirname(snapshot), { recursive: true });
        mkdirSync(dirname(ledger), { recursive: true });

        const putLedger = (goals: unknown) => writeFileSync(ledger, JSON.stringify({ goals }));
        const putPrs = (prs: unknown[]) => writeFileSync(snapshot, JSON.stringify({ v: 1, slug, fetchedAt: Date.now(), prs }));

        const cellId = 'PROMISE-KEPT-CELL-PR-LINK-DEMO';
        const baseItem: ChecklistItem = {
          id: cellId,
          title: 'cell without target paths',
          status: 'yellow',
          priority: 'P1',
          updatedAt: '2026-12-25T00:00:00.000Z',
          updatedBy: 'OP',
        };

        const sideEffects = { assign: 0, post: 0, wake: 0 };
        const mails: string[] = [];
        const logs: { event: string; data: Record<string, unknown> }[] = [];
        const live = liveSeatAssignDeps();
        const makeDeps = (item: ChecklistItem = baseItem): SeatAssignDeps => ({
          now: () => new Date('2026-12-25T09:00:00.000Z'),
          coordinators: () => ({ hq: 'OP', spaces: [] }),
          federationSeats: () => new Set(['OP', 'HAND-1']),
          findCell: () => ({ version: '0.4.28', item }),
          writers: live.writers,
          cellPrLink: live.cellPrLink,
          assign: () => { sideEffects.assign += 1; return { from: null, outcome: 'assigned' }; },
          post: (mail) => { sideEffects.post += 1; mails.push(mail.body); return { id: sideEffects.post }; },
          wake: async () => { sideEffects.wake += 1; return { result: 'injected' }; },
          pool: () => ({ hosts: [], scope: 'test-universe', source: 'code-default' }),
          log: (event, data) => logs.push({ event, data }),
        });

        putLedger({});

        // 1. Open PR linked to the cell -> refused, displays PR number #301.
        putPrs([{ number: 301, title: `${cellId} — open`, body: '', headRefName: 'feature/open', headRefOid: 'a'.repeat(40), updatedAt: '2026-12-25T08:50:00.000Z', files: [] }]);
        const openRefused = await seatAssign({ seat: 'HAND-1', actor: 'OP', cellId }, makeDeps());
        ctx.recorder.event('open-pr-refused', { ok: openRefused.ok, sideEffects: { ...sideEffects } });
        if (openRefused.ok || !openRefused.reason.includes('#301')) {
          return simWorldFailure('open PR must refuse with #301', JSON.stringify(openRefused));
        }

        // 2. Landed PR linked to the cell -> refused, displays PR number #302.
        putPrs([]);
        const landedRefused = await seatAssign({ seat: 'HAND-1', actor: 'OP', cellId }, makeDeps({ ...baseItem, evidence: 'landed pr:302' }));
        ctx.recorder.event('landed-pr-refused', { ok: landedRefused.ok, sideEffects: { ...sideEffects } });
        if (landedRefused.ok || !landedRefused.reason.includes('#302')) {
          return simWorldFailure('landed PR must refuse with #302', JSON.stringify(landedRefused));
        }

        // 3. Unreadable PR list on a cell WITHOUT target paths -> refused as unknown, no side effects.
        unlinkSync(snapshot);
        const unreadableRefused = await seatAssign({ seat: 'HAND-1', actor: 'OP', cellId }, makeDeps());
        ctx.recorder.event('unreadable-no-paths-refused', { ok: unreadableRefused.ok, code: unreadableRefused.ok ? null : unreadableRefused.code, sideEffects: { ...sideEffects } });
        if (unreadableRefused.ok || unreadableRefused.code !== 'writer-check-unknown' || !unreadableRefused.reason.includes('PR list is unknown')) {
          return simWorldFailure('unreadable PR list must refuse as unknown even without target paths', JSON.stringify(unreadableRefused));
        }

        // 4. Unreadable PR list on named-repair -> still refused as unknown, no side effects.
        const repairUnreadableRefused = await seatAssign({ seat: 'HAND-1', actor: 'OP', cellId, caller: 'elan-implement', repairPr: 303 }, makeDeps());
        ctx.recorder.event('unreadable-repair-refused', { ok: repairUnreadableRefused.ok, code: repairUnreadableRefused.ok ? null : repairUnreadableRefused.code, sideEffects: { ...sideEffects } });
        if (repairUnreadableRefused.ok || repairUnreadableRefused.code !== 'writer-check-unknown' || !repairUnreadableRefused.reason.includes('PR list is unknown')) {
          return simWorldFailure('unreadable PR list must refuse named-repair as unknown', JSON.stringify(repairUnreadableRefused));
        }

        if (sideEffects.assign !== 0 || sideEffects.post !== 0 || sideEffects.wake !== 0) {
          return simWorldFailure('refusals must not assign, post, or wake', JSON.stringify(sideEffects));
        }

        // 5. Human --force past unreadable PR list on a cell without target paths -> passes, audited, mail carries UNKNOWN.
        const forcedUnreadable = await seatAssign({ seat: 'HAND-1', actor: 'OP', cellId, force: true, why: 'human override: PR list offline' }, makeDeps());
        ctx.recorder.event('unreadable-forced-pass', { ok: forcedUnreadable.ok, writerCheck: forcedUnreadable.ok ? forcedUnreadable.writerCheck : null });
        if (!forcedUnreadable.ok || !forcedUnreadable.writerCheck.startsWith('PR list unknown')) {
          return simWorldFailure('human --force must pass with PR list unknown writerCheck', JSON.stringify(forcedUnreadable));
        }
        if (!(mails[0] ?? '').includes('writer check UNKNOWN')) {
          return simWorldFailure('forced assignment mail must carry writer check UNKNOWN', mails[0] ?? '');
        }
        if (!logs.some(entry => entry.event === 'seat.assign.force-past-unknown-writers')) {
          return simWorldFailure('forced assignment must log force-past-unknown-writers', JSON.stringify(logs));
        }

        // 6. Readable empty PR list -> assigns cleanly.
        putPrs([]);
        const cleanAssign = await seatAssign({ seat: 'HAND-1', actor: 'OP', cellId }, makeDeps());
        ctx.recorder.event('clean-assign', { ok: cleanAssign.ok });
        if (!cleanAssign.ok) {
          return simWorldFailure('readable empty PR list must assign', JSON.stringify(cleanAssign));
        }

        ctx.recorder.event('simkit.metric', { tasks: 6, completed: 6, hints: 0, calls: 6 });
        return { ok: true };
      } finally {
        if (oldRoot === undefined) delete process.env.ELANOUS_STATE_DIR;
        else process.env.ELANOUS_STATE_DIR = oldRoot;
        if (oldSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE;
        else process.env.ELANOUS_STATE_DIR_SOURCE = oldSource;
      }
    },
  },
];
