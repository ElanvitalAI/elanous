import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_COMPOSITE_DIR,
  expandComposite,
  loadCompositeRegistry,
  parseCompositeComponent,
} from './ui-composite.js';

const SIX_MARKET_COMPOSITES = [
  'price-tile@1',
  'chain-graph-view@1',
  'event-ribbon@1',
  'approval-card@1',
  'screen-table@1',
  'attractiveness-gauge@1',
] as const;

describe('ELS-UI-COMPOSITE pure-YAML composite components', () => {
  test('loads all 6 shipped market composites from graphs/ui/components/ and expands them with defaults & interpolation', () => {
    const registry = loadCompositeRegistry(DEFAULT_COMPOSITE_DIR);
    for (const id of SIX_MARKET_COMPOSITES) {
      expect(registry.has(id)).toBe(true);
    }

    const priceRes = expandComposite(
      registry.get('price-tile@1')!,
      { symbol: 'USDKRW' },
      { slots: { footer: [{ type: 'text', config: { value: 'live 5d' } }] } },
    );
    expect(priceRes.ok).toBe(true);
    if (priceRes.ok) {
      expect(priceRes.resolvedProps.window).toBe('5d');
      expect(priceRes.specs[0]?.chrome?.title).toBe('USDKRW');
      const boxChildren = priceRes.specs[0]?.children ?? [];
      expect(boxChildren.some((c) => c.type === 'sparkline' && c.config?.bind === 'ind:quote/USDKRW/series?window=5d')).toBe(true);
      expect(boxChildren.some((c) => c.type === 'text' && c.config?.value === 'live 5d')).toBe(true);
    }

    const chainRes = expandComposite(registry.get('chain-graph-view@1')!, {
      kg: 'kg:chain/fed-krw',
      run: 'run:market-playbooks/fed-krw',
    });
    expect(chainRes.ok).toBe(true);
    if (chainRes.ok) {
      expect(chainRes.resolvedProps.light).toBe('propagate');
      expect(chainRes.specs[0]?.chrome?.title).toBe('Chain Graph · kg:chain/fed-krw');
    }

    const ribbonRes = expandComposite(registry.get('event-ribbon@1')!, {});
    expect(ribbonRes.ok).toBe(true);
    if (ribbonRes.ok) {
      expect(ribbonRes.resolvedProps.feed).toBe('ledger:event@1');
    }

    const approvalRes = expandComposite(registry.get('approval-card@1')!, { request: 'hitl:order/next' });
    expect(approvalRes.ok).toBe(true);
    if (approvalRes.ok) {
      expect(approvalRes.defaults).toEqual({ band: 'modal', focus: 'owns', blocking: true });
      expect(approvalRes.specs[0]?.chrome?.title).toBe('hitl:order/next/title');
    }

    const screenRes = expandComposite(registry.get('screen-table@1')!, {});
    expect(screenRes.ok).toBe(true);

    const gaugeRes = expandComposite(registry.get('attractiveness-gauge@1')!, { asset: '005930' });
    expect(gaugeRes.ok).toBe(true);
    if (gaugeRes.ok) {
      expect(gaugeRes.resolvedProps.horizon).toBe('6-tier');
      expect(gaugeRes.specs[0]?.chrome?.title).toBe('Attractiveness · 005930');
    }
  });

  test('rejects missing required props and forbidden expression syntax fail-closed', () => {
    const registry = loadCompositeRegistry(DEFAULT_COMPOSITE_DIR);
    const missing = expandComposite(registry.get('price-tile@1')!, {});
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.errors[0]).toContain('missing required prop "symbol"');
    }

    const badExpr = parseCompositeComponent(`
component: bad-expr@1
props:
  sym: { type: string, required: true }
body:
  - text: { value: "{{sym + 1}}" }
`);
    const badRes = expandComposite(badExpr, { sym: 'WTI' });
    expect(badRes.ok).toBe(false);
    if (!badRes.ok) {
      expect(badRes.errors[0]).toContain('forbidden expression');
    }
  });

  test('supports map iteration and when visibility guard', () => {
    const def = parseCompositeComponent(`
component: multi-strip@1
props:
  symbols: { type: array, required: true }
body:
  - map: { sym: "{symbols}" }
    badge: { label: "{sym}" }
  - when: "hitl:order/next"
    badge: { label: "PENDING" }
`);
    const hidden = expandComposite(def, { symbols: ['USDKRW', 'WTI', 'KOSPI'] }, { bindings: {} });
    expect(hidden.ok).toBe(true);
    if (hidden.ok) {
      expect(hidden.specs.map((s) => s.config?.label)).toEqual(['USDKRW', 'WTI', 'KOSPI']);
    }

    const shown = expandComposite(
      def,
      { symbols: ['USDKRW', 'WTI'] },
      { bindings: { 'hitl:order/next': { id: 'ord-1' } } },
    );
    expect(shown.ok).toBe(true);
    if (shown.ok) {
      expect(shown.specs.map((s) => s.config?.label)).toEqual(['USDKRW', 'WTI', 'PENDING']);
    }
  });
});
