import { createHash } from 'node:crypto';
import { gatewayHost, gitText, hqGateway, officeGateway, type JobInput } from './spot-hq.js';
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

export class OfficeRefused extends Error {}
export type OfficeTransport = (op: 'enqueue' | 'result' | 'event', input: object, signal: AbortSignal) => Promise<unknown>;
// Same jobs and receipts as browser work; async relay I/O lets the caller enforce its deadline.
export async function queueOfficeWork(host: string, step: object, budget: number, poll: number,
  signal: AbortSignal, transport?: OfficeTransport) {
  const send = transport ?? officeGateway;
  const id = crypto.randomUUID(), head = createHash('sha256').update(JSON.stringify(step)).digest('hex').slice(0, 40);
  signal.throwIfAborted();
  const accepted = await send('enqueue', { id, host, target: host, kind: 'office-check', steps: [step],
    budget, deadline: Date.now() + budget, head, ref: head, requirements: ['os:windows'] }, signal) as { id?: string };
  if (accepted?.id !== id) throw Error('Office enqueue mismatch');
  for (;;) {
    signal.throwIfAborted();
    const row = await send('result', { id }, signal) as import('./spot-hq.js').SpotResult;
    if (row.job?.id !== id || row.job.target !== host || row.job.host !== host || row.job.kind !== 'office-check' || row.job.head !== head)
      throw new OfficeRefused('Office receipt mismatch');
    if (row.result) {
      const r = row.result.receipt as { id: string; head: string; steps: { rc: number; stdout: string }[] };
      if (row.result.seat !== host || r?.id !== id || r.head !== head || r.steps?.length !== 1 || r.steps[0]?.rc !== 0)
        throw new OfficeRefused('Office member refused');
      return JSON.parse(r.steps[0].stdout) as unknown;
    }
    if (row.expired) throw Error('Office lease expired');
    await new Promise<void>(resolve => {
      const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
      const timer = setTimeout(done, poll);
      signal.addEventListener('abort', done, { once: true });
      if (signal.aborted) done();
    });
  }
}
