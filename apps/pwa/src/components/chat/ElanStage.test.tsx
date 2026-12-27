// DESKTOP-ELAN-STAGE — the chat's stage component against a fake daemon that hands out the KD real4 run (170 organ-event@1
// lines) page by page, the way the long-polls would. Literal expectations (rule 11).
// This file: the feed lifecycle (bloom → ask → send-back → fold, and the late lesson). The shared harness is
// ElanStage.browser-test-support.ts; decision card · tile motions/wires · desktop stage-link live in ElanStage.<feature>.test.tsx.
import { afterEach, expect, it, test } from 'bun:test';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { ElanStage } from './ElanStage';
import { foldStage } from '../../../../../src/work-canvas/elan-stage';
import { daemonOf, fakeDaemon, KD_OPEN, page, statusOf, tiles, POLICY } from './ElanStage.browser-test-support';

let tree: ReactTestRenderer | undefined;
afterEach(async () => { if (tree) await act(async () => { tree!.unmount(); }); tree = undefined; });

it('stage orchestration delegates the feed and visual effects', async () => {
  const source = await Bun.file(new URL('./ElanStage.tsx', import.meta.url)).text();
  const dependencies = new Bun.Transpiler({ loader: 'tsx' }).scanImports(source).map(({ path }) => path);
  expect(dependencies).toContain('./use-elan-stage-feed');
  expect(dependencies).toContain('./ElanStageEffects');
});

it('a live organ for another project leaves the conversation in place', async () => {
  const d = fakeDaemon();
  await act(async () => {
    tree = create(
      <DaemonContext.Provider value={daemonOf(d.client)}>
        <ElanStage project="unrelated-project"><p data-chat>conversation</p></ElanStage>
      </DaemonContext.Provider>,
    );
  });
  await d.release(KD_OPEN);

  const root = tree!.root;
  expect(tiles(root)).toHaveLength(0);
  expect(root.findAll((node) => node.props['data-chat'] !== undefined)).toHaveLength(1);
  expect(d.asked).not.toContainEqual(expect.stringContaining('/events'));
});

test('the chat blooms into five Elan tiles, shows the ask and the send-back, then folds back with the shelf count', async () => {
  const d = fakeDaemon();
  const daemon = daemonOf(d.client);
  await act(async () => {
    tree = create(<DaemonContext.Provider value={daemon}><ElanStage project="kd-event-prep"><p data-chat>conversation</p></ElanStage></DaemonContext.Provider>);
    await new Promise((r) => setTimeout(r, 5));
  });
  const root = tree!.root;
  // No organ yet: the chat is just the chat, and the stage waits on the organs list (one long-poll).
  expect(tiles(root).length).toBe(0);
  expect(d.asked).toEqual(['/v1/work/stage-policy', '/v1/organs', '/v1/organs?after=0&waitMs=25000']);

  await d.release(KD_OPEN);
  expect(d.asked[3]).toBe('/v1/organs/kd-event-prep/events?after=0&waitMs=25000');

  await d.release(page(1, 50));
  expect(tiles(root).map((n) => n.props['data-elanous-stage-tile'])).toEqual(['elan-captain', 'elan-mice', 'elan-design', 'elan-admin', 'elan-promo']);
  expect(statusOf(root, 'elan-design')).toBe('needs-you');
  expect(root.findAll((n) => n.props['data-elanous-stage-ask'] !== undefined).length).toBe(1);
  // the conversation continues inside the captain tile
  const captain = tiles(root).find((n) => n.props['data-captain'] !== undefined)!;
  expect(captain.findAll((n) => n.props['data-chat'] !== undefined).length).toBe(1);
  expect(d.asked[4]).toBe('/v1/organs/kd-event-prep/events?after=50&waitMs=25000');

  await d.release(page(51, 123));
  expect(statusOf(root, 'elan-design')).toBe('rework');
  expect(root.findAll((n) => n.props['data-elanous-stage-ask'] !== undefined).length).toBe(0);
  // the interaction timeline at the bottom: the last five Elan ↔ Elan lines, newest last (ELAN-STAGE-UX §8a)
  const timeline = root.find((n) => n.props['data-elanous-stage-timeline'] !== undefined);
  const entries = timeline.findAll((n) => typeof n.type === 'string' && n.props['data-seq'] !== undefined);
  const text0 = (n: ReactTestInstance | string): string => (typeof n === 'string' ? n : n.children.map(text0).join(''));
  expect(entries.map((n) => `${n.props['data-seq']}:${n.props['data-kind']}:${text0(n)}`)).toEqual([
    '58:handoff:Design: booth-v2.png → its next step',
    '59:handoff:Design → Promo: booth-v2.png handed over',
    '67:handoff:Design: layout.json → its next step',
    '117:signal:Captain → all: fix · Zone: has led: missing ≠ …',
    '123:reject:Captain → Design: sent back — Zone: has led',
  ]);

  await d.release(page(124, 170, true));
  // the tiles stay for the collapse effect (1 ms in this policy), then the conversation is alone again
  await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  expect(tiles(root).length).toBe(0);
  const summary = root.find((n) => n.props['data-elanous-stage-summary'] !== undefined);
  const text = (n: ReactTestInstance | string): string => (typeof n === 'string' ? n : n.children.map(text).join(''));
  expect(text(summary)).toContain('Organ dissolved');
  expect(text(summary)).toContain('20 artifacts on the');
  // the run's newest artifacts gather in the summary as chips (grammar.summaryChipsMax = 5 in this policy)
  const chips = root.find((n) => n.props['data-elanous-stage-summary-chips'] !== undefined);
  expect(chips.children.length).toBe(5);
  expect(root.findAll((n) => n.props['data-chat'] !== undefined).length).toBe(1);
  // CUSTOMER-A 예행 4 — the owner closes the summary so it no longer covers the conversation; the chat stays
  await act(async () => { root.find((n) => n.props['data-elanous-stage-summary-close'] !== undefined).props.onClick(); });
  expect(root.findAll((n) => n.props['data-elanous-stage-summary'] !== undefined).length).toBe(0);
  expect(root.findAll((n) => n.props['data-chat'] !== undefined).length).toBe(1);
  // a dissolved organ is read until an empty page (its runner may still append memory.saved) ...
  expect(d.asked[d.asked.length - 1]).toBe('/v1/organs/kd-event-prep/events?after=170&waitMs=25000');
  await d.release({ organ: 'kd-event-prep', gen: 2, events: [], done: true, lastSeq: 170 });
  // ... then the stage goes back to waiting for the next organ of this project
  expect(d.asked[d.asked.length - 1]).toBe('/v1/organs?after=1&waitMs=25000');
});

test('the lesson still lands when memory.saved is appended after the organ read came back empty', async () => {
  const d = fakeDaemon();
  const daemon = daemonOf(d.client);
  await act(async () => {
    tree = create(<DaemonContext.Provider value={daemon}><ElanStage project="kd-event-prep"><p data-chat>conversation</p></ElanStage></DaemonContext.Provider>);
    await new Promise((r) => setTimeout(r, 5));
  });
  const root = tree!.root;
  const text = (n: ReactTestInstance | string): string => (typeof n === 'string' ? n : n.children.map(text).join(''));
  await d.release(KD_OPEN);
  await d.release(page(1, 168, true));
  await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  // the runner has not appended its lesson yet: the read after the dissolve is empty → back to the list
  await d.release({ organ: 'kd-event-prep', gen: 2, events: [], done: true, lastSeq: 168 });
  expect(d.asked[d.asked.length - 1]).toBe('/v1/organs?after=1&waitMs=25000');
  expect(text(root.find((n) => n.props['data-elanous-stage-summary'] !== undefined))).not.toContain('Lesson saved');
  // memory.saved lands: the list wakes with the dissolved organ one line further → the tail is read once and folded
  await d.release({ organs: [{ organ: 'kd-event-prep', project: 'kd-event-prep', title: null, gen: 2, lastSeq: 170, lastAt: '2026-12-03T16:13:03.270Z', dissolved: true }], version: 2 });
  expect(d.asked[d.asked.length - 1]).toBe('/v1/organs/kd-event-prep/events?after=168&waitMs=25000');
  await d.release(page(169, 170, true));
  expect(text(root.find((n) => n.props['data-elanous-stage-summary'] !== undefined))).toContain('Lesson saved: 17 done · 0 left over');
  expect(d.asked[d.asked.length - 1]).toBe('/v1/organs?after=2&waitMs=25000');
});

test('a captainless union replay draws its actual members without inventing a captain', async () => {
  const state = foldStage([
    { seq: 1, organ: 'run-1', gen: 1, type: 'organ.formed', title: 'Union' },
    { seq: 2, organ: 'run-1', gen: 1, type: 'member.joined', member: { id: 'reader-a' } },
    { seq: 3, organ: 'run-1', gen: 1, type: 'member.joined', member: { id: 'reader-b' } },
  ], POLICY);
  await act(async () => { tree = create(<ElanStage project={null} replay={{ state, policy: POLICY }} />); });
  expect(tiles(tree!.root).map(n => n.props['data-elanous-stage-tile'])).toEqual(['reader-a', 'reader-b']);
  expect(tiles(tree!.root).some(n => n.props['data-captain'] !== undefined)).toBe(false);
});
