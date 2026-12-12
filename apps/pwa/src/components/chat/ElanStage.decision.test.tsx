// DESKTOP-ELAN-STAGE — the asking tile's decision card (organ ⊕ node match against the open-decisions ledger).
// Shared harness: ElanStage.browser-test-support.ts. Literal expectations (rule 11).
import { afterEach, expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { ElanStage } from './ElanStage';
import { daemonOf, fakeDaemon, KD_OPEN, page, tiles } from './ElanStage.browser-test-support';

let tree: ReactTestRenderer | undefined;
afterEach(async () => { if (tree) await act(async () => { tree!.unmount(); }); tree = undefined; });

test('the asking tile carries the one decision card when the ledger has the ask (organ ⊕ node)', async () => {
  const d = fakeDaemon();
  const decision = {
    id: 'D-STAGE-1', title: 'Which part of the booth image should change?', situation: 'Design Elan waits',
    options: [{ id: 'colour', label: 'Colour' }, { id: 'logo', label: 'Logo' }], recommendation: { option: 'logo', why: 'brand first' },
    ask: { organ: 'kd-event-prep', node: 'edit-request' },
  };
  const client = Object.assign(d.client, {
    fetchResponse: async (path: string) => (path === '/v1/decisions?status=open'
      ? new Response(JSON.stringify({ decisions: [decision] }), { status: 200 })
      : new Response('{}', { status: 404 })),
  });
  const daemon = daemonOf(client);
  await act(async () => {
    tree = create(<DaemonContext.Provider value={daemon}><ElanStage project="kd-event-prep"><p data-chat>conversation</p></ElanStage></DaemonContext.Provider>);
    await new Promise((r) => setTimeout(r, 5));
  });
  const root = tree!.root;
  await d.release(KD_OPEN);
  await d.release(page(1, 50));
  const design = tiles(root).find((n) => n.props['data-elanous-stage-tile'] === 'elan-design')!;
  const card = design.findAll((n) => typeof n.type === 'string' && n.props['data-elanous-hitl-card'] === 'D-STAGE-1');
  expect(card.length).toBe(1);
  expect(card[0]!.props['data-state']).toBe('open');
  const buttons = design.findAll((n) => typeof n.type === 'string' && n.props['data-elanous-hitl-option'] !== undefined).map((n) => n.props['data-elanous-hitl-option']);
  expect(buttons).toEqual(['colour', 'logo']);
  // only the asking tile carries it
  const others = tiles(root).filter((n) => n.props['data-elanous-stage-tile'] !== 'elan-design');
  expect(others.flatMap((t) => t.findAll((n) => typeof n.type === 'string' && n.props['data-elanous-hitl-card'] !== undefined)).length).toBe(0);
});
