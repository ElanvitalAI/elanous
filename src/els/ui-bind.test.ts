import { describe, expect, test } from 'bun:test';
import {
  authorizeUiEmitEffect,
  MISSING_BIND_PLACEHOLDER,
  parseBindUri,
  UI_BIND_SOURCES,
  UiBindingHub,
  type UiLayerPushPayload,
} from './ui-bind.js';

describe('ELS-UI-BIND 6 read-only binding sources & event-driven server push', () => {
  test('parses all 6 valid read-only binding schemes and rejects unknown schemes or undigested bus types', () => {
    expect(UI_BIND_SOURCES).toEqual(['bus', 'ledger', 'run', 'kg', 'ind', 'hitl']);
    for (const uri of [
      'bus:decision/d-101',
      'ledger:event@1/latest',
      'run:market-playbooks/fed-krw',
      'kg:chain/fed-krw',
      'ind:quote/USDKRW/last?window=5d',
      'hitl:order/next',
    ]) {
      const res = parseBindUri(uri);
      expect(res.ok).toBe(true);
    }

    expect(parseBindUri('http:evil/endpoint').ok).toBe(false);
    expect(parseBindUri('bus:raw-dump/1').ok).toBe(false);
  });

  test('pushes event updates only to subscribed layers with 0 polling timers, em-dash missing fallback, and 0 subscriptions after close', () => {
    let nowMs = 10_000;
    const hub = new UiBindingHub({ now: () => nowMs, coalesceMs: 250 }); // 출처: 내부 문서 `ELS-UI-YAML` §5
    expect(hub.pollingTimerCount()).toBe(0);
    expect(hub.activeSubscriptionCount()).toBe(0);

    const pushesA: UiLayerPushPayload[] = [];
    const pushesB: UiLayerPushPayload[] = [];

    const openA = hub.openLayer('layer-quote', ['ind:quote/USDKRW/last', 'hitl:order/next'], (p) => pushesA.push(p));
    expect(openA.ok).toBe(true);
    if (openA.ok) {
      expect(openA.snapshot.values['ind:quote/USDKRW/last']).toBe(MISSING_BIND_PLACEHOLDER);
      expect(openA.snapshot.missing).toEqual(['ind:quote/USDKRW/last', 'hitl:order/next']);
      expect(openA.snapshot.toast).toContain('ind:quote/USDKRW/last');
    }

    const openB = hub.openLayer('layer-ribbon', ['ledger:event@1/latest'], (p) => pushesB.push(p));
    expect(openB.ok).toBe(true);
    expect(hub.activeSubscriptionCount()).toBe(3);

    // Publish quote event -> pushes ONLY to layer-quote, NOT layer-ribbon
    const pub1 = hub.publish('ind:quote/USDKRW/last', 1384.5);
    expect(pub1.ok).toBe(true);
    expect(pub1.notifiedLayers).toEqual(['layer-quote']);
    expect(pushesA.length).toBe(1);
    expect(pushesB.length).toBe(0);
    expect(pushesA[0]!.values['ind:quote/USDKRW/last']).toBe(1384.5);
    expect(pushesA[0]!.values['hitl:order/next']).toBe(MISSING_BIND_PLACEHOLDER);

    // Burst within 250ms coalesce window -> held until window elapses
    nowMs += 50;
    hub.publish('hitl:order/next', { id: 'ord-9', title: 'Buy 005930' });
    expect(pushesA.length).toBe(1);
    nowMs += 250;
    expect(hub.flushCoalesced()).toEqual(['layer-quote']);
    expect(pushesA.length).toBe(2);
    expect(pushesA[1]!.missing).toEqual([]);
    expect(pushesA[1]!.values['hitl:order/next']).toEqual({ id: 'ord-9', title: 'Buy 005930' });

    // Close all layers -> 0 active subscriptions
    hub.closeLayer('layer-quote');
    hub.closeLayer('layer-ribbon');
    expect(hub.activeSubscriptionCount()).toBe(0);
    expect(hub.pollingTimerCount()).toBe(0);
  });

  test('enforces act-human guard: decide succeeds only for human-key and refuses mcp/llm/graph-node', () => {
    expect(authorizeUiEmitEffect({ verb: 'decide', actor: 'human-key', args: { id: 'ord-9', choice: 'approve' } }).ok).toBe(true);
    for (const nonHuman of ['mcp', 'llm', 'graph-node'] as const) {
      const denied = authorizeUiEmitEffect({ verb: 'decide', actor: nonHuman, args: { id: 'ord-9', choice: 'approve' } });
      expect(denied.ok).toBe(false);
      if (!denied.ok) expect(denied.code).toBe('act-human-required');
    }
    expect(authorizeUiEmitEffect({ verb: 'open', actor: 'mcp' }).ok).toBe(true);
  });
});
