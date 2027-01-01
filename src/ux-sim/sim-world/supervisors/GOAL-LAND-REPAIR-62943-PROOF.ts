import { parseUnionSpec } from '../../../kit/union-spec/schema.js';
import { runPattern } from '../../../kit/union-spec/run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-62943-PROOF', title: 'Structured pattern prompts keep their language instruction',
  async run() {
    const language = 'Use plain, polite Korean for all discussion and answers, without translated English wording. Leave field names, quotes, code and names unchanged.';
    for (const topology of [
      { pattern: 'handoff', agents: [{ name: 'a', body: 'maker', scope: 'first' }, { name: 'b', body: 'checker', scope: 'second' }], first: 'a', maxHandoffs: 3 },
      { pattern: 'generator-verifier', make: { body: 'maker' }, verify: { body: 'checker', checks: ['tests'] }, maxRounds: 2 },
    ]) {
      const parsed = parseUnionSpec(JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'proof' }, spec: { goal: '이 내용을 설명해 주세요', bodies: { maker: { needs: { verbs: ['make'] } }, checker: { needs: { verbs: ['verify'] } } }, topology, failure: { retry: 0 } } }));
      if (Array.isArray(parsed)) return simWorldFailure(JSON.stringify(parsed));
      const seen: Record<string, unknown>[] = [];
      const result = await runPattern(parsed, { now: () => 1, record() {}, async check() { return { status: 'passed', evidence: 'exit 0' }; }, async launch({ task }) {
        const prompt = JSON.parse(task.prompt); seen.push(prompt);
        if (topology.pattern === 'handoff') return { ok: true, output: seen.length === 1 ? '{"done":"first","open":"second","to":"b","refusal":"outside scope"}' : '{"done":"second","open":"","result":"answer"}' };
        return { ok: true, output: prompt.role ? '{"pass":true}' : 'answer' };
      } });
      if (result.detail?.status !== 'done' || seen.length !== 2 || seen.some(p => p.answerLanguage !== language || p.goal !== '이 내용을 설명해 주세요')) return simWorldFailure(JSON.stringify({ topology: topology.pattern, result, seen }));
    }
    return { ok: true };
  },
}];
