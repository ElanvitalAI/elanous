import { mock } from 'bun:test';
import { stringify } from 'yaml';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// source: 내부 문서 `SIMKIT` — exercise the existing fleet boundary scene's four shards and one retry.
const document = stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'lost-member-proof' }, spec: {
  goal: 'Do four independent parts', bodies: { maker: { needs: { verbs: ['make'] } } },
  topology: { pattern: 'orchestrator-workers', map: { body: 'maker', over: { items: ['alpha', 'bravo', 'charlie', 'delta'] }, shardSize: 1, maxShards: 4, prompt: 'Work on {shard}' }, reduce: { strategy: 'concat' } },
  failure: { retry: 0 },
} });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-62841-PROOF',
  title: 'Lost chat members are not answers',
  async run(ctx) {
    const agentPath = '../../../skills/tools/agent.js';
    const real = await import(agentPath);
    const calls = new Map<string, number>();
    let recover = false;
    mock.module(agentPath, () => ({ ...real, dispatchAgent: async (args: { prompt: string }) => {
      const part = ['alpha', 'bravo', 'charlie', 'delta'].find(p => args.prompt.includes(p));
      if (!part) throw new Error(`unexpected prompt: ${args.prompt}`);
      const n = (calls.get(part) ?? 0) + 1;
      calls.set(part, n);
      if (part === 'bravo') return { taskId: 'refused', output: 'NOT SPAWNED — no room' };
      if (part === 'charlie' && (!recover || n === 1)) throw new Error('body broke off');
      return { taskId: part, output: part === 'delta' ? 'The words not spawned appear in this sentence.' : `${part} answer` };
    } }));
    try {
      const { dispatchWorkTogether } = await import('../../../skills/tools/work-together.js');
      const execute = () => dispatchWorkTogether({ document, why: 'person-chose' }, { surface: 'chat', agentDepth: 0, agentCwd: ctx.universeRoot } as never);
      const failed = await execute();
      const record = 'record' in failed ? failed.record : undefined;
      const reduction = record?.output as { failed?: string[]; output?: string[] } | undefined;
      const checks: [boolean, string][] = [
        [failed.ok === false && record?.endReason === 'failed', 'lost members must fail the job'],
        [reduction?.failed?.length === 2 && reduction.output?.length === 2, 'two lost members must not count as answers'],
        [!!reduction?.output?.includes('alpha answer') && !!reduction?.output?.includes('The words not spawned appear in this sentence.'), 'real answers and ordinary mention must survive'],
        [calls.get('bravo') === 2 && calls.get('charlie') === 2, 'both losses must be retried once'],
        [!!record?.attempts.some(a => a.sentBack?.includes('not started')) && !!record?.attempts.some(a => a.sentBack?.includes('body broke off')), 'record must preserve both loss reasons'],
      ];
      calls.clear(); recover = true;
      const recovered = await execute();
      const recoveredRecord = 'record' in recovered ? recovered.record : undefined;
      const recoveredOutput = recoveredRecord?.output as { failed?: string[]; output?: string[] } | undefined;
      checks.push([recovered.ok === false && recoveredOutput?.failed?.length === 1 && recoveredOutput.output?.length === 3 && !!recoveredOutput.output.includes('charlie answer') && calls.get('charlie') === 2, 'a recovered answer must count while a refused member remains missing']);
      ctx.recorder.event('lost-members', { failed, recovered, calls: Object.fromEntries(calls) });
      for (const [pass, expected] of checks) if (!pass) return simWorldFailure(`Expected ${expected}; observed ${JSON.stringify({ failed, recovered, calls: Object.fromEntries(calls) })}`);
      return { ok: true };
    } finally { mock.restore(); }
  },
}];
