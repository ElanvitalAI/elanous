// The chat surface used by the live-door scene, connected to its real local daemon route.
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { ChatGoalRun } from './GoalRunCard';
import type { StartedGoal } from '@/lib/goal-entry';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

export async function chatScene(client: Parameters<typeof ChatGoalRun>[0]['client'], started: StartedGoal) {
  let tree!: ReactTestRenderer;
  const navigatorBefore = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) ElanousDesktop' } });
  const restoreNavigator = () => {
    if (navigatorBefore) Object.defineProperty(globalThis, 'navigator', navigatorBefore);
    else Reflect.deleteProperty(globalThis, 'navigator');
  };
  try {
    await act(async () => { tree = create(<ChatGoalRun client={client} sessionId="normal-account-windows-chat" first={started} />); });
  } catch (error) {
    restoreNavigator();
    throw error;
  }
  return {
    text: () => JSON.stringify(tree.toJSON()),
    // Allow the real 1.5-second polling interval to fetch the updated run before inspecting the scene.
    async refresh() { await act(async () => { await new Promise((r) => setTimeout(r, 1600)); }); },
    async answer(note: string) {
      await act(async () => { tree.root.findByType('input').props.onChange({ target: { value: note } }); });
      await act(async () => { tree.root.findByProps({ 'data-stage-needs-send': true }).props.onClick(); });
    },
    async close() {
      try { await act(async () => tree.unmount()); }
      finally { restoreNavigator(); }
    },
  };
}
