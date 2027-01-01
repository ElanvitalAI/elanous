import { stringify } from 'yaml';
import type { SimWorldScenario } from '../types.js';
import { simWorldFailure } from '../types.js';
import { dispatchWorkTogether } from '../../../skills/tools/work-together.js';

const id = 'SIX-WAYS-MEMBERS-HAVE-NAMES-DISPATCH';
const prefix = '같은시작'.repeat(10);
const cases = [
  { topology: { pattern: 'sequential', stages: [{ name: '준비', body: 'shared' }, { name: '마무리', body: 'shared' }] }, expected: ['준비', '마무리'] },
  { topology: { pattern: 'orchestrator-workers', map: { body: 'shared', over: { items: [prefix + '하나', prefix + '둘'] }, shardSize: 1, maxShards: 2 }, reduce: { strategy: 'concat' } }, expected: [prefix.slice(0, 40), prefix.slice(0, 38) + ' 2'] },
  { topology: { pattern: 'handoff', agents: [{ name: '분석', body: 'shared', scope: 'analysis' }, { name: '검토', body: 'shared', scope: 'review' }], first: '분석', maxHandoffs: 2 }, expected: ['분석', '검토'] },
  { topology: { pattern: 'generator-verifier', make: { body: 'writer' }, verify: { body: 'checker', checks: ['check'] }, maxRounds: 2 }, expected: ['make', 'verify'] },
  { topology: { pattern: 'group-chat', members: [{ name: '찬성', body: 'shared' }, { name: '반대', body: 'shared' }], chair: '찬성', maxTurns: 3, decide: 'evidence' }, expected: ['찬성', '반대', '찬성'] },
  { topology: { pattern: 'blackboard', tasks: ['첫째', '둘째'], workers: [{ name: '작업자', body: 'shared' }], claimFor: '1s' }, expected: ['작업자', '작업자'] },
];
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id, title: 'Every way records the document participant', async run(ctx) {
  for (const { topology, expected } of cases) {
    const document = stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'names' }, spec: {
      goal: '합성 과제', bodies: { shared: { needs: { verbs: ['make'] } }, writer: { needs: { verbs: ['make'] } }, checker: { needs: { verbs: ['verify'] } } }, topology,
    } });
    let calls = 0;
    const outside = { check: async () => ({ status: 'passed' as const, evidence: 'observed' }), launch: async () => {
      const n = ++calls;
      const answer = topology.pattern === 'handoff' ? (n === 1 ? { done: '분석', open: '검토', to: '검토', refusal: 'scope' } : { done: '완료', open: '', result: '완료' })
        : topology.pattern === 'group-chat' ? (n === 3 ? { answer: '완료', newFacts: [], decision: { choice: '선택', evidence: '근거', openDoubt: '없음' } } : { answer: '의견', newFacts: [`근거${n}`] })
        : topology.pattern === 'blackboard' ? { answer: '완료' }
        : topology.pattern === 'generator-verifier' && n === 2 ? { pass: true } : '완료';
      return { ok: true, output: typeof answer === 'string' ? answer : JSON.stringify(answer) };
    } };
    const result = await dispatchWorkTogether({ document, why: 'person-chose' }, { surface: 'chat', agentDepth: 0, agentCwd: ctx.universeRoot } as never, outside);
    const record = 'record' in result ? result.record : undefined;
    const names = record?.attempts.map(a => a.name);
    if (!result.ok || JSON.stringify(names) !== JSON.stringify(expected) || !record?.attempts.every(a => /^pool-\d+$/.test(a.who) && /^(task|pattern)-\d+$/.test(a.task)))
      return simWorldFailure(`Expected ${topology.pattern} complete with names ${JSON.stringify(expected)} and technical numbers; observed ${JSON.stringify(result)}`);
    ctx.recorder.event(id, { pattern: topology.pattern, attempts: record.attempts });
  }
  return { ok: true };
} }];
