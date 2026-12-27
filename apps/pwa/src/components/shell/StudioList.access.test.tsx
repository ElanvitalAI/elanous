import { expect, test } from 'bun:test';
import { act, create } from 'react-test-renderer';
import { StudioList } from './StudioList';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
test('a denied studio neither opens nor goes to the marketplace and explains why', async () => {
  const calls: string[] = [];
  let tree: ReturnType<typeof create>;
  await act(async () => { tree = create(<StudioList studios={[
    { id: 'denied', name: { en: 'Denied' }, missingPacks: [], accessDecision: { allowed: false, state: 'open', reason: 'Company workspace only.' } },
    { id: 'missing', name: { en: 'Missing' }, missingPacks: ['pack'], accessDecision: { allowed: false, state: 'preview', reason: 'Not available.' } },
    { id: 'open', name: { en: 'Open' }, missingPacks: [], accessDecision: { allowed: true, state: 'open' } },
  ]} onOpen={row => calls.push(`open:${row.id}`)} onGet={row => calls.push(`get:${row.id}`)} />); });
  for (const id of ['denied', 'missing', 'open']) {
    const button = tree!.root.findByProps({ 'data-studio': id });
    expect(button.props.disabled).toBe(id !== 'open');
    await act(async () => button.props.onClick());
  }
  expect(calls).toEqual(['open:open']);
  expect(JSON.stringify(tree!.toJSON())).toContain('Company workspace only.');
  expect(JSON.stringify(tree!.toJSON())).toContain('Not available.');
  await act(async () => tree!.unmount());
});
