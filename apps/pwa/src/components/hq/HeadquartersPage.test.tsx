import { afterEach, expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { DecisionCard } from '@/components/decisions/DecisionCard';
import type { DaemonClient } from '@/lib/daemon-client';
import { HeadquartersEntry } from './HeadquartersEntry';
import { HeadquartersPage } from './HeadquartersPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const oldDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
let tree: ReactTestRenderer | undefined;
afterEach(async () => {
  if (tree) await act(async () => tree!.unmount());
  tree = undefined;
  if (oldDocument) Object.defineProperty(globalThis, 'document', oldDocument);
  else delete (globalThis as { document?: Document }).document;
});

const card = (id: string, tier?: string) => ({ id, title: id, situation: '', options: [{ id: 'yes', label: 'Go' }], recommendation: { option: 'yes', why: 'w' }, ...(tier ? { tier } : {}) });

async function mount(headquarters: boolean, hold?: Promise<void>) {
  Object.defineProperty(globalThis, 'document', { configurable: true, value: Object.assign(new EventTarget(), { hidden: false }) });
  const asked: string[] = [];
  let posted = false;
  const client = { fetchResponse: async (path: string, init?: RequestInit) => {
    asked.push(path);
    if (path === '/v1/graph-approvals') return Response.json({ items: [] });
    if (init?.method === 'POST') { posted = true; return Response.json({}); }
    // A list read that began before the answer still names the card.
    if (posted) await hold;
    return Response.json({ headquarters, decisions: [card('one'), card('council', 'delegated')] });
  } } as DaemonClient;
  const daemon = { client, config: { baseUrl: '', token: '', provider: '' }, sessionId: 's', setSessionId: () => {}, setConfig: () => {} };
  await act(async () => { tree = create(<DaemonContext.Provider value={daemon}><HeadquartersEntry variant="row" /><HeadquartersPage /></DaemonContext.Provider>); });
  return { root: tree!.root, asked };
}

test('a screen that is not the headquarters owner\'s has no entry, no cards and asks for no approvals', async () => {
  const { root, asked } = await mount(false);
  expect(root.findAll((node) => node.props?.['data-elanous-hq-entry'] !== undefined)).toHaveLength(0);
  expect(root.findAllByType(DecisionCard)).toHaveLength(0);
  expect(asked).not.toContain('/v1/graph-approvals');
});

test('the council\'s card is left out, and an answered card leaves before the next list read returns', async () => {
  const { root } = await mount(true, new Promise<void>(() => {}));
  expect(root.findAllByType(DecisionCard).map((node) => node.props.decision.id)).toEqual(['one']);
  expect(root.findByProps({ 'data-elanous-hq-entry': 'row', href: '/headquarters' }).props['aria-label']).toContain('1');
  await act(async () => { root.findByType(DecisionCard).findByType('button').props.onClick(); });
  expect(root.findAllByType(DecisionCard)).toHaveLength(0);
});

test('another connection is read at once while a screen of the last one is still up', async () => {
  await mount(false);
  const left = tree!;
  tree = undefined;
  const { root } = await mount(true);
  expect(root.findAllByType(DecisionCard).map((node) => node.props.decision.id)).toEqual(['one']);
  await act(async () => left.unmount());
});
