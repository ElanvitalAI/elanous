import { expect, test } from 'bun:test';
import { act, create } from 'react-test-renderer';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { ChatMessageView } from './ChatMessage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const card = {
  kind: 'rtcu.output-card@1', status: 'done', title: 'Format the heading', app: 'Notes', result: 'Done',
  ref: { graph: 'chat', run: 'r1', node: 'hand' }, irreversible: [],
  buttons: ['recipe', 'weave', 'video'].map(door => ({ door, label: door, runId: 'r1', disabled: false })),
  evidence: { mode: 'dry-run', steps: 1, frameHashes: [], stopReason: 'done', startedAt: null, endedAt: null },
  replay: { label: 'Replay', href: '' }, focus: { before: 'a', after: 'a', changed: false },
};

test('chat keeps the newest destination despite reversed responses and a failed request', async () => {
  const pending: { door: string; resolve: (value: unknown) => void; reject: (e: Error) => void }[] = [];
  const client = { fetchJson: (_path: string, init: RequestInit) => new Promise((resolve, reject) => {
    const { event } = JSON.parse(String(init.body));
    pending.push({ door: event.door, resolve, reject });
  }) };
  const message = { id: 'm1', role: 'assistant', text: '', timestamp: 0, blocks: [{ kind: 'output_card', card }] } as never;
  let view!: ReturnType<typeof create>;
  await act(async () => { view = create(<DaemonContext.Provider value={{ client } as never}><ChatMessageView message={message} /></DaemonContext.Provider>); });
  const click = (door: string) => view.root.findByProps({ 'data-output-card-door': door }).props.onClick();
  let recipe!: Promise<unknown>; let weave!: Promise<unknown>;
  await act(async () => { recipe = click('recipe'); weave = click('weave'); });
  expect(pending.map(p => p.door)).toEqual(['recipe', 'weave']);
  await act(async () => { pending[1]!.resolve({ kind: 'weave', payload: { graph: { id: 'g', purpose: 'Goal' }, entry: 'preview', nodes: [] } }); await weave; });
  expect(view.root.findAllByProps({ 'data-output-card-destination': 'weave' })).toHaveLength(1);
  await act(async () => { pending[0]!.resolve({ kind: 'recipe', payload: { goal: 'Old' } }); await recipe; });
  expect(view.root.findAllByProps({ 'data-output-card-destination': 'weave' })).toHaveLength(1);
  expect(view.root.findAllByProps({ 'data-output-card-destination': 'recipe' })).toHaveLength(0);
  let video!: Promise<unknown>;
  await act(async () => { video = click('video'); });
  await act(async () => { pending[2]!.reject(new Error('network down')); await video; });
  expect(JSON.stringify(view.toJSON())).toContain('network down');
  expect(view.root.findAllByProps({ 'data-output-card-destination': 'weave' })).toHaveLength(1);
  await act(async () => { video = click('video'); });
  await act(async () => { pending[3]!.resolve(null); await video; });
  expect(JSON.stringify(view.toJSON())).toContain('Invalid door response');
  expect(view.root.findByProps({ 'data-output-card-door': 'video' }).props['data-saved']).toBe('false');
  expect(view.root.findAllByProps({ 'data-output-card-destination': 'weave' })).toHaveLength(1);
  await act(async () => view.unmount());
});
