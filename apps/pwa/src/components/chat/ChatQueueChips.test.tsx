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

test('while an answer is written one row says so, counts what waits and stops it; the list opens over the conversation', async () => {
  const did: unknown[] = [];
  const queue = [{ id: 10, text: 'a long next message that is shown whole in the list' }, { id: 11, text: 'next' }];
  let tree!: ReactTestRenderer;
  const show = (open: boolean) => <ChatQueueChips queue={queue} turn={{ onStop: () => did.push('stop') }} open={open} onToggle={() => did.push('list')}
    onRemove={(id) => did.push(id)} onClear={() => did.push('all')} />;
  await act(async () => { tree = create(show(false)); });
  const press = (label: string) => tree.root.findAllByType('button').find((button) => button.children.join('') === label)!.props.onClick();
  expect(tree.root.findAllByProps({ 'data-elanous-chat-row': '' })).toHaveLength(1);
  expect(JSON.stringify(tree.toJSON())).toContain('Writing the answer');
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

test('chat work shows tool states and available summaries alongside the queue', async () => {
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(<ChatQueueChips queue={[]} onRemove={() => {}} onClear={() => {}} messages={[
    { id: 'answer', role: 'assistant', text: '', timestamp: 1, blocks: [
      { kind: 'tool_use', id: 'helper', name: 'Agent', status: 'running' },
      { kind: 'tool_use', id: 'command', name: 'Bash', status: 'done', summary: 'Output ready' },
      { kind: 'tool_use', id: 'mission', name: 'Mission', status: 'error', summary: 'Failed' },
    ] },
  ]} />); });
  const rows = tree.root.findAllByType('li').map(row => row.findAllByType('span').map(span => span.children.join('')).join(''));
  expect(rows).toEqual(['Agent · Running', 'Bash · Done · Output ready', 'Mission · It did not work · Failed']);
  await act(async () => { tree.unmount(); });
});
