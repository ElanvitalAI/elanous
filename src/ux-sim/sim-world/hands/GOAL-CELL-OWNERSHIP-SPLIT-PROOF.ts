// CELL-OWNERSHIP-SPLIT (0.4.18 P0 · crown 12-17 01:5x) — owner = accountable · executor = the leased hand. No shadow mode: every row
// runs the real `eln work next` decision (src/steward/space/work-next.ts workNext) on the SHIPPED graphs/policies/work-pull.yaml
// (ownership: section) over a synthetic board, and the real board supply rate (kit/liaison readyClaimsPerHour).
//   E1 12-17 01:4x shape — ready cells all held by coordinators (OP · TC · UX) · mail / incident cells mixed in: before
//      (split off · the rollback switch) the 10 hands pull almost nothing; after they pull the ready code cells as WRITER
//      (the coordinator stays owner) and never a *-MAIL-* cell (LAND-REPAIR-* is ON the pool since LAND-REPAIR-HAND-POOL 12-18)
//   E2 the accountable coordinator TC has no live body (no activity) — its cells are still executed
//   E3 a supervisor seat (OP) never takes a pool lease — handPull or not
//   C2 a crown-marked coordinator cell stays with its accountable seat (requires crown · no hand has it)
//   U1 30-cell board × 10 hands over one hour (a cell finishes in 20 min) → ≥ 20 claims · the supply KPI counts the writer
//      claims and leaves the mail / incident lanes out
import { join, resolve } from 'node:path';
import { workNext, type BoardCell, type WorkNextDeps } from '../../../steward/space/work-next.js';
import { loadPullPolicy, offPoolLane, type PullPolicy } from '../../../kit/work-pull/index.js';
import { readyClaimsPerHour } from '../../../kit/liaison/flow-measures.js';
import type { ChecklistHistory } from '../../../release-loop/checklist.js';
import type { SimWorldScenario } from '../types.js';

type Row = { readonly id: string; readonly ok: boolean; readonly got: string };
const T0 = Date.parse('2026-12-17T01:40:00.000Z');
const COORD = ['OP', 'TC', 'UX'];
const HANDS = Array.from({ length: 10 }, (_, i) => `HAND-${String(i + 1).padStart(2, '0')}`);

function board(): BoardCell[] {
  const at = new Date(T0 - 60 * 60_000).toISOString();
  const cell = (id: string, owner: string | undefined, extra: Partial<BoardCell> = {}): BoardCell =>
    ({ id, title: id, status: 'yellow', priority: 'P1', ...(owner ? { owner } : {}), doneCriterion: 'proof scene green', updatedAt: at, updatedBy: 'BRD', ...extra } as BoardCell);
  const cells: BoardCell[] = [];
  for (let i = 0; i < 22; i++) cells.push(cell(`CODE-${String(i + 1).padStart(2, '0')}`, COORD[i % 3]));
  cells.push(cell('CODE-FREE-1', undefined), cell('CODE-FREE-2', undefined));
  cells.push(cell('CROWN-SIGN', 'OP', { title: '\u{1F451} 서명 카드 확인' }));
  for (let i = 0; i < 3; i++) cells.push(cell(`TC-MAIL-${i + 1}`, 'TC'));
  for (let i = 0; i < 2; i++) cells.push(cell(`LAND-REPAIR-4690${i}`, 'OP'));
  return cells; // 30 cells: 24 code · 1 crown · 3 mail · 2 repair (on the pool)
}

function world(policy: PullPolicy) {
  const cells = board();
  let now = T0;
  const history: ChecklistHistory[] = [];
  const find = (id: string) => cells.findIndex((c) => c.id === id);
  const deps = (): WorkNextDeps => ({
    now: () => now, version: '0.4.18', cells: () => cells,
    scopeOf: (s) => (COORD.includes(s) ? s : 'TC'),
    isCoordinator: (s) => COORD.includes(s), isJudge: () => false,
    lastActiveMs: (s) => (s === 'TC' ? undefined : HANDS.includes(s) ? now : now - 5 * 60_000),
    policy: () => policy,
    swap: (id, input) => {
      const i = find(id); if (i < 0) return { outcome: 'missing' };
      if ((cells[i]!.owner ?? null) !== input.expectedOwner) return { outcome: 'lost' };
      cells[i] = { ...cells[i]!, owner: input.to, updatedAt: new Date(now).toISOString(), updatedBy: input.actor };
      history.push({ at: new Date(now).toISOString(), by: input.actor, id, field: 'claim', from: input.expectedOwner, to: input.to, released: '', dev: '' });
      return { outcome: 'swapped' };
    },
    setWriter: (id, input) => {
      const i = find(id); if (i < 0) return { outcome: 'missing' };
      if ((cells[i]!.writer?.seat ?? null) !== input.expectedWriter) return { outcome: 'lost' };
      const stamp = new Date(now).toISOString();
      cells[i] = { ...cells[i]!, ...(input.to ? { writer: { seat: input.to, at: stamp } } : {}), updatedAt: stamp, updatedBy: input.actor };
      history.push({ at: stamp, by: input.actor, id, field: 'writer', from: input.expectedWriter, to: input.to ? { seat: input.to } : null, released: '', dev: '' });
      return { outcome: 'swapped' };
    },
  });
  const finish = (id: string) => { const i = find(id); cells[i] = { ...cells[i]!, status: 'green', updatedAt: new Date(now).toISOString() }; };
  return { cells, history, deps, finish, tick: (min: number) => { now += min * 60_000; }, nowMs: () => now };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CELL-OWNERSHIP-SPLIT-PROOF',
  title: 'Cell ownership split: owner = accountable, hands execute ready code cells by lease · mail/incident lanes and supervisors stay out',
  async run(ctx) {
    const shipped = loadPullPolicy(join(resolve(import.meta.dir, '../../../..'), 'graphs', 'policies', 'work-pull.yaml'));
    const rows: Row[] = [];
    const row = (id: string, ok: boolean, got: string) => { rows.push({ id, ok, got }); ctx.recorder.event('cell-ownership.split', { case: id, ok, got }); };
    const own = shipped.ownership;
    row('P0', own?.split === true && (own?.supervisorSeats ?? []).includes('OP') && !!offPoolLane('TC-MAIL-1', own) && !offPoolLane('LAND-REPAIR-1', own),
      `split=${own?.split} supervisors=${own?.supervisorSeats.join(',')} lanes=${own?.offPoolLanes.join(',')}`);

    // E1 before — the rollback switch (split: false) is the 12-17 pull: only the 2 unowned cells move
    const before = world({ ...shipped, ownership: { ...own!, split: false } });
    const beforeClaims = HANDS.map((h) => workNext(h, before.deps(), { handPull: true })).filter((r) => r.code === 0).length;
    row('E1-before', beforeClaims === 2, `claims=${beforeClaims}/10 (rollback switch = the pre-split pull)`);

    // E1 after — the shipped policy: every hand gets a ready code cell, coordinators stay owner
    const after = world(shipped);
    const first = HANDS.map((h) => ({ h, r: workNext(h, after.deps(), { handPull: true }) }));
    const got = first.filter((x) => x.r.code === 0).map((x) => (x.r.code === 0 ? x.r.cell.id : ''));
    const offLane = got.filter((id) => offPoolLane(id, own) || id === 'CROWN-SIGN');
    const ownersKept = after.cells.filter((c) => c.writer && !c.id.startsWith('CODE-FREE')).every((c) => COORD.includes(c.owner ?? ''));
    row('E1-after', got.length === 10 && offLane.length === 0 && ownersKept, `claims=${got.length}/10 offLane=${offLane.join(',') || 0} ownersKept=${ownersKept}`);

    // E2 — TC has no body (no activity) and its cells still run
    const tcRun = after.cells.filter((c) => c.owner === 'TC' && c.writer && HANDS.includes(c.writer.seat)).length;
    row('E2', tcRun > 0, `TC-accountable cells executing=${tcRun} (TC lastActive=none)`);

    // E3 — the supervisor seat never takes a pool lease
    const op1 = workNext('OP', after.deps(), { handPull: true });
    const op2 = workNext('OP', after.deps());
    const opHeld = after.cells.filter((c) => c.writer?.seat === 'OP' || (c.owner === 'OP' && c.updatedBy === 'OP')).length;
    row('E3', op1.code === 3 && op2.code === 3 && opHeld === 0, `OP handPull=${op1.code} plain=${op2.code} OP-leased=${opHeld}`);

    // U1 — one hour: a cell finishes 20 min after its claim, the hand pulls again
    for (let round = 0; round < 2; round++) {
      after.tick(20);
      for (const c of [...after.cells]) if (c.status === 'yellow' && c.writer && HANDS.includes(c.writer.seat)) after.finish(c.id);
      for (const c of [...after.cells]) if (c.status === 'yellow' && !c.writer && c.owner && HANDS.includes(c.owner)) after.finish(c.id);
      for (const h of HANDS) workNext(h, after.deps(), { handPull: true });
    }
    const claimedIds = new Set(after.history.filter((r) => (r.field === 'writer' && r.from === null) || (r.field === 'claim' && r.from === null)).map((r) => r.id));
    const laneTouched = [...claimedIds].filter((id) => offPoolLane(id, own) || id === 'CROWN-SIGN');
    const laneStill = after.cells.filter((c) => offPoolLane(c.id, own)).every((c) => c.status === 'yellow' && !c.writer);
    row('U1', claimedIds.size >= 20 && laneTouched.length === 0 && laneStill, `claims/h=${claimedIds.size} laneTouched=${laneTouched.length} lanesWithOwner=${laneStill}`);

    // C3 — the board supply KPI: writer claims count · a mail / incident claim row is left out
    after.history.push({ at: new Date(after.nowMs()).toISOString(), by: 'COS', id: 'TC-MAIL-1', field: 'claim', from: null, to: 'COS', released: '', dev: '' });
    const kpiSplit = readyClaimsPerHour(after.history, after.nowMs(), { offPool: (id) => !!offPoolLane(id, own), writerClaims: true });
    const kpiOld = readyClaimsPerHour(after.history, after.nowMs());
    row('C3', kpiSplit === claimedIds.size && kpiOld < kpiSplit, `ready_to_claim split=${kpiSplit} pre-split=${kpiOld}`);

    const bad = rows.filter((r) => !r.ok);
    return bad.length
      ? { ok: false, reason: 'hands still skip accountable-owned cells, or took a mail / incident / crown cell, or a supervisor took a lease', diff: bad.map((r) => `${r.id}: ${r.got}`).join('\n') }
      : { ok: true };
  },
}];
