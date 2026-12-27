import { expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { StyleGuideReview, type StyleGuideRef } from './StyleGuideReview';

test('finds and selects a confirmed version for a use and clears it on change', async () => {
  const selected: (StyleGuideRef | null)[] = [];
  const requests: unknown[] = [];
  const client = { fetchResponse: async (_url: string, init?: RequestInit) => {
    requests.push(JSON.parse(String(init?.body)));
    return Response.json({ ok: true, guides: [{ hash: 'confirmed-1', text: 'Use coral.' }] });
  } };
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(<StyleGuideReview client={client} onSelect={ref => selected.push(ref)} />); });
  await act(async () => { tree.root.findByProps({ 'aria-label': 'Style guide use' }).props.onChange({ target: { value: 'newsletter' } }); });
  await act(async () => { await tree.root.findAllByType('button').find(button => button.props.children === 'Find confirmed guides')!.props.onClick(); });
  expect(requests).toEqual([{ action: 'list-style-guides', use: 'newsletter' }]);
  expect(JSON.stringify(tree.toJSON())).toContain('Use coral.');
  await act(async () => { tree.root.findAllByType('button').find(button => button.props.children === 'Use this version')!.props.onClick(); });
  expect(selected.at(-1)).toEqual({ use: 'newsletter', hash: 'confirmed-1' });
  await act(async () => { tree.root.findByProps({ 'aria-label': 'Style guide use' }).props.onChange({ target: { value: 'poster' } }); });
  expect(selected.at(-1)).toBeNull();
  expect(JSON.stringify(tree.toJSON())).not.toContain('Use coral.');
  await act(async () => tree.unmount());
});

test('shows a discovery failure instead of an empty success', async () => {
  const selected: (StyleGuideRef | null)[] = [];
  const client = { fetchResponse: async () => Response.json({ ok: false, reason: 'guide-unavailable' }, { status: 400 }) };
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(<StyleGuideReview client={client} onSelect={ref => selected.push(ref)} />); });
  await act(async () => { tree.root.findByProps({ 'aria-label': 'Style guide use' }).props.onChange({ target: { value: 'newsletter' } }); });
  await act(async () => { await tree.root.findAllByType('button').find(button => button.props.children === 'Find confirmed guides')!.props.onClick(); });
  expect(JSON.stringify(tree.toJSON())).toContain('guide-unavailable');
  expect(JSON.stringify(tree.toJSON())).not.toContain('No confirmed guides for this use.');
  expect(selected.at(-1)).toBeNull();
  await act(async () => tree.unmount());
});

test('shows saved bytes before a member confirms and clears selection when edited', async () => {
  const actions: string[] = [];
  const selected: (StyleGuideRef | null)[] = [];
  let allow = false;
  const client = { fetchResponse: async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)); actions.push(body.action);
    expect(init?.credentials).toBe('include');
    if (body.action === 'save-style-guide') return Response.json({ ok: true, hash: 'version-1' });
    if (body.action === 'read-style-guide') return Response.json({ ok: true, text: 'Use coral.' });
    return allow ? Response.json({ ok: true }) : Response.json({ ok: false, reason: 'member-connection-required' }, { status: 401 });
  } };
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(<StyleGuideReview client={client} onSelect={ref => selected.push(ref)} />); });
  expect(JSON.stringify(tree.toJSON())).not.toContain('Confirm this version');
  await act(async () => { tree.root.findByProps({ 'aria-label': 'Style guide use' }).props.onChange({ target: { value: 'newsletter' } }); });
  await act(async () => { tree.root.findByProps({ 'aria-label': 'Style guide text' }).props.onChange({ target: { value: 'Use coral.' } }); });
  await act(async () => { await tree.root.findAllByType('button').find(button => button.props.children === 'Review saved guide')!.props.onClick(); });
  expect(actions).toEqual(['save-style-guide', 'read-style-guide']);
  expect(JSON.stringify(tree.toJSON())).toContain('Use coral.');
  expect(JSON.stringify(tree.toJSON())).toContain('version-1');
  await act(async () => { await tree.root.findAllByType('button').find(button => button.props.children === 'Confirm this version')!.props.onClick(); });
  expect(selected.at(-1)).toBeNull();
  expect(JSON.stringify(tree.toJSON())).toContain('member-connection-required');
  allow = true;
  await act(async () => { await tree.root.findAllByType('button').find(button => button.props.children === 'Confirm this version')!.props.onClick(); });
  expect(selected.at(-1)).toEqual({ use: 'newsletter', hash: 'version-1' });
  await act(async () => { tree.root.findByProps({ 'aria-label': 'Style guide text' }).props.onChange({ target: { value: 'New version' } }); });
  expect(selected.at(-1)).toBeNull();
  expect(JSON.stringify(tree.toJSON())).not.toContain('Confirm this version');
  await act(async () => tree.unmount());
});
