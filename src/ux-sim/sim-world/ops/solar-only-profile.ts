import { spyOn } from 'bun:test';
import assert from 'node:assert/strict';
import { copyFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultJudge } from '../../../autopilot/mission-feasibility-negotiate.js';
import { debug } from '../../../debug/log.js';
import { createLLMGrowthProposer, graphGrowthLlmOptions } from '../../../graph-runner/graph-grow-llm.js';
import * as llm from '../../../llm.js';
import { judge } from '../../../llm/judge-layer.js';
import { getUserConfig, MODEL_ROLES, runWithUserConfigSnapshot } from '../../../user-config.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const pro = { provider: 'openrouter', model: 'openrouter/upstage/solar-pro4' };
const mini = { provider: 'openrouter', model: 'openrouter/upstage/solar-mini4' };
const expected = {
  implement: pro, review: pro, research: mini, planning: pro, audit: mini,
  classify: mini, 'graph-grow': pro, coordinator: pro, guardian: pro,
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SOLAR-ONLY-PROFILE',
  title: 'Verify Solar role routing and three fake OpenRouter call receipts',
  async run(ctx) {
    const path = join(ctx.universeRoot, 'solar-only-demo.json');
    copyFileSync(new URL('../../../../docs/profiles/solar-only-demo.json', import.meta.url), path);
    const profile = JSON.parse(readFileSync(path, 'utf8'));
    ctx.recorder.event('solar.profile', { roles: MODEL_ROLES, profile });
    const config = { ...getUserConfig(), roleLlm: profile.roleLlm };
    const overrides = ['ELANOUS_NEGOTIATE_MODEL', 'ELANOUS_DECOMPOSE_MODEL'];
    const saved = overrides.map(key => process.env[key]);
    const resolutions: unknown[] = [];
    const log = spyOn(debug, 'log').mockImplementation((category, event, data) => {
      if (category === 'harness.role-llm' && event === 'resolve') resolutions.push(data);
    });
    const wire = spyOn(llm, 'streamLLM').mockResolvedValue('{"ok":true}');
    try {
      for (const key of overrides) delete process.env[key];
      assert.deepEqual([...MODEL_ROLES].sort(), Object.keys(expected).sort());
      assert.deepEqual(profile, { roleLlm: expected });
      assert.deepEqual(graphGrowthLlmOptions({ ...config, roleLlm: {} }), {});
      function check(role: 'classify' | 'planning' | 'graph-grow') {
        const calls = wire.mock.calls.map(([, , opts]) => ({
          provider: opts?.provider?.name, model: opts?.model, usageRole: opts?.usageRole,
        }));
        ctx.recorder.event('solar.call', { role, calls, 'harness.role-llm': [...resolutions] });
        assert.deepEqual(calls, [{ ...expected[role], usageRole: role === 'graph-grow' ? undefined : role }]);
        assert.equal(resolutions.length, 1);
        assert.partialDeepStrictEqual(resolutions[0], { role, ...expected[role], source: 'config-role' });
        wire.mockClear();
        resolutions.length = 0;
      }
      await runWithUserConfigSnapshot(config, async () => {
        const result = await judge({ site: 'solar-profile-classify-test', prompt: 'Classify a demo request.' });
        check('classify');
        assert.equal(result.ok, true);
        await defaultJudge('Check feasibility of a demo plan.');
        check('planning');
        const entry = 'judge';
        const terminal = 'done';
        const proposed = 'research';
        wire.mockResolvedValue(JSON.stringify({
          node: { nodeId: proposed, kind: 'agent', recipe: 'none', maxVisits: 1 },
          returnTo: entry, reason: 'Research the unseen outcome.',
        }));
        const proposal = await createLLMGrowthProposer()({
          graph: {
            graphId: ctx.scenarioId, version: 1, entryNode: entry, terminalNodes: [terminal],
            nodes: [
              { nodeId: entry, kind: 'judge', recipe: 'cmd:judge', maxVisits: 1 },
              { nodeId: terminal, kind: 'gate', recipe: 'none', maxVisits: 1 },
            ],
            edges: [{ from: entry, on: 'outcome', map: { ok: terminal } }],
          },
          nodeId: entry, outcome: 'needs-research', runId: ctx.scenarioId, output: 'Blocked',
        });
        check('graph-grow');
        assert.equal(proposal?.node.nodeId, 'research');
      });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error));
    } finally {
      wire.mockRestore();
      log.mockRestore();
      overrides.forEach((key, i) => {
        if (saved[i] === undefined) delete process.env[key];
        else process.env[key] = saved[i];
      });
    }
  },
}];
