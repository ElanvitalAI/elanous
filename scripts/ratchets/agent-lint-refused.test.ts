// AGENT-LINT-REFUSED-SILENT — a change to graphs/policies/*.yaml or graphs/loop-agents/*/*.yaml (graphs/policies/agent-lint-gate.yaml
// gate.watch) may not make a loop agent lint REFUSED that was not refused at the merge base. Runs in every pregate (light · RES ·
// train ratchet shard) through graphs/policies/always-ratchets.yaml (scripts/ratchets/*.test.ts).
import { expect, setDefaultTimeout, test } from 'bun:test';
import { globMatch, newRefusals, parseAgentLintGatePolicy, runAgentLintGate, watchedFiles } from '../../src/loop-agent/v3/agent-lint-gate.js';

// 출처: lints every agent at head (⊕ base when one is refused) — ~1 s idle, loaded hosts several × that; bun default 5 s = false RED
setDefaultTimeout(60_000);

test('watch globs: policies and agent package YAML wake the gate, nothing else', () => {
  const p = { watch: ['graphs/policies/*.yaml', 'graphs/loop-agents/*/*.yaml'] };
  expect(watchedFiles(['graphs/policies/dispatch.yaml', 'graphs/loop-agents/dsp/agent.yaml', 'graphs/loop-agents/dsp/soul.md', 'graphs/policies/x/y.yaml', 'src/a.ts'], p))
    .toEqual(['graphs/policies/dispatch.yaml', 'graphs/loop-agents/dsp/agent.yaml']);
  expect(globMatch('graphs/policies/*.yaml', 'graphs/policies/a.yaml.bak')).toBe(false);
});

test('new refusals only: inherited errors pass, added errors and errors naming a changed file fail', () => {
  const base = [{ id: 'brd', ok: false, errors: ['goal.yaml drift'] }, { id: 'dsp', ok: true, errors: [] }];
  expect(newRefusals([{ id: 'brd', ok: false, errors: ['goal.yaml drift'] }, { id: 'dsp', ok: true, errors: [] }], base)).toEqual([]);
  expect(newRefusals([{ id: 'dsp', ok: false, errors: ['kpis[3].at_least: missing policy ref $policies.x'] }], base))
    .toEqual([{ id: 'dsp', errors: ['kpis[3].at_least: missing policy ref $policies.x'] }]);
  expect(newRefusals([{ id: 'brd', ok: false, errors: ['goal.yaml drift', 'not in graphs/policies/throughput-targets.yaml'] }], [{ id: 'brd', ok: false, errors: ['goal.yaml drift', 'not in graphs/policies/throughput-targets.yaml'] }], ['graphs/policies/throughput-targets.yaml']))
    .toEqual([{ id: 'brd', errors: ['not in graphs/policies/throughput-targets.yaml'] }]);
  expect(newRefusals([{ id: 'new-agent', ok: false, errors: ['bad'] }], base)).toEqual([{ id: 'new-agent', errors: ['bad'] }]);
});

test('the policy fails closed', () => {
  expect(() => parseAgentLintGatePolicy('schema: 2')).toThrow();
  expect(() => parseAgentLintGatePolicy('schema: 1\ngate: { watch: [../x] }\nruntime: { incident_owner: TC, incident_severity: P0 }')).toThrow();
  expect(parseAgentLintGatePolicy('schema: 1\ngate: { watch: [graphs/policies/*.yaml] }\nruntime: { incident_owner: tc, incident_severity: P0 }').incidentOwner).toBe('TC');
});

test('this tree adds no agent lint refusal against its merge base', () => {
  const log: string[] = [];
  const rc = runAgentLintGate({ log: m => log.push(m) });
  if (rc !== 0) console.log(log.join('\n'));
  expect(rc).toBe(0);
});
