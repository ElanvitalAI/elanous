// CELL-PR-LINK-READ-BY-ASSIGN-REST-FAIL-CLOSED — unreadable PR lists display unknown and block assignment.
// Parent cell CELL-PR-LINK-READ-BY-ASSIGN proved work-next fails closed; this scene proves the REST: the assign
// door (`eln seat assign` · SeatAssign) refuses an unreadable PR list (fail-closed) and only a human's --force
// passes it (audited `seat.assign.force-past-unknown-writers`, the assignment mail carries the UNKNOWN warning).
import { seatAssign } from '../../../seat/seat-assign.js';
import type { SeatAssignDeps } from '../../../seat/seat-assign.js';
import type { ChecklistItem } from '../../../release-loop/checklist.js';
import type { SimWorldScenario } from '../types.js';

const CELL: Pick<ChecklistItem, 'id' | 'title' | 'body' | 'doneCriterion' | 'status' | 'owner' | 'priority'> = {
  id: 'CELL-PR-LINK-REST-FC-DEMO',
  title: '대상 경로: src/els/server-auth.ts · src/cli/seat-cli.ts',
  body: 'demo cell: PR list offline',
  doneCriterion: 'assignment blocked when the PR list is unreadable',
  status: 'yellow',
  owner: 'TC',
  priority: 'P1',
};

function depsWith(prListError: Error, calls: { assign: unknown[]; post: unknown[]; wake: unknown[]; logs: string[] }): SeatAssignDeps {
  const NOW = new Date('2026-12-23T16:00:00.000Z');
  return {
    now: () => NOW,
    coordinators: () => ({ hq: 'OP', spaces: ['TC', 'UX'] }),
    federationSeats: () => new Set(['OP', 'TC', 'UX', 'HAND-ELN-ELS']),
    findCell: (id) => (id === CELL.id ? { version: '0.4.25', item: CELL as ChecklistItem } : undefined),
    writers: () => { throw prListError; },
    assign: (version, id, seat) => { calls.assign.push([version, id, seat]); return { from: 'TC', outcome: 'assigned' }; },
    post: (mail) => { calls.post.push(mail); return { id: 777 }; },
    wake: async (seat, id, from) => { calls.wake.push([seat, id, from]); return { result: 'injected' }; },
    pool: () => ({ hosts: [], scope: 'test-universe runs (own temp HOME/TMPDIR)', source: 'code-default' }),
    log: (event) => { calls.logs.push(event); },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CELL-PR-LINK-READ-BY-ASSIGN-REST-FAIL-CLOSED',
  title: 'Assign door blocks an unreadable PR list (fail-closed) — human --force passes with warning',
  async run(ctx) {
    const error = new Error('gh pr list failed: offline');
    const calls = { assign: [] as unknown[], post: [] as unknown[], wake: [] as unknown[], logs: [] as string[] };

    // U1 — fail-closed: the unreadable PR list refuses the assignment before any owner write, mail or wake.
    const refused = await seatAssign({ seat: 'HAND-ELN-ELS', cellId: CELL.id, actor: 'OP' }, depsWith(error, calls));
    ctx.recorder.event('u1-refused', { ok: refused.ok, code: refused.ok ? null : refused.code, wrote: calls.assign.length + calls.post.length + calls.wake.length });
    if (refused.ok || refused.code !== 'writer-check-unknown') return { ok: false, diff: `expected writer-check-unknown refusal, got ${JSON.stringify(refused).slice(0, 200)}` };
    if (calls.assign.length || calls.post.length || calls.wake.length) return { ok: false, diff: 'refusal must precede owner write, mail and wake' };

    // E1 — a human's --force passes with the audited pass + the UNKNOWN warning line in the mail.
    const passed = await seatAssign({ seat: 'HAND-ELN-ELS', cellId: CELL.id, actor: 'OP', force: true, why: 'human override: PR list offline' }, depsWith(error, calls));
    ctx.recorder.event('e1-forced-pass', { ok: passed.ok, mail: calls.post.length, passLog: calls.logs.includes('seat.assign.force-past-unknown-writers') });
    if (!passed.ok) return { ok: false, diff: `human --force must pass, got ${JSON.stringify(passed).slice(0, 200)}` };
    const body = (calls.post[0] as { body?: string } | undefined)?.body ?? '';
    if (!body.includes('writer check UNKNOWN') || !body.includes('re-check open PRs on the paths before writing')) return { ok: false, diff: 'mail must carry the UNKNOWN warning' };
    if (!calls.logs.includes('seat.assign.force-past-unknown-writers')) return { ok: false, diff: 'audit log missing force-past-unknown-writers' };
    return { ok: true };
  },
}];
