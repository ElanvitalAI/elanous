// C1 & E1 proof for SPOT-STUCK-THINK-NO-ANSWER-DD0E44-REST-W3:
// Through real nodePrepare (src/res-graphs/spot-workers.ts) + liveRealWork + prepareMachine (src/res-graphs/machine-prepare.ts):
// - Required read (store) failure or unanswered think causes the run/step to report failure, never marked passed or done.
// - Prior piece (liveRealWork missing-brain, store failure, relay-full, single-role prepareMachine) stays as it is.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveRealWork, prepareMachine } from '../../../res-graphs/machine-prepare.js';
import { emptyFleet, nodePrepare, saveFleet, type SpotDeps } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { simWorldScenarios as previous } from './spot-stuck-think-no-answer-dd0e44-rest-w2-rest-u1.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function seedSpotWorker(dir: string, registerRoles: string[], tryWork: SpotDeps['tryWork']): {
  deps: SpotDeps;
  fleet: ReturnType<typeof spotWorld>['fleet'];
  events: ReturnType<typeof spotWorld>['events'];
  restoreEnv: () => void;
} {
  const w = spotWorld(dir, { lease: async () => ({ ok: true, detail: '' }) });
  const base = w.deps();
  const offer = base.policy.offers.find(o => o.market === 'spot')!;
  const host = base.newHost!(offer);
  const at = base.now.toISOString();
  w.cloud[host] = { state: 'running' };
  const proofs = join(w.root, 'spot-workers', base.policy.onboard.hand!.proofDir);
  mkdirSync(proofs, { recursive: true });
  writeFileSync(
    join(proofs, `${offer.imageFamily.replace(/[^A-Za-z0-9._-]/g, '-')}.json`),
    JSON.stringify({ imageFamily: offer.imageFamily, host: 'earlier', batch: 'b', at, envelopes: [] }),
  );
  const deps: SpotDeps = {
    ...base,
    policy: {
      ...base.policy,
      onboard: { ...base.policy.onboard, againS: 0, registerRoles },
    },
    tryWork,
  };
  saveFleet(deps, {
    ...emptyFleet(),
    workers: [{
      ...offer,
      offerId: offer.id,
      host,
      instanceId: `i-${host}`,
      publicIp: null,
      tailnetIp: '100.64.0.9',
      hourlyUsd: offer.maxHourlyUsd,
      state: 'onboarding',
      launchedAt: at,
      stateAt: at,
    }],
  });
  return {
    deps,
    fleet: () => w.fleet(),
    events: () => w.events(),
    restoreEnv: () => w.restoreEnv(),
  };
}

const prScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-STUCK-THINK-NO-ANSWER-DD0E44-REST-W3',
  title: 'Required read failures and unanswered think calls report failure in spot preparation',
  async run(ctx) {
    const wrong: string[] = [];

    // C1a: Required read (store) failure during nodePrepare fails the run and does not mark store passed.
    {
      const work = liveRealWork({
        brain: () => 'one',
        repoDir: '.',
        hqRepo: () => '.',
        timeoutMs: 1000,
        ssh: async () => ({ status: 1, stdout: '', stderr: 'required read failed', startMs: 0, endMs: 0 }),
      });
      const s = seedSpotWorker(join(ctx.universeRoot, 'c1-store'), ['gate', 'test', 'hand'], {
        think: async () => null,
        commit: async () => null,
        store: host => work.store(host),
      });
      let out: Awaited<ReturnType<typeof nodePrepare>>;
      try { out = await nodePrepare(s.deps, 5); } finally { s.restoreEnv(); }
      const row = s.fleet().workers[0];
      const ready = s.events().filter(e => e.kind === 'spot-ready').at(-1) as { exit?: string; gaveUp?: Array<{ step: string; why: string }> } | undefined;
      ctx.recorder.event('spot.w3.store-fail', { outcome: out.outcome, state: row?.state, exit: ready?.exit, gaveUp: ready?.gaveUp });
      if (
        out.outcome !== 'fail'
        || row?.state !== 'failed'
        || ready?.exit !== 'lost'
        || !ready.gaveUp?.some(g => g.step === 'store' && g.why.includes('required read failed'))
      ) {
        wrong.push(`c1-store: ${JSON.stringify({ outcome: out.outcome, state: row?.state, ready })}`);
      }
    }

    // C1b: Unanswered think (missing brain) in single-role nodePrepare fails the run.
    {
      const work = liveRealWork({
        brain: () => null,
        repoDir: '.',
        hqRepo: () => '.',
        timeoutMs: 1000,
        ssh: async () => { throw new Error('must not ssh without a brain'); },
      });
      const s = seedSpotWorker(join(ctx.universeRoot, 'c1-think-single'), ['hand'], work);
      let out: Awaited<ReturnType<typeof nodePrepare>>;
      try { out = await nodePrepare(s.deps, 5); } finally { s.restoreEnv(); }
      const row = s.fleet().workers[0];
      const ready = s.events().filter(e => e.kind === 'spot-ready').at(-1) as { exit?: string; gaveUp?: Array<{ step: string; why: string }> } | undefined;
      ctx.recorder.event('spot.w3.think-single', { outcome: out.outcome, state: row?.state, exit: ready?.exit, gaveUp: ready?.gaveUp });
      if (
        out.outcome !== 'fail'
        || row?.state !== 'failed'
        || ready?.exit !== 'lost'
        || !ready.gaveUp?.some(g => g.step === 'think' && g.why.includes('no brain answered'))
      ) {
        wrong.push(`c1-think-single: ${JSON.stringify({ outcome: out.outcome, state: row?.state, ready })}`);
      }
    }

    // C1c: Unanswered think in multi-role nodePrepare never marks think passed or grants hand.
    {
      const work = liveRealWork({
        brain: () => null,
        repoDir: '.',
        hqRepo: () => '.',
        timeoutMs: 1000,
        ssh: async () => { throw new Error('must not ssh without a brain'); },
      });
      const s = seedSpotWorker(join(ctx.universeRoot, 'c1-think-multi'), ['gate', 'test', 'hand'], {
        think: host => work.think(host),
        commit: async () => null,
        store: async () => null,
      });
      let out: Awaited<ReturnType<typeof nodePrepare>>;
      try { out = await nodePrepare(s.deps, 5); } finally { s.restoreEnv(); }
      const row = s.fleet().workers[0];
      const ready = s.events().filter(e => e.kind === 'spot-ready').at(-1) as { exit?: string; roles?: string[]; gaveUp?: Array<{ step: string; why: string }> } | undefined;
      ctx.recorder.event('spot.w3.think-multi', { outcome: out.outcome, state: row?.state, roles: row?.roles, handHeld: row?.handHeld, ready });
      if (
        ready?.exit !== 'limited'
        || (row?.roles ?? []).includes('hand')
        || !row?.handHeld?.includes('no brain answered')
        || !ready.gaveUp?.some(g => g.step === 'think' && g.why.includes('no brain answered'))
      ) {
        wrong.push(`c1-think-multi: ${JSON.stringify({ roles: row?.roles, handHeld: row?.handHeld, ready })}`);
      }
    }

    // E1: Prior delivered piece (liveRealWork + prepareMachine + relay-full) stays as it is.
    {
      const relayFull = liveRealWork({
        brain: () => 'one',
        repoDir: '.',
        hqRepo: () => '.',
        timeoutMs: 1000,
        ssh: async () => ({ status: 0, stdout: '{"ok":false,"error":"relay full: tried a:payer-at-cap"}', stderr: '', startMs: 0, endMs: 0 }),
      });
      if ((await relayFull.think('m')) !== null) wrong.push('e1-relay-full: expected null');

      const missingBrain = liveRealWork({
        brain: () => null,
        repoDir: '.',
        hqRepo: () => '.',
        timeoutMs: 1000,
        ssh: async () => ({ status: 1, stdout: '', stderr: 'required read failed', startMs: 0, endMs: 0 }),
      });
      let registered = false;
      const end = await prepareMachine(
        join(ctx.universeRoot, 'e1-prepare'),
        { host: 'e1-unanswered', kind: 'spot', roles: ['hand'] },
        {
          now: () => 0,
          steps: {
            think: () => missingBrain.think('m'),
            store: () => missingBrain.store('m'),
            register: async () => { registered = true; return null; },
          },
          record: () => {},
        },
      );
      ctx.recorder.event('spot.w3.e1', { end, registered });
      if (end.exit !== 'lost' || registered || !end.why.includes('no brain answered')) {
        wrong.push(`e1-prepare: ${JSON.stringify({ end, registered })}`);
      }
    }

    ctx.recorder.event('simkit.metric', { tasks: 4, completed: wrong.length ? 0 : 4, hints: 0, calls: 4, timeMs: 0 });
    return wrong.length ? simWorldFailure('SPOT-STUCK-THINK-NO-ANSWER-DD0E44-REST-W3 failed', wrong.join('\n')) : { ok: true };
  },
}];

const mainScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-STUCK-THINK-NO-ANSWER-DD0E44-REST-W3',
  title: 'Required read and think failures are reported',
  async run(ctx) {
    for (const mode of ['read', 'think'] as const) {
      const relay = { hqUrl: () => ({ url: 'http://192.0.2.1:1234', why: 'synthetic' }),
        writeUrl: async () => ({ ok: true, detail: 'synthetic' }), renew: async () => ({ ok: true, detail: 'synthetic' }),
        status: async () => ({ ok: true, detail: 'synthetic' }) };
      const w = spotWorld(join(ctx.universeRoot, mode), { relay, lease: async () => ({ ok: false, detail: 'unexpected' }) });
      try {
        const base = w.deps(), offer = base.policy.offers.find(o => o.market === 'spot')!, host = `spot-${mode}`;
        let failedReads = 0, emptyAnswers = 0;
        const work = liveRealWork({ hqRepo: () => join(ctx.universeRoot, 'hq'), repoDir: '/synthetic', timeoutMs: 1000,
          brain: () => 'synthetic', ssh: async (_host, script) => {
            if (script.includes('eln brain relay try')) emptyAnswers++;
            return { status: 0, stdout: '', stderr: '', startMs: 0, endMs: 0 };
          } });
        const d: SpotDeps = { ...base, policy: { ...base.policy, onboard: { ...base.policy.onboard, againS: 0 } },
          tryWork: { ...work, commit: async () => null, store: async () => null },
          onboardSafety: { ...base.onboardSafety, ...(mode === 'read' ? { sourceTree: () => { failedReads++; throw new Error('required source read failed'); } } : {}) } };
        const at = d.now.toISOString(), proofs = join(w.root, 'spot-workers', d.policy.onboard.hand!.proofDir);
        mkdirSync(proofs, { recursive: true });
        writeFileSync(join(proofs, `${offer.imageFamily.replace(/[^A-Za-z0-9._-]/g, '-')}.json`), JSON.stringify({ imageFamily: offer.imageFamily, host: 'earlier', batch: 'prior', at, envelopes: [] }));
        w.cloud[host] = { state: 'running' };
        saveFleet(d, { ...emptyFleet(), workers: [{ ...offer, offerId: offer.id, host, instanceId: 'i-sim', publicIp: null, tailnetIp: '100.64.0.9', hourlyUsd: offer.maxHourlyUsd, state: 'onboarding', launchedAt: at, stateAt: at }] });
        const result = await nodePrepare(d, 5);
        const graphDir = join(w.root, 'graph-runs', 'spot-ready');
        const graphFiles = readdirSync(graphDir).filter(f => f.endsWith('.json'));
        if (graphFiles.length !== 1) return simWorldFailure(`${mode}: missing or ambiguous spot-ready run`);
        const run = JSON.parse(readFileSync(join(graphDir, graphFiles[0]!), 'utf8')) as { nodes: Array<{ nodeId: string; output?: string }> };
        const affected = mode === 'read' ? 'source' : 'think';
        const outcomes = run.nodes.filter(n => n.nodeId === affected).map(n => JSON.parse(n.output ?? '{}').outcome);
        const expected = mode === 'read' ? ['repair', 'end'] : ['repair', 'fewer'];
        if (JSON.stringify(outcomes) !== JSON.stringify(expected))
          return simWorldFailure(`${mode}: failed step was passed, done, or missing`, JSON.stringify(outcomes));
        const ready = w.events().filter(e => e.kind === 'spot-ready' && e.host === host).at(-1) as { exit?: string; gaveUp?: Array<{ step: string; why: string }> } | undefined;
        ctx.recorder.event('failure', { mode, result, ready, failedReads, emptyAnswers });
        const syntheticReadProved = failedReads > 0 && result.outcome === 'fail' && JSON.stringify(result).includes('required source read failed') && JSON.stringify(outcomes) === '["repair","end"]';
        const syntheticThinkProved = emptyAnswers > 0 && result.outcome === 'fail' && ready?.exit === 'limited' && !!ready.gaveUp?.some(s => s.step === 'think' && s.why.includes('no brain answered')) && JSON.stringify(outcomes) === '["repair","fewer"]';
        if (mode === 'read' ? !syntheticReadProved : !syntheticThinkProved) return simWorldFailure(`${mode}: synthetic failure was not consumed and reported without a pass`, JSON.stringify({ failedReads, emptyAnswers, result, ready, outcomes }));
        if (result.outcome !== 'fail') return simWorldFailure(`${mode} failure must make the run fail`, JSON.stringify({ result, ready }));
        if (mode === 'read' && !JSON.stringify(result).includes('required source read failed')) return simWorldFailure('read failure must be reported', JSON.stringify(result));
        if (mode === 'think' && (ready?.exit !== 'limited' || !ready.gaveUp?.some(s => s.step === 'think' && s.why.includes('no brain answered')))) return simWorldFailure('think failure must be recorded', JSON.stringify(ready));
      } finally { w.restoreEnv(); }
    }
    const recovered = await previous[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'previous') });
    if (!recovered.ok) return simWorldFailure('previous recovery must still pass', JSON.stringify(recovered));
    return { ok: true };
  },
}];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-STUCK-THINK-NO-ANSWER-DD0E44-REST-W3',
  title: 'Required read and think failures are reported',
  async run(ctx) {
    const pr = await prScenarios[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'pr') });
    if (!pr.ok) return pr;
    return mainScenarios[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'main') });
  },
}];
