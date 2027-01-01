// DESKTOP-ELAN-STAGE — the chat's stage component against a fake daemon that hands out the demo real4 run (170 organ-event@1
// lines) page by page, the way the long-polls would. Literal expectations (rule 11).
// This file: the feed lifecycle (bloom → ask → send-back → fold, and the late lesson). The shared harness is
// ElanStage.browser-test-support.ts; decision card · tile motions/wires · desktop stage-link live in ElanStage.<feature>.test.tsx.
import { afterEach, expect, it, test } from 'bun:test';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { ElanStage } from './ElanStage';
import { foldStage } from '../../../../../src/work-canvas/elan-stage';
import { daemonOf, fakeDaemon, onAVisiblePage, page, POLICY, statusOf, tiles } from './ElanStage.browser-test-support';

onAVisiblePage();

let tree: ReactTestRenderer | undefined;
afterEach(async () => { if (tree) await act(async () => { tree!.unmount(); }); tree = undefined; });

it('stage orchestration delegates the feed and visual effects', async () => {
  const source = await Bun.file(new URL('./ElanStage.tsx', import.meta.url)).text();
  const dependencies = new Bun.Transpiler({ loader: 'tsx' }).scanImports(source).map(({ path }) => path);
  expect(dependencies).toContain('./use-elan-stage-feed');
  expect(dependencies).toContain('./ElanStageEffects');
});

it('an organ that works leaves the conversation in place until its stage is opened, and «Back to the chat» closes it', async () => {
  const d = fakeDaemon();
  const show = (organ: string | null, onClose = () => {}) => <DaemonContext.Provider value={daemonOf(d.client)}>
    <ElanStage organ={organ} onClose={onClose}><p data-chat>conversation</p></ElanStage></DaemonContext.Provider>;
  await act(async () => { tree = create(show(null)); });
  expect(tiles(tree!.root)).toHaveLength(0);
  expect(d.asked).toEqual([]);
  let closed = 0;
  await act(async () => { tree!.update(show('kd-event-prep', () => { closed += 1; })); });
  await d.release(page(1, 50));
  expect(tiles(tree!.root)).toHaveLength(5);
  await act(async () => { tree!.root.find((n) => n.props['data-elanous-stage-close'] !== undefined).props.onClick(); });
  expect(closed).toBe(1);
  await act(async () => { tree!.update(show(null)); });
  expect(tiles(tree!.root)).toHaveLength(0);
  expect(tree!.root.findAll((node) => node.props['data-chat'] !== undefined)).toHaveLength(1);
});

test('the chat blooms into five Elan tiles, shows the ask and the send-back, then folds back into the chat', async () => {
  const d = fakeDaemon();
  const daemon = daemonOf(d.client);
  let closed = 0;
  await act(async () => {
    tree = create(<DaemonContext.Provider value={daemon}><ElanStage organ="kd-event-prep" onClose={() => { closed += 1; }}><p data-chat>conversation</p></ElanStage></DaemonContext.Provider>);
    await new Promise((r) => setTimeout(r, 5));
  });
  const root = tree!.root;
  // The first line has not come yet: the chat is just the chat.
  expect(tiles(root).length).toBe(0);
  expect(d.asked).toEqual(['/v1/work/stage-policy', '/v1/organs/kd-event-prep/events?after=0&waitMs=25000']);

  await d.release(page(1, 50));
  expect(tiles(root).map((n) => n.props['data-elanous-stage-tile'])).toEqual(['elan-captain', 'elan-mice', 'elan-design', 'elan-admin', 'elan-promo']);
  expect(statusOf(root, 'elan-design')).toBe('needs-you');
  expect(root.findAll((n) => n.props['data-elanous-stage-ask'] !== undefined).length).toBe(1);
  // the conversation continues inside the captain tile
  const captain = tiles(root).find((n) => n.props['data-captain'] !== undefined)!;
  expect(captain.findAll((n) => n.props['data-chat'] !== undefined).length).toBe(1);
  expect(d.asked[2]).toBe('/v1/organs/kd-event-prep/events?after=50&waitMs=25000');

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
    '117:signal:Captain → everyone: fix · Zone: has led: missing ≠ …',
    '123:reject:Captain → Design: sent back — Zone: has led',
  ]);

  await d.release(page(124, 170, true));
  // the tiles stay for the collapse effect (1 ms in this policy), then the conversation is alone again
  await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  expect(tiles(root).length).toBe(0);
  expect(root.findAll((n) => n.props['data-chat'] !== undefined).length).toBe(1);
  expect(closed).toBe(1);
  // a dissolved organ is read until an empty page (its runner may still append memory.saved), then no more
  expect(d.asked[d.asked.length - 1]).toBe('/v1/organs/kd-event-prep/events?after=170&waitMs=25000');
  await d.release({ organ: 'kd-event-prep', gen: 2, events: [], done: true, lastSeq: 170 });
  expect(d.asked).toHaveLength(5);
});

test('a captainless union replay draws its actual members without inventing a captain', async () => {
  const state = foldStage([
    { seq: 1, organ: 'run-1', gen: 1, type: 'organ.formed', title: 'Union' },
    { seq: 2, organ: 'run-1', gen: 1, type: 'member.joined', member: { id: 'reader-a' } },
    { seq: 3, organ: 'run-1', gen: 1, type: 'member.joined', member: { id: 'reader-b' } },
  ], POLICY);
  await act(async () => { tree = create(<ElanStage replay={{ state, policy: POLICY }} />); });
  expect(tiles(tree!.root).map(n => n.props['data-elanous-stage-tile'])).toEqual(['reader-a', 'reader-b']);
  expect(tiles(tree!.root).some(n => n.props['data-captain'] !== undefined)).toBe(false);
});

test('a tile says what its step does right now, only while it works and only when the step has such a sentence', async () => {
  const state = foldStage([
    { seq: 1, organ: 'run-1', gen: 1, type: 'organ.formed', title: 'Union' },
    { seq: 2, organ: 'run-1', gen: 1, type: 'member.joined', member: { id: 'reader-a' } },
    { seq: 3, organ: 'run-1', gen: 1, type: 'member.joined', member: { id: 'reader-b' } },
    { seq: 4, organ: 'run-1', gen: 1, type: 'node.started', elan: 'reader-a', node: 'read' },
    { seq: 5, organ: 'run-1', gen: 1, type: 'node.started', elan: 'reader-b', node: 'count' },
  ], POLICY);
  const tilesNow = { ...state.tiles, 'reader-a': { ...state.tiles['reader-a']!, doing: 'Reading the papers' } };
  await act(async () => { tree = create(<ElanStage replay={{ state: { ...state, tiles: tilesNow }, policy: POLICY }} />); });
  expect(tree!.root.findAll((n) => n.props['data-elanous-stage-doing'] !== undefined).map((n) => n.children.join(''))).toEqual(['Reading the papers']);
});
