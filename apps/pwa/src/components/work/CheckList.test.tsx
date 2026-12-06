// COPILOT-ABSORB ③ — the one checklist: ○ not checked yet · ✓ lit when a round passes it · ✗ with its reason · «n of m pass».
import { afterEach, expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { CheckList, checkCount } from './CheckList';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let tree: ReactTestRenderer | undefined;
afterEach(async () => { if (tree) await act(async () => tree!.unmount()); tree = undefined; });

const items = [
  { id: 'c1', label: 'report.md exists', ok: true },
  { id: 'c2', label: 'a total per region', ok: false, detail: 'east is missing' },
  { id: 'c3', label: 'a title line', ok: null },
];

test('each check shows its state, the count lights only passed checks, a failed check keeps its reason', async () => {
  await act(async () => { tree = create(<CheckList items={items} surface="work" />); });
  const section = tree!.root.find((n) => n.props['data-elanous-checklist'] === 'work');
  expect([section.props['data-checks-done'], section.props['data-checks-total']]).toEqual([1, 3]);
  expect(tree!.root.findAll((n) => n.type === 'li').map((n) => n.props['data-elanous-check'])).toEqual(['pass', 'fail', 'open']);
  expect(JSON.stringify(tree!.toJSON())).toContain('east is missing');
  expect(checkCount([])).toEqual({ done: 0, total: 0 });
});

test('the compact list (the captain tile) keeps a failed check\'s reason too', async () => {
  await act(async () => { tree = create(<CheckList items={items} compact surface="stage" />); });
  expect(tree!.root.findAll((n) => n.props['data-elanous-check-reason'] !== undefined).map((n) => n.props.title)).toEqual(['east is missing']);
});

test('no checks = nothing drawn (a stage without a checklist stays as it was)', async () => {
  await act(async () => { tree = create(<CheckList items={[]} surface="stage" />); });
  expect(tree!.toJSON()).toBeNull();
});

test('each state is read out, not only drawn (screen readers)', async () => {
  await act(async () => { tree = create(<CheckList items={items} surface="work" />); });
  expect(tree!.root.findAll((n) => n.type === 'span' && n.props.className === 'sr-only').map((n) => n.props.children)).toEqual(['Passed: ', 'Failed: ', 'Not checked yet: ']);
});
