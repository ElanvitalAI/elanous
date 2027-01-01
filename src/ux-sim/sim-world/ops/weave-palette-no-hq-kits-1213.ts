import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { join, resolve } from 'node:path';
import { graphEditorNodeGroups } from '../../../../apps/pwa/src/components/editor/graph-editor-mode.js';
import { visibleCanvasCards } from '../../../../apps/pwa/src/components/workflows/canvas-card-audience.js';
import type { GraphKindEntry } from '../../../../apps/pwa/src/nexus/client.js';
import { handleDesktopElanCards, type CanvasDesktopElanCard } from '../../../nexus/api/desktop-elan-cards.js';
import { handleGraphKindsGet } from '../../../nexus/api/graph-kinds.js';
import { BUILTIN_KIT_KINDS } from '../../../graph-kinds/registry.js';
import type { SimWorldScenario } from '../types.js';

const agentsDir = resolve(import.meta.dir, '../../../../graphs/loop-agents');
// The expectation is read from where each thing declares its audience, not copied here: built-in kits in the kind registry
// (absent = hq) and Elan cards in graphs/loop-agents/<id>/agent.yaml (absent = hq). The 12-13 lists went stale as kits were added.
const hqKits = () => BUILTIN_KIT_KINDS.filter((kit) => kit.kind.startsWith('kit:') && (kit.audience ?? 'hq') === 'hq').map(({ kind }) => kind).sort();
const productKits = () => BUILTIN_KIT_KINDS.filter((kit) => kit.kind.startsWith('kit:') && (kit.audience ?? 'hq') !== 'hq').map(({ kind }) => kind).sort();

function catalogHqCards(): string[] {
  return readdirSync(agentsDir).filter(id => !id.startsWith('_')).flatMap(id => {
    const file = join(agentsDir, id, 'agent.yaml');
    if (!existsSync(file)) return [];
    const doc = parse(readFileSync(file, 'utf8'));
    if (!doc || typeof doc !== 'object') throw new Error(`Invalid agent declaration: ${file}`);
    const isCanvas = doc.apiVersion === 'elanous/loop-agent@3' && typeof doc.identity?.id === 'string';
    const isResident = (doc.elan && typeof doc.elan === 'object' && !Array.isArray(doc.elan)) || doc.mode === 'resident';
    return isCanvas && isResident && doc.audience !== 'product' ? [id] : [];
  }).sort();
}

export async function expectedPalette(root: string) {
  const hqCards = catalogHqCards();
  const all = hqKits().concat(productKits()).sort();
  return {
    fresh: { kits: { workflow: productKits(), harness: productKits() }, hqCards: [] as string[], retainsCatalog: true },
    hq: { kits: { workflow: all, harness: all }, hqCards, retainsCatalog: true },
  };
}

/** Red when a fresh palette shows anything HQ declares as its own, or HQ loses part of its catalog. */
export function paletteDiffers(observed: unknown, expected: unknown): boolean {
  return JSON.stringify(observed) !== JSON.stringify(expected);
}

export async function readPalette(stateRoot: string, advanced: boolean, failList = false) {
  mkdirSync(stateRoot, { recursive: true });
  const request = (path: string) => new Request(`http://sim.invalid${path}`, {
    headers: { authorization: 'Bearer sim-owner' },
  });
  const kinds: GraphKindEntry[] = [];
  for (const graph of ['workflow', 'harness']) {
    const response = failList ? new Response('injected list failure', { status: 503 }) : handleGraphKindsGet(request(`/v1/graph/kinds?graph=${graph}`), {
      bearerToken: 'sim-owner',
      noAuth: false,
    }, stateRoot);
    if (!response.ok) throw new Error(`Graph kinds (${graph}): HTTP ${response.status}`);
    kinds.push(...((await response.json()) as { kinds: GraphKindEntry[] }).kinds);
  }
  const response = handleDesktopElanCards(request('/v1/desktop/elan-cards?view=catalog'), {
    authorize: () => true,
    ownerProof: () => false,
    federation: false,
    stateRoot,
    agentsDir,
  });
  if (!response.ok) throw new Error(`Editor agency cards: HTTP ${response.status}`);
  const { cards } = (await response.json()) as { cards: CanvasDesktopElanCard[] };
  const groups = advanced ? graphEditorNodeGroups(kinds, { advanced: true }) : graphEditorNodeGroups(kinds);
  const shownCards = visibleCanvasCards(cards, { advanced });
  return {
    kits: Object.fromEntries(groups.map(({ graph, kinds }) => [
      graph, kinds.map(({ kind }) => kind).filter((kind) => kind.startsWith('kit:')).sort(),
    ])),
    hqCards: shownCards.filter(({ audience }) => audience === 'hq')
      .map(({ id }) => id).sort(),
    retainsCatalog: groups.every(({ graph, kinds: shown }) => {
      const expected = kinds.filter((kind) => kind.graph === graph && (advanced || kind.audience !== 'hq'));
      return shown.length === expected.length && expected.every((kind) => shown.includes(kind));
    }) && cards.filter(({ canvas, audience }) => typeof canvas === 'string' && (advanced || audience !== 'hq'))
      .every((card) => shownCards.includes(card)),
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-PALETTE-NO-HQ-KITS-1213-OPS',
  title: 'Fresh Weave palettes hide HQ cards and HQ retains its catalog',
  async run(ctx) {
    // Production uses the device's Advanced setting. Model the fresh default and the existing HQ operator view.
    const fresh = await readPalette(join(ctx.universeRoot, 'fresh'), false);
    const hq = await readPalette(join(ctx.universeRoot, 'hq'), true);
    ctx.recorder.event('graph.palette-audience', { fresh, hq });
    const expected = await expectedPalette(ctx.universeRoot);
    const observed = { fresh, hq };
    // The check must still see a leak: one HQ kit slipped into the fresh palette has to make it red.
    const leakedKit = expected.hq.kits.workflow.find((kind) => !expected.fresh.kits.workflow.includes(kind));
    const freshWorkflow = (fresh.kits.workflow ?? []).concat(leakedKit ? [leakedKit] : []).sort();
    const leaked = { ...observed, fresh: { ...fresh, kits: { ...fresh.kits, workflow: freshWorkflow } } };
    const leakCaught = leakedKit !== undefined && paletteDiffers(leaked, expected);
    ctx.recorder.event('graph.palette-leak-control', { leakedKit, leakCaught });
    if (!leakCaught) return { ok: false, reason: 'The palette check did not see an HQ kit in a fresh palette', diff: 'leaked ' + leakedKit };
    let failure = 'not thrown';
    try {
      await readPalette(join(ctx.universeRoot, 'fresh'), false, true);
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    }
    ctx.recorder.event('graph.palette-list-failure', { injected: true, failure });

    // Restart the reader in a new process against the same isolated roots, not a cached result.
    const child = Bun.spawn([process.execPath, join(import.meta.dir, 'weave-palette-restart-child.ts'), ctx.universeRoot], {
      stdout: 'pipe', stderr: 'pipe',
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ]);
    let restarted: unknown = null;
    if (exitCode === 0) {
      try { restarted = JSON.parse(stdout); } catch { /* fail the comparison below */ }
    }
    ctx.recorder.event('graph.palette-restart', { exitCode, restarted, stderr });
    if (!paletteDiffers(observed, expected)
      && failure === 'Graph kinds (workflow): HTTP 503'
      && exitCode === 0 && !paletteDiffers(restarted, expected)) return { ok: true };
    return {
      ok: false,
      reason: 'Weave palette audience differs from the fresh and HQ expectations',
      diff: `Expected ${JSON.stringify(expected)}; observed ${JSON.stringify(observed)}; failure ${failure}; restart exit ${exitCode}, result ${JSON.stringify(restarted)}, stderr ${stderr}`,
    };
  },
}];
