import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { CapsuleStop } from '../components/home/CapsuleStop';
import type { DaemonClient } from '../lib/daemon-client';

/** Synthetic click at the shipped desktop control; transport remains the real HTTP route. */
export async function clickCapsuleStop(client: Pick<DaemonClient, 'fetchJson'>, id: string) {
  const previous = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  let tree!: ReactTestRenderer;
  let pending: Promise<unknown> | undefined;
  let rowUpdated = false;
  const transport = { fetchJson: (...args: Parameters<DaemonClient['fetchJson']>) => {
    pending = client.fetchJson(...args);
    return pending;
  } } as DaemonClient;
  try {
    await act(async () => { tree = create(<CapsuleStop id={id} client={transport} onStopped={() => { rowUpdated = true; }} />); });
    await act(async () => {
      tree.root.findByType('button').props.onClick();
      await pending;
    });
    return { text: tree.root.findByProps({ role: 'status' }).children.join(''), rowUpdated };
  } finally {
    if (tree) await act(async () => tree.unmount());
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = previous;
  }
}
