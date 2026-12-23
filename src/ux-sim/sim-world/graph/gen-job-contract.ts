import { runGenJob, resumeFromEvent, type GenPhase, type GenPorts, type GenProvider } from '../../../graph-runner/gen-job.js';
import { reportedCostUsd } from '../../../graph-runner/runner/budget.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function rig() {
  let now = 0;
  const ledger = new Map<string, { provider: string; jobId: string }>();
  const logs: string[] = [];
  const stored: number[][] = [];
  const ports: GenPorts = {
    now: () => now, sleep: async ms => { now += ms; },
    store: async (bytes, mime) => { if (mime !== 'image/png') throw new Error('wrong MIME'); stored.push([...bytes]); return { mediaRef: 'media:stored' }; },
    ledger: { load: key => ledger.get(key) ?? null, save: (key, row) => { ledger.set(key, row); }, clear: key => { ledger.delete(key); } },
    log: row => { logs.push(row.phase); },
  };
  function device(name: string, phases: GenPhase[], usd: number | null = null) {
    let submits = 0, polls = 0;
    const provider: GenProvider = {
      name,
      submit: async () => { submits++; return { jobId: `${name}-job` }; },
      poll: async id => {
        if (ledger.get('key')?.jobId !== id) throw new Error('poll before save');
        return phases[Math.min(polls++, phases.length - 1)]!;
      },
      fetch: async id => { if (id !== 'result') throw new Error('wrong result'); return { bytes: new Uint8Array([4, 2]), mime: 'image/png' }; },
      cost: async () => ({ usd, credits: null, payer: 'owner' }),
    };
    return { provider, submits: () => submits };
  }
  const req = (providers: GenProvider[]) => ({ key: 'key', input: {}, options: {}, providers, pollMs: 2, timeoutMs: 4 });
  return { ports, ledger, logs, stored, device, req };
}
const done: GenPhase = { state: 'done', resultId: 'result' };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GEN-JOB-CONTRACT', title: 'Generation job lifecycle',
  async run(ctx) {
    const a = rig(), p = a.device('first', [{ state: 'queued' }, done], 0.25);
    const result = await runGenJob(a.req([p.provider]), a.ports);
    if (result.exit !== 'done' || result.mediaRef !== 'media:stored' || JSON.stringify(a.stored) !== '[[4,2]]' || JSON.stringify(reportedCostUsd(JSON.stringify(result))) !== '{"costUsd":0.25}') return simWorldFailure(JSON.stringify(result), 'poll, storage or cost failed');
    const b = rig(), event = b.device('event', [done]);
    b.ledger.set('key', { provider: 'event', jobId: 'event-job' });
    if (resumeFromEvent({ jobId: 'unknown' }, b.ports.ledger, 'key') || !resumeFromEvent({ jobId: 'event-job' }, b.ports.ledger, 'key')) return simWorldFailure('event mismatch');
    const eventResult = await runGenJob(b.req([event.provider]), b.ports);
    if (eventResult.exit !== 'done' || event.submits() !== 0 || !b.logs.includes('cost not told') || JSON.stringify(reportedCostUsd(JSON.stringify(eventResult))) !== '{"invalid":false}') return simWorldFailure('event resume or unknown cost failed');
    const c = rig(), restart = c.device('restart', [{ state: 'running' }, done]);
    let sleeping!: () => void;
    const asleep = new Promise<void>(resolve => { sleeping = resolve; });
    void runGenJob(c.req([restart.provider]), { ...c.ports, sleep: async () => { sleeping(); await new Promise<void>(() => {}); } });
    await asleep;
    const restarted = await runGenJob(c.req([restart.provider]), c.ports);
    if (restarted.exit !== 'done' || restart.submits() !== 1) return simWorldFailure('restart submitted twice');
    const d = rig(), slow = d.device('slow', [{ state: 'failed', why: 'busy' }]), second = d.device('second', [done]);
    const fallback = await runGenJob(d.req([slow.provider, second.provider]), d.ports);
    if (fallback.exit !== 'done' || fallback.provider !== 'second' || slow.submits() !== 1 || second.submits() !== 1) return simWorldFailure('fallback failed');
    const e = rig(), first = e.device('first', [{ state: 'failed', why: 'busy' }]), last = e.device('last', [{ state: 'failed', why: 'no credit' }]);
    const exhausted = await runGenJob(e.req([first.provider, last.provider]), e.ports);
    if (exhausted.exit !== 'needs-human' || JSON.stringify(exhausted.tried) !== '["first","last"]') return simWorldFailure('exhaustion failed');
    // Money: a job that is still running, and an order whose answer was lost, are never ordered again.
    const g = rig(), late = g.device('late', [{ state: 'running' }, { state: 'running' }, { state: 'running' }, done]), spare = g.device('spare', [done]);
    const waiting = await runGenJob(g.req([late.provider, spare.provider]), g.ports), later = await runGenJob(g.req([late.provider, spare.provider]), g.ports);
    if (waiting.exit !== 'still-running' || later.exit !== 'done' || later.provider !== 'late' || late.submits() !== 1 || spare.submits() !== 0) return simWorldFailure(JSON.stringify([waiting, later]), 'a running job was ordered again');
    const h = rig(), lost = h.device('lost', [done]), other = h.device('other', [done]); let sent = 0;
    lost.provider.submit = async () => { sent++; throw new Error('socket closed'); };
    const first1 = await runGenJob(h.req([lost.provider, other.provider]), h.ports), again = await runGenJob(h.req([lost.provider, other.provider]), h.ports);
    if (first1.exit !== 'needs-human' || again.exit !== 'needs-human' || sent !== 1 || other.submits() !== 0) return simWorldFailure(JSON.stringify([first1, again]), 'an order without an answer was sent again');
    ctx.recorder.event('gen-job.contract', { poll: true, event: true, restart: true, fallback: true, exhausted: true, stillRunning: true, lostOrder: true });
    return { ok: true };
  },
}];
