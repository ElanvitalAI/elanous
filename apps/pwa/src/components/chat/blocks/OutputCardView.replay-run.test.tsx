import { expect, test } from 'bun:test';
import { act, create } from 'react-test-renderer';
import { OutputCardView } from './OutputCardView';
import type { OutputCard } from '@/lib/output-card';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const card = (run: string) => ({
  kind: 'rtcu.output-card@1', status: 'done', title: run, app: 'Notes', result: 'Done',
  ref: { graph: 'chat', run, node: 'hand' }, irreversible: [], buttons: [],
  evidence: { mode: 'dry-run', steps: 1, frameHashes: [], stepLines: ['recorded'], stopReason: 'done', startedAt: null, endedAt: null },
  replay: { label: '과정 보기', href: '' }, focus: { before: 'a', after: 'a', changed: false },
} as unknown as OutputCard);

test('returning to run A after switching to B does not reopen its replay', async () => {
  let tree!: ReturnType<typeof create>;
  await act(async () => { tree = create(<OutputCardView card={card('A')} />); });
  await act(async () => { tree.root.findByProps({ 'data-output-card-replay': true }).props.onClick(); });
  expect(tree.root.findAllByProps({ 'data-view-kind': 'rtcu-replay' })).toHaveLength(1);
  await act(async () => { tree.update(<OutputCardView card={card('B')} />); });
  expect(tree.root.findAllByProps({ 'data-view-kind': 'rtcu-replay' })).toHaveLength(0);
  await act(async () => { tree.update(<OutputCardView card={card('A')} />); });
  expect(tree.root.findAllByProps({ 'data-view-kind': 'rtcu-replay' })).toHaveLength(0);
  await act(async () => { tree.root.findByProps({ 'data-output-card-replay': true }).props.onClick(); });
  expect(tree.root.findAllByProps({ 'data-view-kind': 'rtcu-replay' })).toHaveLength(1);
  await act(async () => tree.unmount());
});
