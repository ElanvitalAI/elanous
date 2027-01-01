import { expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { ChatQueueChips } from './ChatQueueChips';

test('empty queue has no chip row', async () => {
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(<ChatQueueChips queue={[]} onRemove={() => {}} onClear={() => {}} />); });
  expect(tree.toJSON()).toBeNull();
  await act(async () => { tree.unmount(); });
});

test('after Stop the same row counts what was not sent, and each message has Send and Remove', async () => {
  const did: string[] = [];
  const held = ['one', 'two'].map((text) => ({ key: text, text, onSend: () => { did.push(`send ${text}`); }, onRemove: () => { did.push(`remove ${text}`); } }));
  let tree!: ReactTestRenderer;
  const show = (queue: { id: number; text: string }[]) => <ChatQueueChips queue={queue} held={held} open onToggle={() => {}} onRemove={() => {}} onClear={() => did.push('all')} />;
  await act(async () => { tree = create(show([])); });
  const said = () => tree.root.findAll((node) => typeof node.type === 'string' && ['button', 'h2', 'span'].includes(node.type)).map((node) => node.children.join(''));
  expect(tree.root.findAllByProps({ 'data-elanous-chat-row': '' })).toHaveLength(1);
  expect(said()).toEqual(['Not sent 2', 'Not sent yet', 'Remove all', '1. one', 'Send', 'Remove', '2. two', 'Send', 'Remove']);
  tree.root.findByProps({ 'aria-label': 'Send 2' }).props.onClick();
  tree.root.findByProps({ 'aria-label': 'Remove unsent 1' }).props.onClick();
  expect(did).toEqual(['send two', 'remove one']);
  // A message that goes by itself is counted first; what was held stands under its own words.
  await act(async () => { tree.update(show([{ id: 1, text: 'new' }])); });
  expect(said().slice(0, 6)).toEqual(['Up next 1', 'What is sent next', 'Remove all', '1. new', 'Remove', 'Not sent yet']);
  await act(async () => { tree.unmount(); });
});

test('while an answer is written one row says so, counts what waits and stops it; the list opens over the conversation', async () => {
  const did: unknown[] = [];
  const queue = [{ id: 10, text: 'a long next message that is shown whole in the list' }, { id: 11, text: 'next' }];
  let tree!: ReactTestRenderer;
  const show = (open: boolean) => <ChatQueueChips queue={queue} turn={{ onStop: () => did.push('stop') }} open={open} onToggle={() => did.push('list')}
    onRemove={(id) => did.push(id)} onClear={() => did.push('all')} />;
  await act(async () => { tree = create(show(false)); });
  const press = (label: string) => tree.root.findAllByType('button').find((button) => button.children.join('') === label)!.props.onClick();
  expect(tree.root.findAllByProps({ 'data-elanous-chat-row': '' })).toHaveLength(1);
  // what is being done stands at the end of the talk; this row only keeps the mark the app reads before a restart
  expect(JSON.stringify(tree.toJSON())).not.toContain('Writing the answer');
  expect(tree.root.findAllByProps({ 'data-elanous-composer-streaming': '1' })).toHaveLength(1);
  expect(tree.root.findAllByType('li')).toEqual([]);
  press('Up next 2'); press('Stop');
  await act(async () => { tree.update(show(true)); });
  expect(tree.root.findAllByType('li').map((row) => row.findByType('span').children.join(''))).toEqual(['1. a long next message that is shown whole in the list', '2. next']);
  // The whole text, over as many lines as it needs.
  expect(tree.root.findAllByType('li').some((row) => row.findByType('span').props.className.includes('truncate'))).toBe(false);
  tree.root.findByProps({ 'aria-label': 'Remove 2' }).props.onClick();
  press('Remove all');
  expect(did).toEqual(['list', 'stop', 11, 'all']);
  await act(async () => { tree.unmount(); });
});
