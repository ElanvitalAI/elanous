import { createHash } from 'node:crypto';
import { gatewayHost, gitText, hqGateway, type JobInput } from './spot-hq.js';
import { pullPolicy } from './spot-jobs.js';
import { loadGrantPolicy } from './policy.js';

type Work = Pick<JobInput, 'host' | 'budget' | 'steps'> & {
  id?: string; kind: 'browser' | 'mission' | 'judge' | 'review' | 'heal-recipe' | 'rail-canary';
  repo: string; head?: string;
};

// Resolve once, before any SSH setup. Losing the relay never selects another transport.
export function queueWork(work: Work, resolve = gatewayHost, connect = hqGateway) {
  const { host, kind, budget, steps, repo } = work;
  const target = resolve(host);
  if (!target) return null;
  const port = connect(), id = work.id ?? crypto.randomUUID();
  const head = work.head ?? (kind === 'browser' || kind === 'heal-recipe' ? createHash('sha256').update(JSON.stringify(steps)).digest('hex').slice(0, 40) : gitText(repo, ['rev-parse', 'HEAD']));
  const poll = pullPolicy(loadGrantPolicy().spot!).poll;
  const end = Date.now() + budget;
  const requirements = kind === 'browser' ? { requirements: ['os:windows', 'body:browser'] } : {};
  port.enqueue(repo, { host, target, kind, budget, steps, id, head, ref: head, ...requirements }, head);
  function read() {
    const row = port.result(id);
    if (row.job.target !== target || row.job.id !== id || row.job.kind !== kind || row.job.head !== head || row.job.host !== host)
      throw Error('Mismatched spot work');
    if (!row.result && (row.expired || Date.now() >= end)) throw Error('Spot work expired');
    return row.result;
  }
  function outcome(result: NonNullable<ReturnType<typeof read>>) {
    const receipt = result.receipt as { id: string; head: string; steps: { rc: number; stdout: string; stderr: string; resolved?: string }[] };
    if (receipt.id !== id || receipt.head !== head || !receipt.steps?.length) throw Error('Invalid spot receipt');
    const last = receipt.steps.at(-1)!;
    return { kind: 'ran' as const, rc: last.rc, resolved: last.resolved, stdout: Buffer.from(last.stdout), stderr: Buffer.from(last.stderr) };
  }
  return { id, port,
    async wait() {
      let result;
      while (!(result = read())) await Bun.sleep(poll);
      return result;
    },
    outcome,
    // runNamedScene's seed callback is synchronous in the detached desk process.
    waitSync() {
      let result;
      while (!(result = read())) Bun.sleepSync(poll);
      return outcome(result);
    },
  };
}
