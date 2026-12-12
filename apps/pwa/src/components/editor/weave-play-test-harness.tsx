// WEAVE-PLAY-CANVAS — test harness shared by WeavePlayControl.test.tsx and WeavePlayPanel.test.tsx (GraphEditor's wiring in miniature).
import { useCallback, useState } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import type { NodeRunStatus } from '@/components/workflows/run-status-helpers';
import type { GraphCanvasContext } from './GraphCanvasEditor';
import { WeavePlayControl } from './WeavePlayControl';
import { WeavePlayPanel } from './WeavePlayPanel';
import { FAKE_GRAPH, FAKE_GRAPH_ID, type FakePlayDoor } from './weave-play-fake';
import { emptySession, type WeavePlaySession } from './weave-play-model';

export const ctx = (over: Partial<GraphCanvasContext> = {}): GraphCanvasContext =>
  ({ graphId: FAKE_GRAPH_ID, yaml: 'draft-yaml', valid: true, saved: true, graph: FAKE_GRAPH, ...over });
type Node = { children: Array<string | Node> | null };
export const text = (node: unknown): string => {
  const n = node as Node | null;
  return !n ? '' : (n.children ?? []).map((c) => typeof c === 'string' ? c : text(c)).join('');
};
export const byEl = (root: ReactTestInstance, el: string) => root.findAll((n) => n.props['data-el'] === el && typeof n.type === 'string');
export const oneEl = (root: ReactTestInstance, el: string) => { const all = byEl(root, el); if (all.length !== 1) throw new Error(`${el}: ${all.length}`); return all[0]!; };

/** GraphEditor's wiring in miniature: one lifted session, the toolbar control, the panel, the same onStatus sink. */
export function Harness({ door, context, seen }: { door: FakePlayDoor; context: GraphCanvasContext; seen: Array<Record<string, NodeRunStatus> | undefined> }) {
  const [session, setSession] = useState<WeavePlaySession>(() => emptySession(''));
  const onSession = useCallback((update: (s: WeavePlaySession) => WeavePlaySession) => setSession(update), []);
  const onStatus = useCallback((s: Record<string, NodeRunStatus> | undefined) => { seen.push(s); }, [seen]);
  return <>
    <WeavePlayControl context={context} client={door.client} session={session} onSession={onSession} onStatus={onStatus} />
    <WeavePlayPanel session={session} client={door.client} graph={context.graph} onSession={onSession} onStatus={onStatus} />
  </>;
}

export async function mount(door: FakePlayDoor, context = ctx()) {
  const seen: Array<Record<string, NodeRunStatus> | undefined> = [];
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(<Harness door={door} context={context} seen={seen} />); await Bun.sleep(1); });
  return { tree, seen, root: tree.root };
}
export const click = async (node: ReactTestInstance) => { await act(async () => { node.props.onClick(); await Bun.sleep(1); }); };
export const change = async (node: ReactTestInstance, value: string) => { await act(async () => { node.props.onChange({ target: { value } }); await Bun.sleep(1); }); };

export const unmount = (tree: ReactTestRenderer) => { act(() => tree.unmount()); };
