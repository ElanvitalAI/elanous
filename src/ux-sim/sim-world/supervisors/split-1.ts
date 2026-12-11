import type { SpawnLedger, SpawnLine, SubAgentResult, SubAgentSpec } from '../../../guardian-agent/subagents.js';
import { childProcessRunner } from '../../../kit/loop-sub/sub-child.js';
import { runSubAgentsParallel, type AsyncSubAgentRunner } from '../../../kit/loop-sub/sub-tick.js';
import type { SimWorldRecorder, SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const cell = 'SPLIT-1';
const now = new Date('2026-12-11T00:00:00.000Z');

function spec(id: string): SubAgentSpec {
  return { id, name: id, duty: '', absorbs: [], kpi: `${id} kpi`, rights: [], everyMin: 15, events: [], ttlMin: 5 };
}

function ledger(): SpawnLedger {
  const lines: SpawnLine[] = [];
  return {
    open(input) {
      const line: SpawnLine = { ...input, id: `${input.agent}-${lines.length + 1}`, generation: 1, heartbeatAt: input.at };
      lines.push(line);
      return line;
    },
    close(line, outcome, at) {
      const index = lines.findIndex(candidate => candidate.id === line.id);
      if (index >= 0) lines[index] = { ...lines[index]!, closedAt: at, outcome };
    },
    openLines: () => lines.filter(line => !line.closedAt),
  };
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

async function runChildBehavior(): Promise<SimWorldScenarioOutcome> {
  const pids: Record<string, number> = {};
  const executable = process.execPath;
  const script = (body: string) => [executable, '-e', body];
  const runners: Record<string, AsyncSubAgentRunner> = {
    success: childProcessRunner(script("console.log('noise'); console.log(JSON.stringify({kpi:{value:'child result',ok:true},actions:['done']}))"), { onSpawn: pid => { pids.success = pid; } }),
    failure: childProcessRunner(script("console.error('child failed'); process.exit(3)"), { onSpawn: pid => { pids.failure = pid; } }),
    timeout: childProcessRunner(script('Bun.sleepSync(60000)'), { onSpawn: pid => { pids.timeout = pid; } }),
    peer: childProcessRunner(script("console.log(JSON.stringify({kpi:{value:'peer ok',ok:true},actions:[]}))"), { onSpawn: pid => { pids.peer = pid; } }),
  };
  const due = Object.keys(runners).map(id => ({ spec: spec(id), why: 'SPLIT-1 scene' }));
  const result = await runSubAgentsParallel({
    due,
    runners,
    ledger: ledger(),
    now,
    resource: () => 'local',
    budgetMs: 1200,
    retryMax: 0,
  });
  await Bun.sleep(100);
  const byAgent = new Map(result.outcomes.map(outcome => [outcome.agent, outcome]));
  const success = result.ran.find(row => row.agent === 'success');
  const peer = result.ran.find(row => row.agent === 'peer');
  const ok = success?.value === 'child result'
    && success.ok === true
    && peer?.value === 'peer ok'
    && peer.ok === true
    && byAgent.get('success')?.end === 'ok'
    && byAgent.get('failure')?.end === 'threw'
    && byAgent.get('timeout')?.end === 'budget'
    && byAgent.get('peer')?.ok === true
    && pids.timeout !== undefined
    && !alive(pids.timeout);
  return ok ? { ok: true } : {
    ok: false,
    reason: 'Child process behavior did not satisfy the SPLIT-1 boundary contract',
    diff: JSON.stringify({
      success: success?.value,
      peer: peer?.value,
      failure: byAgent.get('failure'),
      timeout: byAgent.get('timeout'),
      timeoutPid: pids.timeout,
      timeoutAlive: pids.timeout === undefined ? null : alive(pids.timeout),
    }),
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: cell,
  title: 'Child result parsing, failure isolation, and budget termination',
  run: async ({ recorder }: { recorder: Pick<SimWorldRecorder, 'event'> }) => {
    const outcome = await runChildBehavior();
    recorder.event('split-1.child-behavior', outcome);
    return outcome;
  },
}];
