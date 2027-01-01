import { loadChaosCatalog } from '../../../../../src/kit/chaos-drill/catalog';
import { drillLedgerPath, readDrillLedger } from '../../../../../src/kit/chaos-drill/executor';
// WEAVE-PLAY-CANVAS ⊕ WEAVE-PLAY-CORE — the canvas against the real Play door (src/nexus/api/weave-play-api.ts), no fake:
// the /editor page → run-graph list → «캔버스에서 편집» → toolbar → real NexusClient → `handleWeavePlay` over a temp
// instance root seeded with the core's demo weave. The run-graph canvas shows the same node ids, so its cards get badges.
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { seedCanvasGraph } from '../../../../../src/graph-v2/author/apply-history';
import { assumptionsPath, handleWeavePlay } from '../../../../../src/nexus/api/weave-play-api';
import { mountEditor, type EditorDaemon } from './weave-play-editor-harness';
import { text } from './weave-play-test-harness';
import { DEFAULT_EDGE_COUNT } from './weave-play-model';

const REPO = join(import.meta.dir, '..', '..', '..', '..', '..');
const FIX = join(REPO, 'src', 'graph-v2', 'play', 'fixtures');
const GRAPH_ID = 'weave-play-demo';
const NODES = ['fetch', 'notify'];
const roots: string[] = [];
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

/** A run-graph (IR) weave as the canvas draws it — the canvas sends this text and the door plays it as is (no lowering).
 *  Its node ids match the stored assumption sets (`notify` stub · `extract.item@1` stub). */
const RUN_GRAPH_YAML = readFileSync(join(import.meta.dir, 'weave-play-canvas-run.fixture.yaml'), 'utf8');

async function daemon(): Promise<EditorDaemon & { root: string }> {
  const root = mkdtempSync(join(tmpdir(), 'weave-play-canvas-core-')); roots.push(root);
  const seeded = seedCanvasGraph(readFileSync(join(FIX, '../../author/fixtures/scenarios/telegram-link-to-slack.yaml'), 'utf8').replace('id: telegram-link-to-slack', 'id: weave-play-demo'), { by: 'test', why: 'seed' }, { root });
  if (!seeded.ok) throw new Error(`seed failed: ${JSON.stringify(seeded)}`);
  const sets = parseYaml(readFileSync(join(FIX, 'weave-play-demo.play.yaml'), 'utf8')) as unknown;
  const put = await handleWeavePlay('PUT', `/v1/graphs/${GRAPH_ID}/play/assumptions`, new Request('http://d/x', { method: 'PUT', body: JSON.stringify(sets) }), { root });
  if (put.status !== 200) throw new Error(`assumptions PUT ${put.status}`);
  const detail = { id: GRAPH_ID, source: 'mine', editable: true, entry_node: 'fetch', terminal_nodes: ['done', 'failed'],
    nodes: [...NODES, 'done', 'failed'].map((node_id) => ({ node_id, kind: NODES.includes(node_id) ? 'capability' : 'gate', recipe: 'none' })), edges: [] };
  return { root, graphId: GRAPH_ID, yaml: RUN_GRAPH_YAML, detail, play: (method, pathname, req) => handleWeavePlay(method, pathname, req, { root }) };
}

describe('WEAVE-PLAY-CANVAS × WEAVE-PLAY-CORE (real door)', () => {
  test('a selected IR node runs a chaos card through the real Play door and writes its verdict', async () => {
    const d = await daemon();
    const ed = await mountEditor(null, d);
    try {
      await ed.change(ed.el('weave.play.target'), 'notify');
      await ed.change(ed.el('weave.play.monkey'), 'chaos.loop-agent-killed');
      await ed.click(ed.el('weave.play.chaos'));
      await ed.waitFor(() => ed.all('weave.play.chaos.result').length === 1, 'chaos result');
      expect(text(ed.el('weave.play.chaos.result'))).toContain('notify · chaos.loop-agent-killed · PASS');
      const rows = readDrillLedger(drillLedgerPath(d.root, loadChaosCatalog()));
      expect(rows.filter(r => r.phase === 'verdict')).toMatchObject([
        { weaveNode: 'notify', monkey: 'chaos.loop-agent-killed', universe: 'sim', verdict: 'PASS' },
      ]);
    } finally { await ed.unmount(); }
  }, 60_000);

  test('an async-delayed real Play door settles assumptions, chaos click, and dragged cards without fixed-sleep races', async () => {
    const d = await daemon();
    const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const ed = await mountEditor(null, {
      ...d,
      play: async (method, pathname, req) => {
        await delay(80);
        return d.play!(method, pathname, req);
      },
    });
    try {
      expect(ed.el('weave.play.set').findAllByType('option').map((o) => o.props.value)).toEqual(['기본', '슬랙 실패']);
      await ed.change(ed.el('weave.play.target'), 'notify');
      await ed.change(ed.el('weave.play.monkey'), 'chaos.loop-agent-killed');
      await ed.click(ed.el('weave.play.chaos'));
      expect(text(ed.el('weave.play.chaos.result'))).toContain('notify · chaos.loop-agent-killed · PASS');
      await ed.dropChaos('chaos.cos-down', 'fetch');
      const rows = readDrillLedger(drillLedgerPath(d.root, loadChaosCatalog())).filter(r => r.phase === 'verdict');
      expect(rows).toMatchObject([
        { weaveNode: 'notify', monkey: 'chaos.loop-agent-killed', universe: 'sim', verdict: 'PASS' },
        { weaveNode: 'fetch', monkey: 'chaos.cos-down', universe: 'sim', verdict: 'PASS' },
      ]);
    } finally { await ed.unmount(); }
  }, 60_000);

  test('three dragged cards inject into their nodes and render ledger details and rate', async () => {
    const d = await daemon();
    const ed = await mountEditor(null, d);
    try {
      await ed.dropChaos('chaos.cos-down', 'fetch');
      await ed.dropChaos('chaos.trigger-tick-holder-hung', 'notify');
      await ed.dropChaos('chaos.loop-agent-killed', 'fetch');
      const rows = readDrillLedger(drillLedgerPath(d.root, loadChaosCatalog())).filter(r => r.phase === 'verdict');
      expect(rows).toHaveLength(3);
      const rendered = text(ed.el('weave.play.chaos.result'));
      expect(rendered).toContain('Training self-heal 100%');
      for (const row of rows) {
        expect(rendered).toContain(`${row.weaveNode} · ${row.monkey} · ${row.verdict}`);
        expect(rendered).toContain(`Detection: ${row.detectedBy} → Healing: ${row.healedBy} → MTTR: ${row.mttrMin} min`);
      }
    } finally { await ed.unmount(); }
  }, 60_000);

  test('the canvas default edge count is the policy default', () => {
    const policy = parseYaml(readFileSync(join(REPO, 'graphs', 'policies', 'weave-play.yaml'), 'utf8')) as { edges: { default_count: number } };
    expect(DEFAULT_EDGE_COUNT).toBe(policy.edges.default_count);
  });

  test('▶ → every node card on the path shows done · 0원 · sets come from the stored .play.yaml', async () => {
    const ed = await mountEditor(null, await daemon());
    try {
      expect(ed.el('weave.play.set').findAllByType('option').map((o) => o.props.value)).toEqual(['기본', '슬랙 실패']);
      await ed.click(ed.el('weave.play.run'));
      await ed.waitFor(() => ed.all('weave.play.status').length === 1 && text(ed.el('weave.play.status')).includes('끝남'), 'play done status');
      expect(text(ed.el('weave.play.status'))).toContain('끝남');
      expect(text(ed.el('weave.play.status'))).toContain('0원');
      const badges = ed.badges();
      for (const node of NODES) expect(badges[node]).toBe('done');
      expect(ed.all('weave.play.output.message').length + ed.all('weave.play.output.json').length + ed.all('weave.play.output.web').length).not.toBe(0);
    } finally { await ed.unmount(); }
  }, 60_000);

  test('⏸ before notify → paused → live edit → continue → one intervention · then the other set takes the fail exit', async () => {
    const ed = await mountEditor(null, await daemon());
    try {
      await ed.change(ed.el('weave.play.target'), 'notify');
      await ed.click(ed.el('weave.play.stop-before'));
      await ed.waitFor(() => ed.all('weave.play.status').length === 1 && text(ed.el('weave.play.status')).includes('멈춤 notify 앞'), 'paused before notify');
      expect(text(ed.el('weave.play.status'))).toContain('멈춤 notify 앞');
      expect(ed.badges().notify).toBe('awaiting_approval');
      // The inspector shows the door's pausedWith (the node's live `with`) — add a key and continue with it.
      expect(ed.root.findAll((n) => typeof n.props['data-el'] === 'string' && n.props['data-el'].startsWith('weave.play.live-edit.value.') && typeof n.type === 'string').length).not.toBe(0);
      await ed.change(ed.root.findAll((n) => n.type === 'input' && n.props['aria-label'] === '새 키')[0]!, 'note');
      await ed.click(ed.root.findAll((n) => n.type === 'button' && text(n) === '키 더하기')[0]!);
      await ed.change(ed.el('weave.play.live-edit.value.note'), 'edited on the canvas');
      await ed.click(ed.el('weave.play.live-edit.continue'));
      await ed.waitFor(() => ed.all('weave.play.interventions').length === 1, 'interventions after continue');
      expect(text(ed.el('weave.play.interventions'))).toContain('개입 1');
      expect(text(ed.el('weave.play.interventions'))).toContain('"note":"edited on the canvas"');
      expect(ed.badges().notify).toBe('done');

      await ed.change(ed.el('weave.play.set'), '슬랙 실패');
      await ed.click(ed.el('weave.play.run'));
      await ed.waitFor(() => ed.badges().notify === 'failed', 'notify failed badge');
      expect(ed.badges().notify).toBe('failed');
    } finally { await ed.unmount(); }
  }, 60_000);

  const CMD_YAML = readFileSync(join(import.meta.dir, 'weave-play-canvas-cmd.fixture.yaml'), 'utf8');
  const cmdEditor = async (recipes: string | null) => {
    const d = await daemon();
    if (recipes !== null) {
      // The graph's recipes sidecar as the store keeps it beside the graph (the door reads it · commands never run in sim).
      const file = join(dirname(assumptionsPath(GRAPH_ID, { root: d.root })), `${GRAPH_ID}.recipes.yaml`);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, recipes);
    }
    return mountEditor(null, { ...d, yaml: CMD_YAML, detail: { ...(d.detail as object), entry_node: 'build', terminal_nodes: ['done'],
      nodes: ['build', 'check', 'done'].map((node_id) => ({ node_id, kind: node_id === 'done' ? 'gate' : 'agent', recipe: node_id === 'done' ? 'none' : `cmd:${node_id}` })) } });
  };

  test('cmd: recipes with the stored recipes sidecar → the real definitions are used (no warning) · every card done', async () => {
    const ed = await cmdEditor('build: { command: "make all" }\ncheck: { command: "make test" }\n');
    try {
      await ed.click(ed.el('weave.play.run'));
      await ed.waitFor(() => ed.all('weave.play.status').length === 1 && text(ed.el('weave.play.status')).includes('끝남'), 'cmd play done');
      expect(text(ed.el('weave.play.status'))).toContain('끝남');
      expect(ed.badges()).toMatchObject({ build: 'done', check: 'done' });
      expect(text(ed.el('weave.play.panel'))).not.toContain('recipe 미선언');
    } finally { await ed.unmount(); }
  }, 60_000);

  test('cmd: recipes without a stored definition → sim stub ⊕ the «recipe 미선언» warning on the panel (live would refuse)', async () => {
    const ed = await cmdEditor('build: { command: "make all" }\n');
    try {
      await ed.click(ed.el('weave.play.run'));
      await ed.waitFor(() => ed.badges().build === 'done' && ed.badges().check === 'done', 'cmd stub play done');
      expect(ed.badges()).toMatchObject({ build: 'done', check: 'done' });
      await ed.click(ed.el('weave.play.output.tab.json'));
      const out = text(ed.el('weave.play.output'));
      expect(out).toContain('recipe 미선언');
      expect(out).toContain('check');
      expect(out).not.toContain('"node":"build"');
    } finally { await ed.unmount(); }
  }, 60_000);

  test('엣지 12 → 12 rows and a pass rate · a row click repaints that Play from GET play/<id>', async () => {
    const ed = await mountEditor(null, await daemon());
    try {
      await ed.click(ed.el('weave.play.edges.run'));
      await ed.waitFor(() => ed.all('weave.play.edge-row').length === 12, '12 edge rows');
      expect(ed.all('weave.play.edge-row')).toHaveLength(12);
      expect(text(ed.el('weave.play.edge-rate'))).toMatch(/^\d+\/12 · \d+%$/);
      await ed.click(ed.all('weave.play.edge-row')[0]!);
      await ed.waitFor(() => text(ed.el('weave.play.panel')).includes('엣지 플레이'), 'edge play repaint');
      expect(text(ed.el('weave.play.panel'))).toContain('엣지 플레이');
    } finally { await ed.unmount(); }
  }, 120_000);
});
