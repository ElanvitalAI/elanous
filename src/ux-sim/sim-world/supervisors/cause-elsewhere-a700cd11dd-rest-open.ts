import assert from 'node:assert/strict';
import { runUnionDocument } from '../../../kit/union-spec/document.js';
import { causeCell, causeId } from '../../../kit/fleet-conductor/cause-elsewhere.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as sharedScenarios } from '../fleet/agent-patterns-used-everywhere.js';
import { simWorldScenarios as parentScenarios } from './cause-elsewhere-a700cd11dd.js';
import { dispatchWorkTogether } from '../../../skills/tools/work-together.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';

const body = { maker: { needs: { verbs: ['make'] } }, checker: { needs: { verbs: ['verify'] } } };
const document = (topology: unknown) => JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'rest-open' }, spec: { goal: 'deliver', bodies: body, topology, failure: { retry: 0 } } });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-A700CD11DD-REST-OPEN',
  title: 'Open checks remain together and another Union pattern still runs',
  async run(ctx) {
    const file = 'src/kit/union-spec/run.ts';
    const id = causeId(file);
    assert.equal(id, 'CAUSE-ELSEWHERE-A700CD11DD');
    const cell = causeCell(id, { file, why: 'the answer has open work' }, { pr: 701, id: 'LAND-REPAIR-701', version: '0.4.33', priority: 'P0' });
    assert.equal(cell.contract?.core?.[0]?.claim, 'src/kit/union-spec/run.ts no longer causes this on main: the answer has open work');
    assert.equal(cell.contract?.edges?.[0]?.case, 'what else uses src/kit/union-spec/run.ts stays as it is');
    // source: 내부 문서 `UNION-SPEC` — a single verification round exposes both failures.
    const verification = document({ pattern: 'generator-verifier', make: { body: 'maker' }, verify: { body: 'checker', checks: ['tests', 'lint'] }, maxRounds: 1 });
    const result = await runUnionDocument(verification, { now: () => 0, record() {}, async launch() { return { ok: true, output: 'Draft answer.' }; }, async check(check) { return { status: 'failed', evidence: check === 'tests' ? 'test failure' : 'lint failure' }; } });
    assert.equal(result.record.endReason, 'failed');
    assert.deepEqual(result.final?.open, ['tests: test failure', 'lint: lint failure', 'The run is not finished: round limit']);
    const sequential = document({ pattern: 'sequential', stages: [{ name: 'make', body: 'maker' }] });
    const other = await runUnionDocument(sequential, { now: () => 0, record() {}, async launch() { return { ok: true, output: 'done' }; } });
    assert.equal(other.record.endReason, 'done');
    assert.deepEqual(other.record.output, { make: 'done' });
    // Keep the parent import boundary and blackboard behavior beside the other callers.
    assert.deepEqual(await parentScenarios[0]!.run(ctx), { ok: true });
    // Reuse the shipped weave scene: six patterns, plus cancellation and recorded attempts.
    assert.deepEqual(await sharedScenarios[0]!.run(ctx), { ok: true });
    const previous = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    setElanousConfigDir(ctx.universeRoot);
    try {
      const chat = await dispatchWorkTogether({ document: sequential, why: 'person-chose' }, { surface: 'chat', agentDepth: 0 }, {
        async launch() { return { ok: true, output: 'Chat answer.' }; },
      });
      assert.equal(chat.ok, true);
      assert.ok('record' in chat && chat.record);
      assert.equal(chat.record.endReason, 'done');
      assert.deepEqual(chat.final, { answer: 'Chat answer.', open: [], from: ['maker'] });
    } finally {
      if (previous && source) setElanousConfigDir(previous, source); else resetElanousConfigDir();
    }
    ctx.recorder.event('rest-open', { checks: result.final?.open, other: other.record.endReason });
    return { ok: true };
  },
}];
