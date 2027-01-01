// ELS-SIDEBAR-OWNER-GROUP — Terra must 1·2·3 on the real renderer and the real sidebar projector.
import { expect, test } from 'bun:test';
import { projectCapsuleSidebarRows } from './capsule-spectator.js';
import { layoutSpaceList, type SpaceTabRow } from './space-tabs-view.js';
import { WorkerRegistryStore } from '../nexus/worker-registry/store.js';

const plain = (line: string): string => line.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '');

test('must 1 — Active-only with an owned worker renders (no TDZ) and draws the worker under its seat', () => {
  const rows: SpaceTabRow[] = [
    { pane: 'p-ux', wsId: 'w1', workspace: 'UX', title: 'UX', seat: 'UX', state: 'working' } as SpaceTabRow,
    { pane: 'p-wk', wsId: 'w1', workspace: 'UX', title: 'Owned work', state: 'working', capsuleHeadless: true, capsuleGroup: 'UX', capsuleGroupLabel: 'UX' } as SpaceTabRow,
  ];
  const lines = layoutSpaceList(rows, 'p-ux', 60, 30, undefined, 0, [], undefined, 'grouped', undefined, undefined, new Map(), true).lines.map(plain);
  const seat = lines.findIndex(line => line.includes('UX'));
  const worker = lines.findIndex(line => line.includes('↳') && line.includes('Owned work'));
  expect(seat).not.toBe(-1);
  expect(worker).toBeGreaterThan(seat);
});

test('must 3 — a loop-only space with no owned worker keeps its group and loop row', () => {
  const rows: SpaceTabRow[] = [
    { pane: 'p-loop', wsId: 'w2', workspace: 'TC', title: '↻ run-doctor', state: 'idle' } as SpaceTabRow,
  ];
  const lines = layoutSpaceList(rows, undefined, 60, 30).lines.map(plain);
  expect(lines.some(line => line.includes('TC'))).toBe(true);
  expect(lines.some(line => line.includes('RECOVERY'))).toBe(true);
});

test('must 2 — a remote seat owner wins over a missing parent id and preserves candidates for attach validation', () => {
  const store = new WorkerRegistryStore(':memory:');
  try {
    store.registerWorker({ id: 'w-remote', kind: 'inline-agent', goal: 'Remote owned', parent: 'gone-parent', owner: 'TC-H-REMOTE-1' } as never);
    store.registerWorker({ id: 'w-ancestor', kind: 'pane-agent', parent: 'gone-grandparent', owner: 'HAND-06' } as never);
    store.setActualState('w-ancestor', 'done');
    store.registerWorker({ id: 'w-descendant', kind: 'inline-agent', goal: 'Remote descendant', parent: 'w-ancestor' });
    const out = projectCapsuleSidebarRows({ storeRows: store.listWorkers(), listed: { workspaces: [], panes: [] }, nowMs: Date.now() });
    expect(out.find(row => row.workerId === 'w-remote')?.groupCandidates).toEqual(['GONE-PARENT', 'TC-H-REMOTE-1']);
    expect(out.find(row => row.workerId === 'w-descendant')?.groupCandidates).toEqual(['GONE-GRANDPARENT', 'HAND-06']);
  } finally { store.close(); }
});

test('must 2b — layoutSpaceList validates capsuleGroupCandidates against the remote seat roster', () => {
  const rows: SpaceTabRow[] = [
    { pane: 'm1:seats/tab/r1', wsId: 'seats', workspace: 'Seats', title: 'HAND-06', seat: 'HAND-06', remote: 'm1', state: 'working' } as SpaceTabRow,
    {
      pane: 'capsule:w-cand',
      wsId: 'seats',
      workspace: 'Seats',
      title: 'Candidate owned',
      state: 'working',
      capsuleHeadless: true,
      capsuleGroup: 'GONE-PARENT',
      capsuleGroupCandidates: ['GONE-PARENT', 'HAND-06'],
      capsuleGroupLabel: 'Background',
    } as SpaceTabRow,
  ];
  const lines = layoutSpaceList(rows, undefined, 60, 30).lines.map(plain);
  const seat = lines.findIndex(line => line.includes('HAND-06'));
  const worker = lines.findIndex(line => line.includes('↳') && line.includes('Candidate owned'));
  expect(seat).not.toBe(-1);
  expect(worker).toBeGreaterThan(seat);
});
