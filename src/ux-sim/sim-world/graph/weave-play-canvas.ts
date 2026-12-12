// WEAVE-PLAY-CANVAS (0.4.13 · 내부 문서 `WEAVE-PLAY`) — the canvas side of Play, five scenes per seed, through
// the real `/editor` page: «실행 그래프 목록» → the weave in the list → «캔버스에서 편집» → the toolbar's
// `data-el="weave.play.*"` elements are clicked, and badges are read off the rendered canvas node cards (`data-run-status`).
// Only the Play door behind the real NexusClient is fake (apps/pwa/src/components/editor/weave-play-fake.ts — the real
// door is WEAVE-PLAY-CORE's).
// Scenes: ▶ → done badges · ⏭ 여기부터 → `from` request · ⏸ → paused → live edit → one intervention ·
//         set switch → the other exit · 엣지 12 → table ⊕ pass rate ⊕ row repaint.
import type { SimWorldScenario } from '../types.js';

// The PWA modules are loaded at run time by URL (like the chat scenes) — the root tsc program has no JSX and no `@/` paths.
interface PwaNode { readonly props: Record<string, unknown> }
interface EditorHarness {
  badges(): Record<string, string>;
  el(dataEl: string): PwaNode;
  all(dataEl: string): PwaNode[];
  click(node: PwaNode): Promise<void>;
  change(node: PwaNode, value: string): Promise<void>;
  unmount(): Promise<void>;
}
interface FakeDoor { readonly requests: Array<{ override?: unknown } & Record<string, unknown>> }
interface PwaModules {
  fakePlayDoor(seed: number): FakeDoor;
  FAKE_GRAPH_ID: string;
  mountEditor(door: FakeDoor): Promise<EditorHarness>;
  text(node: unknown): string;
}
async function pwa(): Promise<PwaModules> {
  const editor = '../../../../apps/pwa/src/components/editor/';
  const [fake, harness, helpers] = await Promise.all([
    import(new URL(`${editor}weave-play-fake.ts`, import.meta.url).href),
    import(new URL(`${editor}weave-play-editor-harness.tsx`, import.meta.url).href),
    import(new URL(`${editor}weave-play-test-harness.tsx`, import.meta.url).href),
  ]) as [Pick<PwaModules, 'fakePlayDoor' | 'FAKE_GRAPH_ID'>, Pick<PwaModules, 'mountEditor'>, Pick<PwaModules, 'text'>];
  return { fakePlayDoor: fake.fakePlayDoor, FAKE_GRAPH_ID: fake.FAKE_GRAPH_ID, mountEditor: harness.mountEditor, text: helpers.text };
}

export const WEAVE_PLAY_CANVAS_SCENES = ['play-done', 'play-from', 'pause-edit-continue', 'set-switch', 'edges-12'] as const;
type Scene = (typeof WEAVE_PLAY_CANVAS_SCENES)[number];

async function scene(m: PwaModules, seed: number, name: Scene): Promise<unknown> {
  const { text } = m;
  const door = m.fakePlayDoor(seed);
  const ed = await m.mountEditor(door);
  try {
    switch (name) {
      case 'play-done':
        await ed.click(ed.el('weave.play.run'));
        return { badges: ed.badges(), line: text(ed.el('weave.play.status')) };
      case 'play-from': {
        await ed.click(ed.el('weave.play.run'));
        await ed.change(ed.el('weave.play.target'), 'review');
        await ed.click(ed.el('weave.play.from'));
        // The canvas text always travels — only its presence is compared here.
        const asked = door.requests.at(-1);
        return asked ? { ...asked, yaml: typeof asked.yaml === 'string' && asked.yaml.includes(`graph_id: ${m.FAKE_GRAPH_ID}`) } : null;
      }
      case 'pause-edit-continue': {
        await ed.change(ed.el('weave.play.target'), 'draft');
        await ed.click(ed.el('weave.play.stop-before'));
        const paused = ed.badges();
        await ed.change(ed.el('weave.play.live-edit.value.tone'), `seed-${seed}`);
        await ed.click(ed.el('weave.play.live-edit.continue'));
        return { paused, request: door.requests.at(-1)?.override, interventions: text(ed.el('weave.play.interventions')), after: ed.badges().publish };
      }
      case 'set-switch': {
        await ed.change(ed.el('weave.play.set'), '거절');
        await ed.click(ed.el('weave.play.run'));
        const b = ed.badges();
        return { review: b.review, exit: b.escalate, publish: b.publish ?? null };
      }
      case 'edges-12': {
        await ed.click(ed.el('weave.play.edges.run'));
        const rows = ed.all('weave.play.edge-row');
        const first = rows[0]?.props['data-pass'];
        if (rows[0]) await ed.click(rows[0]);
        return { rows: rows.length, rate: text(ed.el('weave.play.edge-rate')), first, repainted: text(ed.el('weave.play.panel')).includes('엣지 플레이') };
      }
    }
  } finally { await ed.unmount(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-PLAY-CANVAS',
  title: 'Weave canvas Play: badges, partial Play, live edit, set switch, edge table',
  async run(ctx) {
    const s = ctx.seed;
    const expected: Record<Scene, unknown> = {
      'play-done': { badges: { intake: 'done', draft: 'done', review: 'done', publish: 'done' }, line: '플레이 · sim · 기본 · 끝남 · 노드 4 · 0원' },
      'play-from': { universe: 'sim', set: '기본', yaml: true, from: 'review', recordedPlayId: `play-${s}-1` },
      'pause-edit-continue': { paused: { intake: 'done', draft: 'awaiting_approval' }, request: { node: 'draft', with: { tone: `seed-${s}` } },
        interventions: `개입 1#3 draft · {"tone":"formal"} → {"tone":"seed-${s}"}`, after: 'done' },
      'set-switch': { review: 'failed', exit: 'awaiting_approval', publish: null },
      'edges-12': { rows: 12, rate: '11/12 · 92%', first: 'fail', repainted: true },
    };
    const m = await pwa();
    const actual: Partial<Record<Scene, unknown>> = {};
    for (const name of WEAVE_PLAY_CANVAS_SCENES) actual[name] = await scene(m, s, name);
    const passed = WEAVE_PLAY_CANVAS_SCENES.filter((name) => JSON.stringify(actual[name]) === JSON.stringify(expected[name]));
    ctx.recorder.event('graph.weave-play-canvas', { graph: m.FAKE_GRAPH_ID, seed: s, scenes: WEAVE_PLAY_CANVAS_SCENES.length, passed: passed.length, actual });
    return passed.length === WEAVE_PLAY_CANVAS_SCENES.length ? { ok: true }
      : { ok: false, reason: 'weave play canvas scene mismatch', diff: JSON.stringify({ actual, expected }) };
  },
}];
