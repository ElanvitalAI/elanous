import { expect, test } from 'bun:test';
import { WorkerRegistryStore } from './store.js';
import { projectSubagentUx, readSubagentUxFromStore } from './subagent-ux.js';

const NOW = Date.parse('2026-12-22T04:00:00.000Z');

test('a repeated read asks only for new watch rows and shows what a full read shows', () => {
  const store = new WorkerRegistryStore(':memory:', () => new Date(NOW));
  try {
    store.registerWorker({ id: 'parent', kind: 'cli', goal: 'g', owner: 'o', paneId: 'p1', eventId: 'e0' });
    for (const id of ['a', 'b']) store.registerWorker({ id, kind: 'inline-agent', goal: id, owner: 'o', parent: 'parent', eventId: `e-${id}` });
    const asked: number[] = [];
    const read = store.eventsSince.bind(store);
    store.eventsSince = seq => { asked.push(seq); return read(seq); };
    const full = () => projectSubagentUx({ snapshot: store.snapshot(), events: read(0), nowMs: NOW }).allGroups;
    const step = (act: () => void) => { act(); expect(readSubagentUxFromStore(store, { nowMs: NOW }).allGroups).toEqual(full()); };

    step(() => { store.setActualState('a', 'working'); store.appendEvent({ workerId: 'a', type: 'tool', eventId: 'tool:1:Bash:start' }); });
    step(() => store.appendEvent({ workerId: 'a', type: 'tool', eventId: 'tool:1:Bash:end' }));
    step(() => { store.appendEvent({ workerId: 'b', type: 'result', toState: 'failed', detail: 'no network' }); store.setActualState('b', 'failed'); });
    step(() => {});
    expect(asked[0]).toBe(0);
    expect(asked[1]).toBeGreaterThan(0); // later reads start after the last row they saw
    expect(asked[3]).toBe(store.currentRevision()); // nothing new: an empty read
  } finally { store.close(); }
});

test('two open stores do not share what they read', () => {
  const make = (id: string) => { const s = new WorkerRegistryStore(':memory:', () => new Date(NOW)); s.registerWorker({ id, kind: 'inline-agent', goal: id, owner: 'o', parent: 'x', eventId: id }); return s; };
  const [one, two] = [make('one'), make('two')];
  try {
    const goals = (s: WorkerRegistryStore) => readSubagentUxFromStore(s, { nowMs: NOW }).allGroups.flatMap(g => g.children.map(c => c.goal));
    expect([goals(one), goals(two), goals(one)]).toEqual([['one'], ['two'], ['one']]);
  } finally { one.close(); two.close(); }
});
