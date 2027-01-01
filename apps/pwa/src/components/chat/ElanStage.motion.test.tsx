// DESKTOP-ELAN-STAGE — tile motions (petals · shake · collapse) and the still wires of §8a.
// Shared harness: ElanStage.browser-test-support.ts. Literal expectations (rule 11).
import { afterEach, expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { foldStage, stageWires, type StageLine } from '../../../../../src/work-canvas/elan-stage';
import { tileMotions, WireLayer } from './ElanStage';
import { LINES, onAVisiblePage, POLICY } from './ElanStage.browser-test-support';

onAVisiblePage();

let tree: ReactTestRenderer | undefined;
afterEach(async () => { if (tree) await act(async () => { tree!.unmount(); }); tree = undefined; });

test('tile motions: petals once per tile, the send-back shake waits for the pulse, collapse folds members into the captain', () => {
  const runs: Array<{ id: string; frames: Keyframe[]; opts: KeyframeAnimationOptions }> = [];
  const cancelled: string[] = [];
  const running: Animation[] = [];
  const el = (id: string, x: number) => ({
    animate: (frames: Keyframe[], opts: KeyframeAnimationOptions) => { runs.push({ id, frames, opts }); return { cancel: () => cancelled.push(id) } as unknown as Animation; },
    getBoundingClientRect: () => ({ left: x, top: 10, width: 100, height: 80 }),
  }) as unknown as HTMLElement;
  const tiles = new Map([['elan-captain', el('elan-captain', 0)], ['elan-mice', el('elan-mice', 200)], ['elan-design', el('elan-design', 400)]]);
  const petaled = new Set<string>();
  const e = (over: Record<string, unknown>) => ({ id: 1, seq: 1, count: 1, second: '', ...over }) as never;
  expect(tileMotions([e({ kind: 'bloom', ids: ['elan-captain', 'elan-mice', 'elan-design'] }), e({ kind: 'join', to: 'elan-mice' })], POLICY, tiles, 'elan-captain', petaled, running)).toBe(3);
  // the motions under way are kept, so Effects off / reduce-motion can cancel them
  running.forEach((a) => a.cancel());
  expect(cancelled).toEqual(['elan-captain', 'elan-mice', 'elan-design']);
  expect(runs.map((r) => `${r.id}:${r.opts.delay}`)).toEqual(['elan-captain:0', 'elan-mice:10', 'elan-design:20']);
  // the captain scales in place; members open from the captain's top-left corner
  expect(runs.map((r) => (r.frames[0] as { transform: string }).transform)).toEqual(['scale(0.5)', 'translate(-200px, 0px) scale(0.5)', 'translate(-400px, 0px) scale(0.5)']);
  runs.length = 0;
  expect(tileMotions([e({ kind: 'shake', from: 'elan-captain', to: 'elan-design' })], POLICY, tiles, 'elan-captain', petaled)).toBe(1);
  expect(runs[0]).toMatchObject({ id: 'elan-design', opts: { duration: 1, delay: 0.5 } });
  expect(runs[0]!.frames[1]).toEqual({ transform: 'translateX(-2px)' });
  runs.length = 0;
  expect(tileMotions([e({ kind: 'collapse', to: 'elan-captain', ids: ['elan-captain', 'elan-mice', 'elan-design'] })], POLICY, tiles, 'elan-captain', petaled)).toBe(2);
  expect(runs.map((r) => `${r.id}:${(r.frames[1] as { transform: string }).transform}`)).toEqual([
    'elan-mice:translate(-200px, 0px) scale(0.5)', 'elan-design:translate(-400px, 0px) scale(0.5)',
  ]);
  // Lines that move nothing in the grammar move no tile.
  runs.length = 0;
  expect(tileMotions([e({ kind: 'pulse', from: 'elan-mice', to: 'elan-design' }), e({ kind: 'checks', to: 'elan-captain' })], POLICY, tiles, 'elan-captain', petaled)).toBe(0);
  expect(runs).toEqual([]);
});

test('the still wires (§8a): a dashed wait · a question bubble · under reduce-motion the red send-back arrow with its reason', async () => {
  const run = foldStage(LINES.filter((l) => l.seq <= 123) as unknown as StageLine[], POLICY);
  const t = '2026-12-03T16:10:12.000Z';
  const more = foldStage([
    { seq: 124, at: t, organ: 'kd-event-prep', gen: 2, type: 'signal.sent', from: 'elan-promo', to: 'elan-design', kind: 'wait', node: 'promo-video', on: ['booth-3d-rework'], text: 'promo-video waits on booth-3d-rework' },
    { seq: 125, at: t, organ: 'kd-event-prep', gen: 2, type: 'signal.sent', from: 'elan-admin', to: 'elan-captain', kind: 'need', text: 'VAT included or not?' },
  ], POLICY, run);
  const rects = { 'elan-captain': { x: 10, y: 60, w: 300, h: 500 }, 'elan-mice': { x: 330, y: 60, w: 260, h: 160 }, 'elan-design': { x: 610, y: 60, w: 260, h: 160 }, 'elan-admin': { x: 330, y: 240, w: 260, h: 160 }, 'elan-promo': { x: 610, y: 240, w: 260, h: 160 } };
  const wiresOf = async (recent: boolean) => {
    await act(async () => { tree = create(<WireLayer wires={stageWires(more, POLICY, { recent })} rects={rects} state={more} policy={POLICY} />); });
    const out = tree!.root.findAll((n) => typeof n.type === 'string' && n.props['data-elanous-stage-wire'] !== undefined)
      .map((n) => `${n.props['data-elanous-stage-wire']}:${n.props['data-from']}>${n.props['data-to']}:${n.findAll((x) => x.type === 'path').map((x) => x.props.strokeDasharray ?? (x.props.fill === 'none' ? 'solid' : 'head')).join('+')}`);
    await act(async () => { tree!.unmount(); });
    tree = undefined;
    return out;
  };
  expect(await wiresOf(false)).toEqual(['wait:elan-promo>elan-design:6 5+head', 'question:elan-admin>elan-captain:4 4']);
  expect(await wiresOf(true)).toEqual([
    'wait:elan-promo>elan-design:6 5+head', 'question:elan-admin>elan-captain:4 4',
    'handoff:elan-design>elan-design:solid', 'signal:elan-captain>all:', 'reject:elan-captain>elan-design:solid+head',
  ]);
});
