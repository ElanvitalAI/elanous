// SIM-WORLD supervisors · ELS-UI-COMPOSITE (0.4.8 P1 · OP)
// Proves all 6 market composite components (`price-tile`, `chain-graph-view`, `event-ribbon`,
// `approval-card`, `screen-table`, `attractiveness-gauge`) are declared purely in YAML under
// `graphs/ui/components/`, expand deterministically with defaults/slots/map/when, and reject
// missing required props fail-closed across 5 seeds.
import {
  DEFAULT_COMPOSITE_DIR,
  expandComposite,
  loadCompositeRegistry,
  parseCompositeComponent,
} from '../../../els/ui-composite.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function sceneElsUiComposite(
  ctx: SimWorldScenarioContext,
): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const registry = loadCompositeRegistry(DEFAULT_COMPOSITE_DIR);

  const requiredIds = [
    'price-tile@1',
    'chain-graph-view@1',
    'event-ribbon@1',
    'approval-card@1',
    'screen-table@1',
    'attractiveness-gauge@1',
  ] as const;

  for (const id of requiredIds) {
    if (!registry.has(id)) return fail('missing-market-composite', { id });
  }

  const sym = `SYM${seed}`;
  const expansions = [
    expandComposite(registry.get('price-tile@1')!, { symbol: sym }, { slots: { footer: [{ type: 'text', config: { value: `s${seed}` } }] } }),
    expandComposite(registry.get('chain-graph-view@1')!, { kg: `kg:chain/s${seed}`, run: `run:pb/s${seed}` }),
    expandComposite(registry.get('event-ribbon@1')!, {}),
    expandComposite(registry.get('approval-card@1')!, { request: `hitl:ord/${seed}` }),
    expandComposite(registry.get('screen-table@1')!, {}),
    expandComposite(registry.get('attractiveness-gauge@1')!, { asset: `00593${seed}` }),
  ];

  for (const res of expansions) {
    if (!res.ok || res.specs.length === 0) {
      return fail('composite-expansion-failed', res);
    }
  }

  // Required prop missing -> fail-closed
  const missing = expandComposite(registry.get('price-tile@1')!, {});
  if (missing.ok) return fail('missing-required-prop-allowed', missing);

  // map + when check
  const strip = parseCompositeComponent(`
component: war-room-strip@1
props:
  syms: { type: array, required: true }
body:
  - map: { s: "{syms}" }
    badge: { label: "{s}" }
  - when: "hitl:ord/${seed}"
    badge: { label: "APPROVE" }
`);
  const withAlert = expandComposite(strip, { syms: ['USDKRW', 'WTI', 'KOSPI'] }, { bindings: { [`hitl:ord/${seed}`]: true } });
  const withoutAlert = expandComposite(strip, { syms: ['USDKRW', 'WTI', 'KOSPI'] }, { bindings: {} });
  if (!withAlert.ok || !withoutAlert.ok || withAlert.specs.length !== 4 || withoutAlert.specs.length !== 3) {
    return fail('map-when-mismatch', { withAlert, withoutAlert });
  }

  ctx.recorder.event('sup:els-ui-composite', {
    seed,
    engine: ctx.engine,
    compositesExpanded: requiredIds.length,
  });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'ELS-UI-COMPOSITE',
    title: 'ELS-UI-COMPOSITE: 6 pure-YAML market composites expand with defaults/slots/map/when and fail-closed on missing props across 5 seeds',
    run: sceneElsUiComposite,
  },
];
