import { expect, test } from 'bun:test';
import { desktopHomeBody } from '../../../../src/nexus/api/desktop-home-route';
import type { WorkerRegistrySnapshot, WorkerRow } from '../../../../src/worker-registry/types';
import { summaryLine, workingNow, workSession, type HomeBody } from './desktop-home';

test('Working now scene: three workers and one Elan, then completion', async () => {
  const makeWorker = (id: string, actualState: 'working' | 'done'): WorkerRow => ({
    id, kind: 'inline-agent', goal: id, command: null, host: null, parent: 'turn', fanout: 'chat-1', owner: 'chat-1',
    budget: null, isolation: null, generation: 1, role: null, siblingsJson: null, childrenJson: null, costMs: null,
    latencyMs: null, risk: null, capabilitiesJson: null, desiredState: null, actualState, paneId: null, eventId: null,
    createdAt: '2026-12-03T10:00:00Z', updatedAt: '2026-12-03T10:00:00Z',
  });
  let finished = false;
  const deps = {
    listOpenDecisions: async () => [],
    workerSnapshot: (): WorkerRegistrySnapshot => ({
      revision: 1,
      at: '2026-12-03T10:00:00Z',
      maxFreshnessMs: Infinity,
      hosts: [],

      workers: ['one', 'two', 'three'].map((id) => makeWorker(id, finished ? 'done' : 'working')) }),
    listElans: () => [{ id: 'elan-1', template: 'site', state: finished ? 'done' : 'active', goal: 'Keep site green', lastTickAt: '2026-12-03T10:00:00Z', steps: 2 }],
  };
  const before = await desktopHomeBody(deps) as HomeBody;
  expect(workingNow(before).map((row) => row.title)).toEqual(['one', 'two', 'three', 'Keep site green']);
  expect(summaryLine(before, 0)).toBe('4 things are moving. Nothing needs you. Nothing is broken.');
  expect(workSession(before.working.workers.items[0]!, [{ id: 'chat-1', updatedAt: '2026-12-03T10:00:00Z' }])).toBe('chat-1');
  expect(workSession(before.working.elans.items[0]!, [])).toBeNull();
  finished = true;
  const after = await desktopHomeBody(deps) as HomeBody;
  expect(workingNow(after)).toEqual([]);
  expect(summaryLine(after, 0)).toBe('Nothing is running. Tell Elanous what to do.');
});
