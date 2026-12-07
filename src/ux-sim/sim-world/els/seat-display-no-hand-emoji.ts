import { parsePaneRows } from '../../../els/attach-view.js';
import type { PaneSeatStatus } from '../../../els/seat-status.js';
import { layoutSpaceList } from '../../../els/space-tabs-view.js';
import { seatDisplayName } from '../../../kit/seat-area/display.js';
import { loadSeatRoles } from '../../../kit/seat-area/index.js';
import type { SimWorldRecorder, SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

export const CELL = 'SEAT-DISPLAY-NO-HAND-EMOJI';

/** Six HND seat names are plain. Only a seat with an open approval request earns ✋. */
export async function runSeatDisplayScene(recorder: Pick<SimWorldRecorder, 'event'>): Promise<SimWorldScenarioOutcome> {
  const policy = loadSeatRoles();
  const workspace = policy.hands?.homeWorkspace;
  const seats = ['HAND-01', 'HAND-02', 'HAND-03', 'HAND-04', 'HAND-05', 'HAND-06'];
  const approval: PaneSeatStatus = { state: 'WAITING_APPROVAL', reason: 'APPROVAL_PENDING', source: 'reported', since: 1 };
  const steps = [
    { name: 'no requests', status: undefined, expected: 0 },
    { name: 'approval opened', status: approval, expected: 1 },
    { name: 'approval resolved', status: undefined, expected: 0 },
  ];
  for (const { name, status, expected } of steps) {
    const panes = seats.map((seat, index) => ({
      seat, title: seat, workspace, pane: `p${index}`, address: `w1/t${index}/p${index}`, state: 'idle',
      ...(index === 0 && status ? { status } : {}),
    }));
    recorder.event('hnd.listing', { name, panes });
    const rows = parsePaneRows(JSON.stringify({ panes })).map(row => {
      const display = row.seat && seatDisplayName(row.seat, row.remote, policy);
      return display ? { ...row, display } : row;
    });
    const lines = layoutSpaceList(rows, 'p0', 64, 40).lines.map(line => line.replace(/\u001b\[[0-9;]*m/gu, '').trimEnd());
    const seatLines = lines.filter(line => seats.some(seat => line.includes(seat)));
    const marked = seatLines.filter(line => line.includes('✋'));
    const badges = lines.filter(line => !seatLines.includes(line) && line.includes('✋'));
    // The sidebar repeats the workspace tally in the selected title and space list.
    const badgeCount = expected === 1 ? 2 : 0;
    recorder.event('hnd.display', { name, seatLines, badges });
    if (workspace !== 'HND' || seatLines.length !== seats.length
      || seats.some(seat => seatLines.filter(line => line.includes(seat)).length !== 1)
      || seatLines.some(line => line.includes('🖐'))
      || marked.length !== expected || (expected === 1 && !marked[0]?.includes('HAND-01'))
      || badges.length !== badgeCount || badges.some(line => !line.endsWith('✋1'))) {
      return { ok: false, diff: `${name}: expected six plain seat names and ${expected} approval marker(s); got ${JSON.stringify({ seatLines, badges })}` };
    }
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'Six HND seats show a raised hand only for a genuine approval request',
  run: ({ recorder }) => runSeatDisplayScene(recorder),
}];
