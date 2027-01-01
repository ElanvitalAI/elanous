import { expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { CapsuleStop } from './CapsuleStop';
import type { DaemonClient } from '@/lib/daemon-client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
for (const status of ['stopped', 'finished', 'pending', 'refused', 'failed'] as const) {
  test(`capsule row: ${status} is shown, only confirmed stop updates the row`, async () => {
    const requests: unknown[] = [];
    let updated = false;
    let settle!: (result: unknown) => void;
    const client = { fetchJson: (path: string, init: RequestInit) => {
      requests.push([path, JSON.parse(String(init.body))]);
      return new Promise(resolve => { settle = resolve; });
    } } as unknown as DaemonClient;
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<CapsuleStop id="fixture-capsule" client={client} onStopped={() => { updated = true; }} />); });
    try {
      await act(async () => {
        const click = tree.root.findByType('button').props.onClick;
        click(); click();
      });
      expect(requests).toEqual([['/v1/desktop/capsules/stop', { id: 'fixture-capsule' }]]);
      expect(tree.root.findByType('button').props.disabled).toBe(true);
      expect(updated).toBe(false);
      await act(async () => { settle({ id: 'fixture-capsule', status }); });
      const labels = { stopped: 'Stopped', finished: 'Finished', pending: 'Stop pending — retry to check', refused: 'Stop refused', failed: 'Could not stop — retry' };
      expect(tree.root.findByProps({ role: 'status' }).children).toEqual([labels[status]]);
      expect(updated).toBe(status === 'stopped');
      expect(tree.root.findByType('button').props.disabled).toBe(status === 'stopped' || status === 'finished');
    } finally { await act(async () => tree.unmount()); }
  });
}

test('the refusal of a door only the computer opens is said in one sentence', async () => {
  const client = { fetchJson: async () => { throw new Error('not-owner'); } } as unknown as DaemonClient;
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(<CapsuleStop id="fixture-capsule" client={client} onStopped={() => {}} />); });
  try {
    await act(async () => { tree.root.findByType('button').props.onClick(); });
    expect(tree.root.findByProps({ role: 'status' }).children).toEqual(['You can do this only on the computer.']);
  } finally { await act(async () => tree.unmount()); }
});
