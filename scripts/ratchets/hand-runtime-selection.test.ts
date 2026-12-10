import { expect, test, setDefaultTimeout } from 'bun:test';
// 출처: PREGATE-RED 44577·44564·44576 (12-09) — repo 전체 스캔 래칫이 부하 호스트에서 5.7~11s · bun 기본 5s 거짓 RED · 동작 무변경 · 상한만
setDefaultTimeout(60_000);
import { lowerGraphV2 } from '../../src/graph-v2/lower.js';
import type { HandRuntimeSelection } from '../../src/graph-v2/hand-runtime-selection.js';

function lowerHand(selection: HandRuntimeSelection) {
  return lowerGraphV2(`apiVersion: elanous.dev/graph/v2
graph: { id: hand-runtime-pregate, version: 1.0.0, layer: flow, purpose: Check hand runtime selection }
entry: hand
terminal: [done]
nodes:
  - id: hand
    type: hand-mission
    with: { task: Make a report, runtime: ${selection.runtime}, verb: ${selection.verb} }
edges:
  - { from: hand, to: done }
`);
}

test('pregate resolves all hand YAML rows to the same capability and rejects undeclared selections', () => {
  for (const runtime of ['eln', 'codex', 'claude', 'agy']) {
    for (const verb of ['watch', 'research', 'decide', 'make', 'execute', 'verify', 'remember']) {
      const lowered = lowerHand({ runtime, verb });
      expect(lowered.errors).toEqual([]);
      expect(lowered.template?.nodes.find(node => node.nodeId === 'hand')?.requires).toBe('hand.turn@1');
    }
  }
  expect(lowerHand({ runtime: 'unknown', verb: 'make' }).errors).toEqual([
    expect.objectContaining({ message: 'Unknown hand runtime "unknown"' }),
  ]);
  expect(lowerHand({ runtime: 'eln', verb: 'unknown' }).errors).toEqual([
    expect.objectContaining({ message: 'Hand runtime "eln" does not declare verb "unknown"' }),
  ]);
});
