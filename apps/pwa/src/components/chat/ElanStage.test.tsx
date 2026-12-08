// DESKTOP-ELAN-STAGE — the chat's stage component against a fake daemon that hands out the KD real4 run (170 organ-event@1
// lines) page by page, the way the long-polls would. Literal expectations (rule 11).
import { afterEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import type { DaemonClient } from '@/lib/daemon-client';
import type { StagePolicy } from '../../../../../src/work-canvas/elan-stage';
import { ElanStage, tileMotions, WireLayer } from './ElanStage';
import { foldStage, stageWires, type StageLine } from '../../../../../src/work-canvas/elan-stage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// The tile's decision card shares the page's open-decisions poll (hitl-store), which listens for the page coming back to
// the front — a visible page with no events is all it needs here (no `window`: the stage keeps its no-DOM paths).
(globalThis as { document?: unknown }).document ??= { hidden: false, addEventListener: () => {}, removeEventListener: () => {} };
let tree: ReactTestRenderer | undefined;
afterEach(async () => { if (tree) await act(async () => { tree!.unmount(); }); tree = undefined; });

const POLICY: StagePolicy = {
  // 출처: 내부 문서 `ELAN-STAGE-UX` §4 — the test's own literal policy (rule 11), not the YAML
  tiles: { membersMax: 6, focusKeys: 9, lastLineMax: 80, tickerMax: 4, progress: { start: 0.1, step: 0.2, cap: 0.9 } },
  bodies: { labels: { 'child-harness': 'Child harness', resident: 'In process' }, fromRoute: { acp: 'child-harness' }, captain: 'resident' },
  effects: {
    burstPerSecond: 8, keep: 64, staggerMs: 100, rippleRings: 3,
    // 출처: 내부 문서 `ELAN-STAGE-UX` §4 — literal pulse sizes of the test
    pulse: { base: 2.5, perLog2: 0.7, minSize: 3, maxSize: 8 },
    durationsMs: { bloom: 1, join: 1, pulse: 1, fly: 1, ripple: 1, beam: 1, divide: 1, checks: 1, flash: 1, shelf: 1, autopsy: 1, collapse: 1, decision: 1, shake: 1, handoff: 1, question: 1, answer: 1, reject: 1, wait: 1, signal: 1 },
  },
  feed: { retryMs: 1000 },
  // 출처: 내부 문서 `ELAN-STAGE-UX` §4 — the test's own literal link numbers (rule 11)
  link: { sideMinWidthPx: 1200, sideWidthPct: 40, flashMs: 500, embedQuery: { embed: 'stage' } },
  colors: { fail: '#e95047', ask: '#e2412f', ok: '#1f9d6a', doctor: '#6b4bd0', down: '#7a8196', captainGlow: '#5b5bd6', fallback: '#3f4a6b' },
  nodeKinds: { kinds: ['llm', 'code', 'decision', 'verify', 'human', 'unit', 'autopsy'], toolKind: { judge: 'verify', 'llm-decision': 'decision', 'llm+tool': 'llm' } },
  // 출처: 내부 문서 `ELAN-STAGE-UX` §8 — the test's own literal grammar (rule 11): every kind on
  grammar: {
    kinds: { goal: true, bloom: true, join: true, crown: true, fly: true, pulse: true, flash: true, ripple: true, ask: true, reply: true, checks: true, beam: true, divide: true, autopsy: true, shelf: true, done: true, collapse: true, decision: true, shake: true, handoff: true, question: true, answer: true, reject: true, wait: true, signal: true },
    petals: { fromScale: 0.5, staggerMs: 10 }, foldBack: { toScale: 0.5 }, shake: { px: 2 }, assignChipsMax: 4, decisionLabelMax: 50, summaryChipsMax: 5,
    interactions: { timelineMax: 5, wiresMax: 6, labelMax: 50, questionKinds: ['need', 'ask'], answerKinds: ['answer'], waitKinds: ['wait'] },
  },
};

const LINES = readFileSync(join(import.meta.dir, '..', '..', '..', '..', '..', 'test', 'fixtures', 'organ-events', 'kd-real4.jsonl'), 'utf8')
  .split('\n').filter(Boolean).map((l) => JSON.parse(l) as { seq: number });

/** A daemon whose long-polls resolve only when the test releases the next answer. */
function fakeDaemon() {
  const asked: string[] = [];
  const gates: Array<(v: unknown) => void> = [];
  const hold = (signal?: AbortSignal | null) => new Promise<unknown>((resolve, reject) => {
    gates.push(resolve);
    signal?.addEventListener('abort', () => reject(new Error('aborted')));
  });
  const client = {
    fetchJson: async (path: string, init?: RequestInit) => {
      asked.push(path);
      if (path === '/v1/work/stage-policy') return { policy: POLICY };
      if (path === '/v1/organs') return { organs: [], version: 0 };
      return hold(init?.signal);
    },
  } as unknown as DaemonClient;
  const release = async (value: unknown) => { await act(async () => { gates.shift()!(value); await new Promise((r) => setTimeout(r, 5)); }); };
  return { client, asked, release };
}

const page = (from: number, to: number, done = false) => ({
  organ: 'kd-event-prep', gen: 2, events: LINES.filter((l) => l.seq >= from && l.seq <= to), done, lastSeq: to,
});
const tiles = (root: ReactTestInstance) => root.findAll((n) => typeof n.type === 'string' && n.props['data-elanous-stage-tile'] !== undefined);
const statusOf = (root: ReactTestInstance, id: string) => tiles(root).find((n) => n.props['data-elanous-stage-tile'] === id)?.props['data-status'];

test('the chat blooms into five Elan tiles, shows the ask and the send-back, then folds back with the shelf count', async () => {
  const d = fakeDaemon();
  const daemon = { client: d.client, config: { baseUrl: '', token: '', provider: '' }, sessionId: '', setConfig: () => {}, setSessionId: () => {} };
  await act(async () => {
    tree = create(<DaemonContext.Provider value={daemon}><ElanStage project="kd-event-prep"><p data-chat>conversation</p></ElanStage></DaemonContext.Provider>);
    await new Promise((r) => setTimeout(r, 5));
  });
  const root = tree!.root;
  // No organ yet: the chat is just the chat, and the stage waits on the organs list (one long-poll).
  expect(tiles(root).length).toBe(0);
  expect(d.asked).toEqual(['/v1/work/stage-policy', '/v1/organs', '/v1/organs?after=0&waitMs=25000']);

  await d.release({ organs: [{ organ: 'kd-event-prep', project: 'kd-event-prep', title: null, gen: 2, lastSeq: 1, lastAt: '2026-12-03T15:58:12.716Z', dissolved: false }], version: 1 });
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
  // SAMPLE 예행 4 — the owner closes the summary so it no longer covers the conversation; the chat stays
  await act(async () => { root.find((n) => n.props['data-elanous-stage-summary-close'] !== undefined).props.onClick(); });
  expect(root.findAll((n) => n.props['data-elanous-stage-summary'] !== undefined).length).toBe(0);
  expect(root.findAll((n) => n.props['data-chat'] !== undefined).length).toBe(1);
  // a dissolved organ is read until an empty page (its runner may still append memory.saved) ...
  expect(d.asked[d.asked.length - 1]).toBe('/v1/organs/kd-event-prep/events?after=170&waitMs=25000');
  await d.release({ organ: 'kd-event-prep', gen: 2, events: [], done: true, lastSeq: 170 });
  // ... then the stage goes back to waiting for the next organ of this project
  expect(d.asked[d.asked.length - 1]).toBe('/v1/organs?after=1&waitMs=25000');
});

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
  const daemon = { client, config: { baseUrl: '', token: '', provider: '' }, sessionId: '', setConfig: () => {}, setSessionId: () => {} };
  await act(async () => {
    tree = create(<DaemonContext.Provider value={daemon}><ElanStage project="kd-event-prep"><p data-chat>conversation</p></ElanStage></DaemonContext.Provider>);
    await new Promise((r) => setTimeout(r, 5));
  });
  const root = tree!.root;
  await d.release({ organs: [{ organ: 'kd-event-prep', project: 'kd-event-prep', title: null, gen: 2, lastSeq: 1, lastAt: '2026-12-03T15:58:12.716Z', dissolved: false }], version: 1 });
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

test('the lesson still lands when memory.saved is appended after the organ read came back empty', async () => {
  const d = fakeDaemon();
  const daemon = { client: d.client, config: { baseUrl: '', token: '', provider: '' }, sessionId: '', setConfig: () => {}, setSessionId: () => {} };
  await act(async () => {
    tree = create(<DaemonContext.Provider value={daemon}><ElanStage project="kd-event-prep"><p data-chat>conversation</p></ElanStage></DaemonContext.Provider>);
    await new Promise((r) => setTimeout(r, 5));
  });
  const root = tree!.root;
  const text = (n: ReactTestInstance | string): string => (typeof n === 'string' ? n : n.children.map(text).join(''));
  await d.release({ organs: [{ organ: 'kd-event-prep', project: 'kd-event-prep', title: null, gen: 2, lastSeq: 1, lastAt: '2026-12-03T15:58:12.716Z', dissolved: false }], version: 1 });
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

test('DESKTOP-SIDE-PANEL-WORK: a chat with no project, in the desktop app, reads the organs and says each start and end as a stage-link line', async () => {
  const ua = Object.getOwnPropertyDescriptor(navigator, 'userAgent');
  Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 Elanous Electron/39.2.0', configurable: true });
  const said: string[] = [];
  const log = console.log;
  console.log = (...args: unknown[]) => { if (typeof args[0] === 'string' && args[0].startsWith('elanous-stage-link ')) said.push(args[0]); else log(...args); };
  try {
    const d = fakeDaemon();
    const daemon = { client: d.client, config: { baseUrl: '', token: '', provider: '' }, sessionId: '', setConfig: () => {}, setSessionId: () => {} };
    await act(async () => {
      tree = create(<DaemonContext.Provider value={daemon}><ElanStage project={null}><p data-chat>conversation</p></ElanStage></DaemonContext.Provider>);
      await new Promise((r) => setTimeout(r, 5));
    });
    // the first read (no organs) is the past; the long-poll then waits on version 0
    expect(d.asked).toEqual(['/v1/work/stage-policy', '/v1/organs', '/v1/organs?after=0&waitMs=25000']);
    const organ = { organ: 'mission-1', title: null, project: 'mission-spec', gen: 1, lastSeq: 2, lastAt: '2026-12-06T09:00:00.000Z', dissolved: false };
    await d.release({ organs: [organ], version: 1 });
    expect(said).toEqual(['elanous-stage-link {"kind":"live","organ":"mission-1"}']);
    await d.release({ organs: [{ ...organ, dissolved: true }], version: 2 });
    expect(said).toEqual(['elanous-stage-link {"kind":"live","organ":"mission-1"}', 'elanous-stage-link {"kind":"dissolved","organ":"mission-1"}']);
    // the chat itself never bloomed (not its project)
    expect(tree!.root.findAll((n) => typeof n.type === 'string' && n.props['data-elanous-stage-tile'] !== undefined).length).toBe(0);
  } finally {
    console.log = log;
    if (ua) Object.defineProperty(navigator, 'userAgent', ua); else delete (navigator as { userAgent?: string }).userAgent;
  }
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
