import { join } from 'node:path';
import { fileDeskStore, finish, submit } from '../../../kit/gate-desk/index.js';
import { loadJobKinds, runPrFactsJob } from '../../../kit/gate-desk/live.js';
import { PR_FACTS_BEGIN, PR_FACTS_END } from '../../../kit/pr-facts/worker.js';
import { makeInputFp, prFactsJobParams, writeEnvelope, type PrFactsInput } from '../../../kit/pr-facts/envelope.js';
import { createPrFactsPort } from '../../../kit/pr-facts/port.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

async function replay(ctx: SimWorldScenarioContext, stale: boolean) {
  const home = join(ctx.universeRoot, 'butler');
  const store = fileDeskStore(join(ctx.universeRoot, 'desk'));
  const kinds = loadJobKinds();
  const input: PrFactsInput = { pr: 123, head: 'a'.repeat(40), old: null, build: 'b'.repeat(40), main: 'c'.repeat(40), policyHash: 'd'.repeat(64) };
  const job = submit(store, kinds, { kind: 'pr-facts', by: 'sim', params: prFactsJobParams(input) }, Date.now()).job;
  const active = { ...job, status: 'running' as const, attempt: 2, host: 'worker' };
  store.write(active);
  const result = { ownChangeOk: true, ownScenes: ['CORE'], diffScenes: [] };
  const payload = { inputFp: makeInputFp(input), result, reasons: ['measured'] };
  const run = (attempt: number) => runPrFactsJob({ ...active, attempt }, () => ({
    kind: 'ran', rc: 0, stdout: Buffer.from(`${PR_FACTS_BEGIN}\n${JSON.stringify(payload)}\n${PR_FACTS_END}\n`),
    stderr: Buffer.alloc(0), commit: input.build, host: 'worker', ms: 1,
  }));
  const current = run(2);
  if (!('envelope' in current)) return { ok: false as const, diff: 'worker result rejected' };
  let published = false;
  finish(store, job.key, 2, { rc: 0 }, Date.now(), () => {
    published = true;
    return writeEnvelope(home, current.envelope);
  });
  const measured = stale ? run(1) : current;
  if (!('envelope' in measured)) return { ok: false as const, diff: 'worker result rejected' };
  const envelope = measured.envelope;
  ctx.recorder.event('decision.envelope.received', { ...envelope });
  let stalePublished = false;
  if (stale) {
    finish(store, job.key, 1, { rc: 0 }, Date.now(), () => { stalePublished = true; return writeEnvelope(home, envelope); });
    writeEnvelope(home, envelope);
  }
  const observations: string[] = [];
  const port = createPrFactsPort({ home, inputs: () => input, desk: () => ({ store, kinds }), by: 'sim', prefetchMax: 0,
    log: outcome => observations.push(outcome) });
  const actual = port(input.pr, input.head, input.old, false);
  const ok = stale ? published && !stalePublished && actual === undefined && observations.includes('reject:generation') :
    published && JSON.stringify(actual) === JSON.stringify(result) && observations.includes('hit');
  return ok ? { ok: true as const } : { ok: false as const, diff: JSON.stringify({ stale, actual, observations }) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'DECISION-ENVELOPE-VERIFY-CORE', title: 'Current decision envelope is consumed', run: ctx => replay(ctx, false) },
  { id: 'DECISION-ENVELOPE-VERIFY-EDGE', title: 'Stale lease decision envelope is rejected', run: ctx => replay(ctx, true) },
];
