// COEVO-CHAT-CARD-THREE-DOORS — a correction the daemon did not keep stays in the box with its error, ready to send again.
import { expect, test } from 'bun:test';
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act, create } from 'react-test-renderer';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { outputCardFromToolOutput, type OutputCard } from '@/lib/output-card';
import { OutputCardView } from './OutputCardView';

const card = {
  kind: 'rtcu.output-card@1', status: 'done', title: 'Format the heading', app: 'Notes', result: 'Done',
  ref: { graph: 'chat', run: 'r1', node: 'hand' }, irreversible: [],
  buttons: [{ door: 'recipe', label: 'Save as recipe', runId: 'r1', disabled: false }],
  evidence: { mode: 'dry-run', steps: 1, frameHashes: [], stopReason: 'done', startedAt: null, endedAt: null },
  replay: { label: '과정 보기', href: '' }, focus: { before: 'a', after: 'a', changed: false },
} as unknown as OutputCard;

test('a failed correction keeps the typed text and shows the error; the retry clears it once kept', async () => {
  let calls = 0;
  const client = { fetchJson: async () => { calls++; if (calls === 1) throw new Error('network down'); return {}; } };
  let view!: ReturnType<typeof create>;
  await act(async () => { view = create(<DaemonContext.Provider value={{ client } as never}><OutputCardView card={card} /></DaemonContext.Provider>); });
  const input = () => view.root.findByProps({ 'aria-label': 'Correction' });
  const submit = () => view.root.findByProps({ 'data-output-card-correction': true }).props.onSubmit({ preventDefault() {} });
  await act(async () => { input().props.onChange({ target: { value: 'Use the second heading' } }); });
  await act(async () => { await submit(); });
  expect(input().props.value).toBe('Use the second heading');
  expect(JSON.stringify(view.toJSON())).toContain('network down');
  await act(async () => { await submit(); });
  expect(calls).toBe(2);
  expect(input().props.value).toBe('');
  await act(async () => view.unmount());
});

test('text typed while a correction is in flight stays; a blocked card keeps its correction box closed', async () => {
  let answer!: () => void;
  const client = { fetchJson: () => new Promise(resolve => { answer = () => resolve({}); }) };
  let view!: ReturnType<typeof create>;
  await act(async () => { view = create(<DaemonContext.Provider value={{ client } as never}><OutputCardView card={card} /></DaemonContext.Provider>); });
  const input = () => view.root.findByProps({ 'aria-label': 'Correction' });
  await act(async () => { input().props.onChange({ target: { value: 'first' } }); });
  let sent!: Promise<unknown>;
  await act(async () => { sent = view.root.findByProps({ 'data-output-card-correction': true }).props.onSubmit({ preventDefault() {} }); });
  await act(async () => { input().props.onChange({ target: { value: 'first ' } }); });
  await act(async () => { answer(); await sent; });
  expect(input().props.value).toBe('first ');
  await act(async () => view.unmount());
  const failed = { ...card, status: 'failed', blocked: { what: 'Sign in', humanAction: 'Sign in to Notes' } } as unknown as OutputCard;
  await act(async () => { view = create(<DaemonContext.Provider value={{ client } as never}><OutputCardView card={failed} /></DaemonContext.Provider>); });
  expect(input().props.disabled).toBe(true);
  await act(async () => view.unmount());
});

test('a card-shaped tool answer missing a field the card view reads is ignored, not drawn', () => {
  expect(outputCardFromToolOutput(JSON.stringify(card))).toEqual(card);
  const { replay: _replay, ...noReplay } = card as unknown as Record<string, unknown>;
  expect(outputCardFromToolOutput(JSON.stringify(noReplay))).toBeNull();
  expect(outputCardFromToolOutput({ ...card, buttons: [{ door: 'recipe' }] })).toBeNull();
  expect(outputCardFromToolOutput({ ...card, blocked: { what: 'x' } })).toBeNull();
});

test('each live door opens its destination on success and stays closed on failure', async () => {
  const threeDoors = {
    ...card,
    buttons: [
      { door: 'recipe', label: 'Save as recipe', runId: 'r1', disabled: false },
      { door: 'weave', label: 'Open in Weave', runId: 'r1', disabled: false },
      { door: 'video', label: 'Make video', runId: 'r1', disabled: false },
    ],
  } as unknown as OutputCard;
  let failNext = false;
  const client = {
    fetchJson: async (_path: string, init: RequestInit) => {
      if (failNext) throw new Error('door refused');
      const { event } = JSON.parse(String(init.body)) as { event: { door: string } };
      if (event.door === 'recipe') return { runId: 'r1', kind: 'recipe', payload: { goal: 'Format the heading', target_app: 'Notes', irreversible: [], source: card.ref, replay: 'elanous://rtcu-replay?run=r1' } };
      if (event.door === 'weave') return { runId: 'r1', kind: 'weave', payload: { graph: { id: 'screen-recipe', purpose: 'Format the heading' }, entry: 'preview', nodes: [{ id: 'preview', type: 'computer-use', with: { target_app: 'Notes', goal: 'Format the heading' } }] } };
      return { runId: 'r1', kind: 'video', payload: { brief: { goal: 'Format the heading', seconds: 6, aspect: '16:9' }, scenes: [{ id: 'preview', shots: [{ id: 'screen', dur_s: 6, action: 'Notes — Format the heading', camera: { move: 'locked', lens: '35mm', framing: 'wide' } }] }] } };
    },
  };
  let view!: ReturnType<typeof create>;
  await act(async () => { view = create(<DaemonContext.Provider value={{ client } as never}><OutputCardView card={threeDoors} /></DaemonContext.Provider>); });
  for (const door of ['recipe', 'weave', 'video'] as const) {
    await act(async () => { await view.root.findByProps({ 'data-output-card-door': door }).props.onClick(); });
    expect(view.root.findByProps({ 'data-output-card-destination': door }).props['data-run-id']).toBe('r1');
  }
  await act(async () => { view.root.findByProps({ 'data-output-card-destination': 'video' }).props.onKeyDown({ key: 'Escape' }); });
  expect(view.root.findAllByProps({ 'data-output-card-destination': 'video' })).toHaveLength(0);
  failNext = true;
  await act(async () => { await view.root.findByProps({ 'data-output-card-door': 'recipe' }).props.onClick(); });
  expect(view.root.findAllByProps({ 'data-output-card-destination': 'recipe' })).toHaveLength(0);
  await act(async () => view.unmount());
});
