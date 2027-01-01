// WEAVE-PALETTE-NO-HQ-KITS-1213 (P1 · mbpo 0.4.14-dev.0 실기 · seat-state/OP/desktop-1213/shots/09-weave-editor.png).
//
// S: a new person opening the Weave editor saw 7 fleet organ cards (dsp · guardian · judge-butler · review-loop · run-doctor ·
//    bottleneck-doctor · fed-auditor) and 12 `kit:*` node kinds in both palette groups.
// C: those are the operating organization's own machinery — on a one-machine install they are noise, and adding one does
//    nothing useful.
// Q: can the declaration say who a kind / Elan is for, and the palette show only `product` unless Settings → Advanced is on?
// A: `audience` (product | hq · the organ word) on node kinds (registry · plugin node YAML) and Elan cards (agent.yaml ·
//    absent = hq for graphs/loop-agents) · the daemon lists every entry WITH its audience · one filter
//    (src/graph-kinds/audience.ts) decides what the palette and the editor cards draw.
//
//   E1  the real GET /v1/graph/kinds + GET /v1/desktop/elan-cards (the shipped graphs/loop-agents) → a normal palette has 0
//       kit:* and 0 hq organ cards (was 12 + 7) · core kinds are all still there
//   E2  Settings → Advanced → every kit and every organ card comes back (nothing deleted)
//   E3  a plugin node YAML declaring `audience: hq` stays off the normal palette · a bad audience value is refused
//   E4  a graph that already uses a kit still sees it registered (validation and runs are not filtered)
//   E5  the editor's own groups (graphEditorNodeGroups · what GraphEditor / GraphCanvasEditor read): palette `kinds` hide kit:*
//       in normal mode while `known` (what validation reads) keeps them — a kit added in Advanced stays valid after it is off
//   E1/E2 run through the PWA's own functions: graphEditorNodeGroups (the palette) and visibleCanvasCards (the editor cards)
//
// 세 얼굴: 관측 = each kinds row carries `audience` / 판단 근거 = the declaration on the thing (registry · plugin YAML ·
//          agent.yaml) / 수복과 인계 = Settings → Advanced brings every hidden entry back.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { visibleForAudience } from '../../../graph-kinds/audience.js';
import { graphEditorNodeGroups } from '../../../../apps/pwa/src/components/editor/graph-editor-mode.js';
import { visibleCanvasCards } from '../../../../apps/pwa/src/components/workflows/canvas-card-audience.js';
import type { GraphKindEntry } from '../../../../apps/pwa/src/nexus/client.js';
import { loadPluginNodes } from '../../../graph-kinds/plugin-nodes.js';
import { BUILTIN_KIT_KINDS, HARNESS_CORE_KINDS, WORKFLOW_CORE_KINDS, hasNodeKind } from '../../../graph-kinds/registry.js';
import { handleDesktopElanCards } from '../../../nexus/api/desktop-elan-cards.js';
import { handleGraphKindsGet } from '../../../nexus/api/graph-kinds.js';
import type { PluginManifest } from '../../../plugins/core/manifest.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

export const CELL = 'WEAVE-PALETTE-NO-HQ-KITS-1213';
const AGENTS_DIR = resolve(import.meta.dir, '../../../../graphs/loop-agents');
/** The captured organs after TC absorbed bottleneck-doctor (#49137). */
const ORGANS_SEEN = ['dsp', 'guardian', 'judge-butler', 'review-loop', 'run-doctor', 'tc-super-agent', 'fed-auditor'];

let pluginRuns = 0;

type KindRow = { graph: string; kind: string; audience?: string; core: boolean };
type CardRow = { id: string; audience?: string; canvas?: string };

export async function runPaletteNoHqKitsScene(
  ctx: Pick<SimWorldScenarioContext, 'seed' | 'recorder' | 'universeRoot'>,
): Promise<{ ok: boolean; diff: string }> {
  const root = join(ctx.universeRoot, `palette-${ctx.seed}`);
  mkdirSync(root, { recursive: true });
  const opts = { bearerToken: 'sim-owner', noAuth: false };
  const authed = (path: string) => new Request(`http://sim.invalid${path}`, { headers: { authorization: 'Bearer sim-owner' } });
  // A fresh universe: an empty plugin state root (no installed plugins) · the shipped loop-agent definitions.
  const kindsOf = async (graph: 'harness' | 'workflow') =>
    ((await handleGraphKindsGet(authed(`/v1/graph/kinds?graph=${graph}`), opts, root).json()) as { kinds: KindRow[] }).kinds;
  const kinds = [...await kindsOf('workflow'), ...await kindsOf('harness')];
  const cardsRes = handleDesktopElanCards(authed('/v1/desktop/elan-cards?view=catalog'), { authorize: () => true, ownerProof: () => false, federation: false, stateRoot: root, agentsDir: AGENTS_DIR });
  const cards = ((await cardsRes.json()) as { cards: CardRow[] }).cards.filter((card) => typeof card.canvas === 'string');

  const normal = { advanced: false };
  const advanced = { advanced: true };
  const kitCount = (rows: readonly KindRow[]) => rows.filter((row) => row.kind.startsWith('kit:')).length;
  // The palette as the editor builds it (both groups) · the cards as CanvasAgentCatalog draws them.
  const normalGroups = graphEditorNodeGroups(kinds as unknown as GraphKindEntry[], normal);
  const advancedGroups = graphEditorNodeGroups(kinds as unknown as GraphKindEntry[], advanced);
  const normalKinds = normalGroups.flatMap((g) => g.kinds) as unknown as KindRow[];
  const advancedKinds = advancedGroups.flatMap((g) => g.kinds) as unknown as KindRow[];
  const normalKnown = normalGroups.flatMap((g) => g.known) as unknown as KindRow[];
  const normalCards = visibleCanvasCards(cards, normal);
  const advancedCards = visibleCanvasCards(cards, advanced);
  const namedWidget = visibleCanvasCards(cards, { ...normal, agentId: 'guardian' });
  const coreKinds = (rows: readonly KindRow[], graph: string) => rows.filter((row) => row.graph === graph && row.core).map((row) => row.kind).sort();

  // E3 — a plugin node declaring `audience: hq` (and one with a bad value) through the real loader.
  const pluginDir = join(root, 'plugin-ops');
  mkdirSync(join(pluginDir, 'nodes'), { recursive: true });
  writeFileSync(join(pluginDir, 'nodes', 'fleet-sweep.yaml'), 'kind: fleet-sweep\ngraph: harness\naudience: hq\ndescription: Sweep the fleet\ninputs:\n  type: object\n');
  writeFileSync(join(pluginDir, 'nodes', 'bad.yaml'), 'kind: bad-audience\ngraph: harness\naudience: staff\ninputs:\n  type: object\n');
  // The kind registry is process-wide and the kernel runs each scene once per engine: one plugin id per run.
  const pluginId = `sim-ops-${ctx.seed}-${++pluginRuns}`;
  const loaded = loadPluginNodes(pluginDir, { id: pluginId, contributes: { nodes: ['./nodes/fleet-sweep.yaml', './nodes/bad.yaml'] } } as unknown as PluginManifest);
  const afterPlugin = [...await kindsOf('harness')];
  const pluginRow = afterPlugin.find((row) => row.kind === `${pluginId}:fleet-sweep`);

  ctx.recorder.event('graph.palette-audience', {
    cell: CELL, seed: ctx.seed, kinds: kinds.length, kitsNormal: kitCount(normalKinds), kitsAdvanced: kitCount(advancedKinds),
    cardsNormal: normalCards.map((c) => c.id), cardsAdvanced: advancedCards.length,
  });
  const checks: Record<string, boolean> = {
    'E1 every row says its audience': kinds.every((row) => row.audience === 'product' || row.audience === 'hq'),
    'E1 both groups list each built-in once with its declared audience': ['workflow', 'harness'].every(graph =>
      BUILTIN_KIT_KINDS.every(kit => {
        const rows = kinds.filter(row => row.graph === graph && row.kind === kit.kind);
        return rows.length === 1 && rows[0]!.audience === (kit.audience ?? 'hq')
          && normalKinds.some(row => row.graph === graph && row.kind === kit.kind) === (kit.audience === 'product');
      })),
    'E1 normal palette: kit:* 0': kitCount(normalKinds) === 0,
    'E1 normal palette keeps every core kind': JSON.stringify(coreKinds(normalKinds, 'harness')) === JSON.stringify([...HARNESS_CORE_KINDS].sort())
      && JSON.stringify(coreKinds(normalKinds, 'workflow')) === JSON.stringify([...WORKFLOW_CORE_KINDS].sort()),
    'E1 the retired doctor is absent': !cards.some(card => card.id === 'bottleneck-doctor'),
    'E1 the captured organ cards are hq': ORGANS_SEEN.every((id) => cards.some((card) => card.id === id && card.audience === 'hq')),
    'E1 normal editor: organ cards 0': normalCards.filter((card) => card.audience === 'hq').length === 0
      && ORGANS_SEEN.every((id) => !normalCards.some((card) => card.id === id)),
    'E2 advanced: every kit back': kitCount(advancedKinds) === kitCount(kinds) && advancedKinds.length === kinds.length,
    'E2 advanced: every card back': advancedCards.length === cards.length && cards.length >= ORGANS_SEEN.length,
    'E3 plugin hq node listed as hq': pluginRow?.audience === 'hq' && !visibleForAudience(afterPlugin, normal).some((row) => row.kind === pluginRow.kind),
    'E3 bad audience refused': loaded.errors.length === 1 && /audience must be product or hq/u.test(loaded.errors[0] ?? ''),
    'E5 validation list keeps kits in normal mode': kitCount(normalKnown) === kitCount(kinds) && kitCount(normalKinds) === 0,
    'E1 a chat widget naming one Elan still draws': namedWidget.length === cards.length,
    'E4 kits stay registered for graphs': BUILTIN_KIT_KINDS.every((kit) => hasNodeKind('harness', kit.kind) && hasNodeKind('workflow', kit.kind)),
  };
  const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
  return {
    ok: failed.length === 0,
    diff: failed.length ? `failed: ${failed.join(' · ')} :: ${JSON.stringify({
      kinds: kinds.map((row) => `${row.graph}:${row.kind}:${row.audience}`), cards: cards.map((card) => `${card.id}:${card.audience}`),
      pluginRow, errors: loaded.errors, status: cardsRes.status,
    })}` : '',
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'Weave palette and editor cards: no kit:* and no HQ organ cards for a normal user · Settings → Advanced brings them back',
  async run(ctx) {
    const result = await runPaletteNoHqKitsScene(ctx);
    return result.ok ? { ok: true } : { ok: false, reason: 'the normal Weave palette still lists HQ machinery', diff: result.diff };
  },
}];
