// DESKTOP-ELAN-STAGE — the chat's stage component against a fake daemon that hands out the KD real4 run (170 organ-event@1
// lines) page by page, the way the long-polls would. Literal expectations (rule 11).
import { afterEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import type { DaemonClient } from '@/lib/daemon-client';
import type { StagePolicy } from '../../../../../src/work-canvas/elan-stage';
import { ElanStage } from './ElanStage';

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
    durationsMs: { bloom: 1, join: 1, pulse: 1, fly: 1, ripple: 1, beam: 1, divide: 1, checks: 1, flash: 1, shelf: 1, autopsy: 1, collapse: 1 },
  },
  feed: { retryMs: 1000 },
  // 출처: 내부 문서 `ELAN-STAGE-UX` §4 — the test's own literal link numbers (rule 11)
  link: { sideMinWidthPx: 1200, sideWidthPct: 40, flashMs: 500, embedQuery: { embed: 'stage' } },
  colors: { fail: '#e95047', ask: '#e2412f', ok: '#1f9d6a', doctor: '#6b4bd0', down: '#7a8196', captainGlow: '#5b5bd6', fallback: '#3f4a6b' },
  nodeKinds: { kinds: ['llm', 'code', 'decision', 'verify', 'human', 'unit', 'autopsy'], toolKind: { judge: 'verify', 'llm-decision': 'decision', 'llm+tool': 'llm' } },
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

  await d.release(page(124, 170, true));
  // the tiles stay for the collapse effect (1 ms in this policy), then the conversation is alone again
  await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  expect(tiles(root).length).toBe(0);
  const summary = root.find((n) => n.props['data-elanous-stage-summary'] !== undefined);
  const text = (n: ReactTestInstance | string): string => (typeof n === 'string' ? n : n.children.map(text).join(''));
  expect(text(summary)).toContain('Organ dissolved');
  expect(text(summary)).toContain('20 artifacts on the');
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
