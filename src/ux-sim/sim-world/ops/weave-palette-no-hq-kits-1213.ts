import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { graphEditorNodeGroups } from '../../../../apps/pwa/src/components/editor/graph-editor-mode.js';
import { visibleCanvasCards } from '../../../../apps/pwa/src/components/workflows/canvas-card-audience.js';
import type { GraphKindEntry } from '../../../../apps/pwa/src/nexus/client.js';
import { handleDesktopElanCards, type CanvasDesktopElanCard } from '../../../nexus/api/desktop-elan-cards.js';
import { handleGraphKindsGet } from '../../../nexus/api/graph-kinds.js';
import type { SimWorldScenario } from '../types.js';

const agentsDir = resolve(import.meta.dir, '../../../../graphs/loop-agents');
const expectedHqKits = [
  'kit:bottleneck-doctor', 'kit:brain-supply', 'kit:chaos-drill', 'kit:cos-capacity',
  'kit:git-ref-hygiene', 'kit:host-pick', 'kit:mail-route', 'kit:phase-guard', 'kit:reap',
  'kit:receipt', 'kit:secret-lease', 'kit:trigger-lock',
];
const expectedHqCards = [
  'bottleneck-doctor', 'dsp', 'fed-auditor', 'guardian', 'judge-butler', 'review-loop', 'run-doctor',
];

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
  const response = handleDesktopElanCards(request('/v1/desktop/elan-cards'), {
    authorize: () => true,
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
    hqCards: shownCards.filter(({ id, audience }) => audience === 'hq' || expectedHqCards.includes(id))
      .map(({ id }) => id).sort(),
    retainsCatalog: groups.every(({ graph, kinds: shown }) => {
      const expected = kinds.filter((kind) => kind.graph === graph && (advanced || kind.audience !== 'hq'));
      return shown.length === expected.length && expected.every((kind) => shown.includes(kind));
    }) && cards.filter(({ canvas, audience }) => typeof canvas === 'string' && (advanced || audience !== 'hq'))
      .every((card) => shownCards.includes(card)),
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-PALETTE-NO-HQ-KITS-1213',
  title: 'Fresh Weave palettes hide HQ cards and HQ retains its catalog',
  async run(ctx) {
    // Production uses the device's Advanced setting. Model the fresh default and the existing HQ operator view.
    const fresh = await readPalette(join(ctx.universeRoot, 'fresh'), false);
    const hq = await readPalette(join(ctx.universeRoot, 'hq'), true);
    ctx.recorder.event('graph.palette-audience', { fresh, hq });
    const expected = {
      fresh: { kits: { workflow: [], harness: [] }, hqCards: [], retainsCatalog: true },
      hq: { kits: { workflow: expectedHqKits, harness: expectedHqKits }, hqCards: expectedHqCards, retainsCatalog: true },
    };
    const observed = { fresh, hq };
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
    if (JSON.stringify(observed) === JSON.stringify(expected)
      && failure === 'Graph kinds (workflow): HTTP 503'
      && exitCode === 0 && JSON.stringify(restarted) === JSON.stringify(expected)) return { ok: true };
    return {
      ok: false,
      reason: 'Weave palette audience differs from the fresh and HQ expectations',
      diff: `Expected ${JSON.stringify(expected)}; observed ${JSON.stringify(observed)}; failure ${failure}; restart exit ${exitCode}, result ${JSON.stringify(restarted)}, stderr ${stderr}`,
    };
  },
}];
