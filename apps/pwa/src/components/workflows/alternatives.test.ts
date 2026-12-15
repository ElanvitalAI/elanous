/**
 * CANVAS-ALTERNATIVES proof (0.4.12 · ops-synthetic · WORKFLOW-CANVAS §7 · §8-2).
 * C1 — the author returns 2 alternatives by default, each with node count, estimated cost and the five-check result,
 *      side by side; one is picked; the others are not stored (one ledger line «k of N»).
 * E1 — one alternative fails the scope lock → shown disabled with the reason.
 * U1 — synthetic request → 2 alternatives, pick B → only B applied.
 * SIM — seeds × random drafts × random pick → only the picked version exists, one row each.
 */
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { alternativeCards, FIVE_CHECKS, pickRequest } from './alternatives';
import { authorAlternatives, estimateGraphCost, loadAlternativesPolicy, pickAlternative, pickMark } from '../../../../../src/graph-v2/author/alternatives';
import { graphV2VersionHash, readCanvasApplyHistory } from '../../../../../src/graph-v2/author/apply-history';
import { getActiveGraphVersion, loadGraphPublishPolicy } from '../../../../../src/graph-runner/graph-publish';
import { canvasGraph } from '../../../../../src/ux-sim/sim-world/graph/canvas-chat-author';
import { DesignCheckPanel } from '../design/DesignCheckPanel';
import { NexusProvider } from '../../nexus/hooks/use-nexus-context';
import { nexusKeys } from '../../nexus/hooks/query-keys';
import { createNexusClient } from '../../nexus/client';
import { handleDesignDirectionPost } from '../../../../../src/nexus/api/design-check';
import { DESIGN_DIRECTION_PATH, DESIGN_PREVIEWS_PATH } from '../../../../../src/nexus/api/rest-route-paths';
import { applyDesignDirection } from '../../../../../src/design/apply-direction';
import { listDesignDirections, parseDeclaredDirection } from '../../../../../src/design/design-directions';

const policy = loadAlternativesPolicy();
const publishPolicy = loadGraphPublishPolicy();
const fence = (text: string) => `\`\`\`yaml\n${text}\n\`\`\``;
const hashOf = (yaml: string) => { const r = graphV2VersionHash(yaml, 'canvas-chat'); if (!r.ok) throw new Error(JSON.stringify(r.issues)); return r.hash; };

// Synthetic drafts: A tightens `summarize`, B adds a `check` gate between route and notify.
const draftA = canvasGraph.replace('{ id: summarize, type: gate }', '{ id: summarize, type: gate, max_visits: 2 }');
const draftB = canvasGraph
  .replace('  - { id: notify, type: gate }', '  - { id: check, type: gate }\n  - { id: notify, type: gate }')
  .replace('map: { ok: notify }', 'map: { ok: check }')
  .replace('  - { from: notify, to: done }', '  - { from: check, to: notify }\n  - { from: notify, to: done }');
// Out of scope for a selection of [fetch, summarize, route]: touches `notify`.
const draftOutside = canvasGraph.replace('{ id: notify, type: gate }', '{ id: notify, type: gate, max_visits: 3 }');

function depsFor(byLabel: Record<string, string>) {
  const prompts: string[] = [];
  return {
    prompts,
    // 출처: 내부 문서 `WORKFLOW-CANVAS` §7a — 저작 문이 재시도 1회를 쥐고, 엔진 자체 재시도는 끈다
    deps: { existingIds: () => new Set<string>(), maxAttempts: 1, callLLM: async (prompt: string) => {
      prompts.push(prompt);
      const label = /Alternative ([A-J]) of/u.exec(prompt)?.[1] ?? 'A';
      return fence(byLabel[label] ?? canvasGraph);
    } },
  };
}

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('C1 — two alternatives side by side', () => {
  test('default count comes from the policy; each card has node count · cost · five checks', async () => {
    const { deps, prompts } = depsFor({ A: draftA, B: draftB });
    const set = await authorAlternatives({ request: '링크 요약 → 슬랙, 확인 단계도 고려', currentYaml: canvasGraph }, deps);
    expect(set.alternatives.map((a) => a.label)).toEqual(['A', 'B'].slice(0, policy.defaultCount));
    expect(prompts.some((p) => p.includes('Alternative A of 2')) && prompts.some((p) => p.includes('Alternative B of 2'))).toBe(true);
    const cards = alternativeCards(set);
    expect(cards.map((c) => [c.label, c.nodeCount, c.enabled])).toEqual([['A', 4, true], ['B', 5, true]]);
    expect(cards[0]!.checks.map((c) => c.name)).toEqual([...FIVE_CHECKS]);
    expect(cards.every((c) => c.checks.every((check) => check.pass))).toBe(true);
    expect(cards[0]!.costLine).toBe(`걸음 ≤ ${estimateGraphCost(draftA, policy)!.steps} · 두뇌 호출 ≤ 0`);
    expect(estimateGraphCost(draftA, policy)!.steps).toBe(5); // 4 gates, summarize visits twice
    expect(cards[1]!.diffLine.startsWith('+')).toBe(true);
  });

  test('a unit call is shown as unknown inner brain calls, never as 0', () => {
    const withUnit = draftB.replace('{ id: check, type: gate }', "{ id: check, type: subgraph, call: 'review-unit@^1', budget: { inner_steps: 7 } }");
    const cost = estimateGraphCost(withUnit, policy)!;
    expect(cost).toMatchObject({ brainCalls: 0, unitCalls: 1 });
    const set = { request: 'x', baseYaml: canvasGraph, alternatives: [{ label: 'A', result: { ok: true, draftYaml: withUnit, diff: { added: [], removed: [], changed: [] }, checks: Object.fromEntries(FIVE_CHECKS.map((n) => [n, { pass: true }])) as never, applicable: true, reasons: [] }, nodeCount: 5, cost, enabled: true }] };
    expect(alternativeCards(set)[0]!.costLine).toBe(`걸음 ≤ ${cost.steps} · 두뇌 호출 0+ (유닛 1개 안은 모름)`);
  });

  test('a draft identical to the current graph is not offered (pick would write nothing)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'alt-same-'));
    try {
      const { deps } = depsFor({ A: canvasGraph, B: draftB });
      const set = await authorAlternatives({ request: 'maybe nothing', currentYaml: canvasGraph }, deps);
      expect(set.alternatives[0]).toMatchObject({ label: 'A', enabled: false, disabledReason: 'no change: same version as the current graph' });
      expect(pickAlternative(set, 'A', { by: 'p', why: 'w' }, { root })).toMatchObject({ ok: false, error: 'disabled' });
      // Even if a caller forces it, a no-change pick is refused — never «ok» with zero ledger rows.
      const forced = { ...set, alternatives: set.alternatives.map((a) => ({ ...a, enabled: true })) };
      expect(pickAlternative(forced, 'A', { by: 'p', why: 'w' }, { root })).toMatchObject({ ok: false, error: 'no_change' });
      expect(readCanvasApplyHistory('canvas-chat', { root })).toEqual([]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('count is bounded by the policy', async () => {
    const { deps } = depsFor({});
    await expect(authorAlternatives({ request: 'x', count: policy.maxCount + 1 }, deps)).rejects.toThrow('count');
  });
});

describe('E1 — a scope-lock failure is a disabled card with its reason', () => {
  test('A edits outside the selection → disabled «범위 밖 변경»; B stays pickable; picking A is refused', async () => {
    const { deps } = depsFor({ A: draftOutside, B: draftA });
    const set = await authorAlternatives({ request: '요약만 손봐', currentYaml: canvasGraph, scope: { nodeIds: ['fetch', 'summarize', 'route'] } }, deps);
    const cards = alternativeCards(set);
    expect(cards[0]).toMatchObject({ label: 'A', enabled: false });
    expect(cards[0]!.disabledReason).toMatch(/^scope: 범위 밖 변경 1건/u);
    expect(cards[0]!.checks.find((c) => c.name === 'scope')!.pass).toBe(false);
    expect(cards[1]).toMatchObject({ label: 'B', enabled: true });
    expect(() => pickRequest(cards, 'A')).toThrow('범위 밖');
    expect(pickRequest(cards, 'B')).toEqual({ label: 'B' });
    const root = mkdtempSync(join(tmpdir(), 'alt-e1-'));
    try {
      expect(pickAlternative(set, 'A', { by: 'test', why: 'scope' }, { root })).toMatchObject({ ok: false, error: 'disabled' });
      expect(readCanvasApplyHistory('canvas-chat', { root })).toEqual([]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('U1 — pick B → only B applied', () => {
  test('one version moves to B · one ledger row «2안 중 B» · A is stored nowhere', async () => {
    const root = mkdtempSync(join(tmpdir(), 'alt-u1-'));
    try {
      const { deps } = depsFor({ A: draftA, B: draftB });
      const set = await authorAlternatives({ request: '확인 단계 추가', currentYaml: canvasGraph }, deps);
      const picked = pickAlternative(set, 'B', { by: 'person', why: '확인 단계' }, { root, now: () => 'T' });
      expect(picked.ok).toBe(true);
      const rows = readCanvasApplyHistory('canvas-chat', { root });
      expect(rows).toHaveLength(1);
      expect(rows[0]!.why).toBe(`확인 단계 · ${pickMark(2, 'B')}`);
      expect(rows[0]!.why.endsWith('2안 중 B')).toBe(true);
      const active = getActiveGraphVersion('canvas-chat', root, publishPolicy)!;
      expect(active.activeVersion).toBe(hashOf(draftB));
      expect(Object.keys(active.versions).sort()).toEqual([hashOf(canvasGraph), hashOf(draftB)].sort());
      expect(Object.keys(active.versions)).not.toContain(hashOf(draftA));
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('a brand-new graph (no base) is not applied from an alternative', async () => {
    const { deps } = depsFor({ A: draftA, B: draftB });
    const set = await authorAlternatives({ request: 'new' }, deps);
    expect(pickAlternative(set, 'B', { by: 'p', why: 'w' }, { root: mkdtempSync(join(tmpdir(), 'alt-new-')) })).toMatchObject({ ok: false, error: 'no_base' });
  });
});

describe('SIM — seeds × random drafts × random pick', () => {
  test('only the picked version is stored, one row per pick, disabled drafts never applied', async () => {
    const SEEDS = 12;
    const variants = [draftA, draftB, draftOutside, canvasGraph.replace('{ id: fetch, type: gate }', '{ id: fetch, type: gate, max_visits: 2 }')];
    let sims = 0; let passed = 0; let disabledSeen = 0;
    const failures: string[] = [];
    for (let seed = 1; seed <= SEEDS; seed++) {
      const r = rng(seed);
      const pickVariant = () => variants[Math.floor(r() * variants.length)]!;
      const byLabel = { A: pickVariant(), B: pickVariant() };
      const scoped = r() < 0.5;
      const root = mkdtempSync(join(tmpdir(), `alt-sim-${seed}-`));
      sims++;
      try {
        const { deps } = depsFor(byLabel);
        const set = await authorAlternatives({ request: `sim ${seed}`, currentYaml: canvasGraph, ...(scoped ? { scope: { nodeIds: ['fetch', 'summarize', 'route'] } } : {}) }, deps);
        const label = r() < 0.5 ? 'A' : 'B';
        const alt = set.alternatives.find((a) => a.label === label)!;
        const sameAsBase = hashOf(alt.result.draftYaml) === hashOf(canvasGraph);
        if (!alt.enabled) disabledSeen++;
        const out = pickAlternative(set, label, { by: 'sim', why: `seed ${seed}` }, { root });
        const rows = readCanvasApplyHistory('canvas-chat', { root });
        const active = getActiveGraphVersion('canvas-chat', root, publishPolicy);
        const other = set.alternatives.find((a) => a.label !== label)!;
        let ok: boolean;
        if (!alt.enabled || sameAsBase) ok = !out.ok && rows.length === 0 && !active;
        else {
          ok = out.ok && rows.length === 1 && rows[0]!.why.endsWith(pickMark(2, label)) && active?.activeVersion === hashOf(alt.result.draftYaml);
          const otherHash = hashOf(other.result.draftYaml);
          if (otherHash !== hashOf(alt.result.draftYaml) && otherHash !== hashOf(canvasGraph)) ok &&= !Object.keys(active?.versions ?? {}).includes(otherHash);
        }
        if (ok) passed++; else failures.push(`seed ${seed}: pick ${label} enabled=${alt.enabled} out=${JSON.stringify(out).slice(0, 160)}`);
      } finally { rmSync(root, { recursive: true, force: true }); }
    }
    console.log(`[CANVAS-ALTERNATIVES SIM] seeds=${SEEDS} sims=${sims} passed=${passed} disabledPicks=${disabledSeen}`);
    expect(failures).toEqual([]);
    expect(passed).toBe(sims);
  }, 120_000);
});

test('design comparison keeps two drafts together with the SimKit verdict and picks only one', async () => {
  const { designComparisonCard, pickDesignAlternative } = await import('./alternatives');
  const drafts = [{ label: 'A', design: { title: 'first' } }, { label: 'B', design: { title: 'second' } }] as const;
  const card = designComparisonCard(drafts, { verdict: 'b-better' });
  expect(card.alternatives.map((a) => a.label)).toEqual(['A', 'B']);
  expect(card.badge).toBe('b-better');
  expect(pickDesignAlternative(drafts, 'B')).toEqual({ title: 'second' });
  expect(designComparisonCard(drafts, null).badge).toBe('미측정');
  expect(pickDesignAlternative(drafts, 'A')).toEqual({ title: 'first' });
});

test('design comparison shows both drafts and persists only B through Design Check', async () => {
  const { createElement } = await import('react');
  const { act, create } = await import('react-test-renderer');
  const { QueryClient } = await import('@tanstack/react-query');
  const { readFileSync, writeFileSync } = await import('node:fs');
  const { parse } = await import('yaml');
  const { proof } = parse(readFileSync(new URL(
    '../../../../../src/ux-sim/worlds/packs/land/GOAL-POST-LAND-CORE-45707-PROOF.yaml',
    import.meta.url,
  ), 'utf8')) as { proof: { baseUrl: string; checkPath: string; documentName: string } };

  const choices = listDesignDirections();
  const offset = Number(process.env.DESIGN_COMPARISON_SEED ?? 0) % choices.length;
  const drafts = [choices[offset]!, choices[(offset + 1) % choices.length]!].map((direction) => ({
    ...direction, source: 'theme' as const, typography: null, category: null,
  }));
  const [a, b] = drafts;
  const root = mkdtempSync(join(process.env.DESIGN_COMPARISON_UNIVERSE ?? tmpdir(), 'design-comparison-'));
  const documentPath = join(root, proof.documentName);
  const original = '# Project design\n\nKeep this project guidance.\n';
  writeFileSync(documentPath, original);
  const status = () => parseDeclaredDirection(readFileSync(documentPath, 'utf8')).declared;
  const check = (available = drafts) => ({
    ok: true as const, repoRoot: root, repoSource: 'config' as const, documentPath,
    craftDirectory: root, availableRulebooks: [], declaredRulebooks: [], unavailableRulebooks: [], exitCode: 0,
    directions: { declared: status(), unavailable: null, available },
  });
  const posts: unknown[] = [];
  let waitForSave: Promise<Response> | undefined;
  const client = createNexusClient({
    baseUrl: proof.baseUrl,
    fetchImpl: Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const path = new URL(request.url).pathname;
      if (path === DESIGN_PREVIEWS_PATH && request.method === 'GET') return Response.json({ previews: [] });
      if (path === proof.checkPath && request.method === 'GET') return Response.json(check());
      if (path !== DESIGN_DIRECTION_PATH || request.method !== 'POST') throw new Error(`Unexpected request: ${request.method} ${path}`);
      waitForSave = (async () => {
        posts.push(await request.clone().json());
        return handleDesignDirectionPost(request, {
          defaultRepo: () => root,
          repoRoot: () => root,
          applyDirection: (path, id) => applyDesignDirection(path, id, { systemsDir: root, librarySystemsDir: root }),
          logSelection: () => {},
        });
      })();
      return waitForSave;
    }, { preconnect: () => {} }),
  });
  const queries = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  queries.setQueryData(nexusKeys.designCheck(), check([a!]));
  const global = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previousAct = global.IS_REACT_ACT_ENVIRONMENT;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  let screen: ReturnType<typeof create> | undefined;
  const renderPanel = (key: string) => createElement(NexusProvider, {
    key, client, queryClient: queries, children: createElement(DesignCheckPanel, { lang: 'en' }),
  });
  try {
    await act(async () => { screen = create(renderPanel('single')); });
    expect(screen!.root.findByProps({ 'data-direction': a!.id }).findByType('button').props.disabled).toBe(false);
    expect(screen!.root.findAllByProps({ 'data-el': 'design.comparison' })).toEqual([]);
    await act(async () => {
      queries.setQueryData(nexusKeys.designCheck(), check());
      screen!.update(renderPanel('comparison'));
    });
    const comparison = screen!.root.findByProps({ 'data-el': 'design.comparison' });
    const cards = comparison.findAll((item) => item.type === 'li' && typeof item.props['data-direction'] === 'string');
    expect(cards.map((card) => card.props['data-direction'])).toEqual([a!.id, b!.id]);
    expect(comparison.findAllByProps({ 'data-el': 'design.comparison.verdict' }).map((badge) => badge.children)).toEqual([['미측정']]);
    expect(posts).toEqual([]);
    expect(readFileSync(documentPath, 'utf8')).toBe(original);
    const pick = cards[1]!.findByType('button');
    await act(async () => { pick.props.onClick(); });
    expect((await waitForSave)?.status).toBe(200);
    expect(posts).toEqual([{ id: b!.id }]);
    expect(status()).toBe(b!.id);
    expect(readFileSync(documentPath, 'utf8')).toContain(original.trim());
  } finally {
    if (screen) await act(async () => { screen!.unmount(); });
    queries.clear();
    global.IS_REACT_ACT_ENVIRONMENT = previousAct;
    rmSync(root, { recursive: true, force: true });
  }
});
