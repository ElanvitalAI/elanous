// SIM-WORLD supervisors · ELS-UI-PRIMITIVES (0.4.8 P1 · OP)
// Proves all 12 primitive families (16 node types) pass `lintUiPrimitives`, render exact
// viewport matrices across 3 sizes, and reject unknown primitive types fail-closed across 5 seeds.
import {
  lintUiPrimitives,
  renderPrimitiveNode,
  UI_PRIMITIVE_FAMILIES,
  UI_PRIMITIVE_TYPES,
} from '../../../els/ui-primitives.js';
import type { WidgetSpec } from '../../../ui/declarative/spec.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function sceneElsUiPrimitives(
  ctx: SimWorldScenarioContext,
): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  if (UI_PRIMITIVE_FAMILIES.length !== 12 || UI_PRIMITIVE_TYPES.length !== 16) {
    return fail('vocabulary-size-mismatch', {
      families: UI_PRIMITIVE_FAMILIES.length,
      types: UI_PRIMITIVE_TYPES.length,
    });
  }

  const specs: readonly { type: string; spec: WidgetSpec; token: string }[] = [
    { type: 'text', spec: { type: 'text', config: { value: 100 + seed, fmt: 'num:1' } }, token: `${(100 + seed).toFixed(1)}` },
    { type: 'badge', spec: { type: 'badge', config: { label: `S${seed}`, tone: 'ok' } }, token: `[+S${seed}]` },
    { type: 'button', spec: { type: 'button', config: { label: 'Approve', key: 'y' } }, token: '< [y] Approve >' },
    { type: 'input', spec: { type: 'input', config: { value: `q-${seed}` } }, token: `› q-${seed}_` },
    { type: 'gauge', spec: { type: 'gauge', config: { label: 'SCORE', value: 0.5 + seed * 0.05 } }, token: 'SCORE' },
    { type: 'sparkline', spec: { type: 'sparkline', config: { label: '5d', values: [1, 2 + seed, 3, 5] } }, token: '5d ' },
    { type: 'bar', spec: { type: 'bar', config: { labels: ['Macro', 'Flow'], values: [30, 10 + seed] } }, token: 'Macro' },
    { type: 'list', spec: { type: 'list', config: { items: ['Alpha', `Item-${seed}`], selected: 1 } }, token: `▸ Item-${seed}` },
    { type: 'table', spec: { type: 'table', config: { columns: ['ID', 'V'], rows: [{ ID: `S${seed}`, V: seed * 10 }] } }, token: `S${seed}` },
    { type: 'canvas', spec: { type: 'canvas', config: { nodes: [{ id: 'a', label: 'A', state: 'lit' }, { id: 'b', label: 'B', state: 'dim' }], edges: [{ from: 'a', to: 'b' }] } }, token: '◉[A] ─ ○[B]' },
    { type: 'log', spec: { type: 'log', config: { lines: [`ev-${seed}`], flow: true } }, token: `» ev-${seed}` },
    { type: 'slot', spec: { type: 'slot', config: { name: 'footer' } }, token: '<slot:footer>' },
    { type: 'box', spec: { type: 'box', chrome: { title: `Box-${seed}` }, children: [{ type: 'text', config: { value: 'inside' } }] }, token: `Box-${seed}` },
    { type: 'row', spec: { type: 'row', children: [{ type: 'text', config: { value: 'L' } }, { type: 'text', config: { value: 'R' } }] }, token: 'R' },
    { type: 'column', spec: { type: 'column', children: [{ type: 'text', config: { value: 'T' } }, { type: 'text', config: { value: 'B' } }] }, token: 'B' },
    { type: 'stack', spec: { type: 'stack', children: [{ type: 'text', config: { value: 'BG' } }, { type: 'badge', config: { label: 'FG' } }] }, token: '[FG]' },
  ];

  const sizes = [
    { w: 30, h: 4 },
    { w: 50, h: 6 },
    { w: 80, h: 8 },
  ] as const;

  for (const item of specs) {
    const lint = lintUiPrimitives(item.spec);
    if (!lint.ok) return fail('primitive-lint-failed', { type: item.type, issues: lint.issues });
    for (const vp of sizes) {
      const rows = renderPrimitiveNode(item.spec, vp);
      if (rows.length !== vp.h || rows.some((r) => r.length !== vp.w)) {
        return fail('primitive-viewport-mismatch', { type: item.type, vp, rows });
      }
      if (!rows.join('\n').includes(item.token)) {
        return fail('primitive-token-missing', { type: item.type, token: item.token, rows });
      }
    }
  }

  // Fail-closed unknown type check
  const bad = lintUiPrimitives({ type: `unknown-prim-${seed}`, config: {} });
  if (bad.ok || bad.issues[0]?.code !== 'unknown-primitive') {
    return fail('unknown-primitive-not-rejected', bad);
  }

  ctx.recorder.event('sup:els-ui-primitives', {
    seed,
    engine: ctx.engine,
    families: UI_PRIMITIVE_FAMILIES.length,
    primitivesTested: specs.length,
    sizesPerPrimitive: sizes.length,
  });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'ELS-UI-PRIMITIVES',
    title: 'ELS-UI-PRIMITIVES: closed 12-family (16-type) primitive renderers pass 3-size snapshots and reject unknown types across 5 seeds',
    run: sceneElsUiPrimitives,
  },
];
