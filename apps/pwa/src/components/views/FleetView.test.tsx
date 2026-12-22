import { expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { FleetUtility } from '@/components/utilities/FleetUtility';
import type { DaemonClient } from '@/lib/daemon-client';
import type { FleetViewModel } from '../../../../../src/domains/fleet-view';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

test('desktop fleet screen sends one stop request and refreshes the row', async () => {
  const stopRequests: unknown[] = [];
  let viewCalls = 0;
  let capsules: FleetViewModel['capsules'] = [
    { id: 'fixture-capsule', level: 'L1', body: 'subagent', host: 'fixture-host', verb: 'execute', elapsedMs: 12000, hostState: 'online' },
  ];
  const client = {
    fetchJson: async (path: string, init?: RequestInit) => {
      if (path === '/v1/fleet/view') {
        viewCalls += 1;
        return {
          view: 'view@1', kind: 'fleet', at: '2026-12-22T00:00:00.000Z', maxFreshnessMs: Number.NaN,
          capsules,
          kpis: { memoryOutput: 1, diskOutput: 1, share: 0.5, landings: 1 },
        } satisfies FleetViewModel;
      }
      if (path === '/v1/desktop/capsules/stop') {
        stopRequests.push(JSON.parse(String(init?.body)));
        capsules = [];
        return { id: 'fixture-capsule', status: 'stopped' };
      }
      throw new Error(`Unexpected path: ${path}`);
    },
  } as unknown as DaemonClient;

  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(
      <DaemonContext.Provider value={{
        config: { baseUrl: 'http://daemon.test', token: 'fixture-token', provider: '' },
        setConfig: () => {},
        client,
        sessionId: 'fixture-session',
        setSessionId: () => {},
      }}>
        <FleetUtility />
      </DaemonContext.Provider>,
    );
  });
  try {
    expect(viewCalls).toBe(1);
    expect(tree.root.findAllByProps({ 'data-fleet-capsule': 'fixture-capsule' })).toHaveLength(1);
    const stopBtn = tree.root.findAllByType('button').find(b => b.children.join('') === 'Stop');
    expect(stopBtn).toBeDefined();
    await act(async () => {
      stopBtn!.props.onClick();
      stopBtn!.props.onClick();
    });
    expect(stopRequests).toEqual([{ id: 'fixture-capsule' }]);
    expect(viewCalls).toBe(2);
    expect(tree.root.findAllByProps({ 'data-fleet-capsule': 'fixture-capsule' })).toHaveLength(0);
    expect(tree.root.findByProps({ 'data-fleet-empty': '' }).children).toEqual(['No live capsules']);
  } finally {
    await act(async () => tree.unmount());
  }
});
