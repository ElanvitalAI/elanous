import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sanityTick } from '../../../guardian/host-sanity.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as original } from './GOAL-GUARDIAN-HOST-LEDGER-SANITY-PROOF.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...original[0]!,
  id: 'LAND-REPAIR-52273-REST-REMAINING',
  title: 'HEAL reads within its limit and resumes unfinished retirements',
  async run(ctx) {
    const previous = await original[0]!.run(ctx);
    if (!previous.ok) return previous;
    const root = join(ctx.universeRoot, 'retirement-boundary'), ledger = resourceLedgerPath(root), now = new Date();
    recordWorldEvents([{ event: 'world-actor', by: 'SIM', at: now.toISOString(), actor: {
      id: 'host:spot-a', host: 'spot-a', kind: 'host', mode: 'owner', registered: true, declaredState: 'off',
      meta: { registryState: 'retired', tags: ['billing:spot', 'cloud:gcp'] },
    } }], ledger);
    const dir = join(root, 'host-registry/reconcile');
    mkdirSync(dir, { recursive: true });
    const census = (running: boolean) => writeFileSync(join(dir, 'last.json'), JSON.stringify({ at: now.toISOString(),
      measured: ['gcp'], unavailable: [], matches: running ? [{ host: 'spot-a', provider: 'gcp', id: 'instance-a', state: 'RUNNING' }] : [],
      drift: running ? [{ kind: 'retired-still-running', host: 'spot-a', provider: 'gcp' }] : [] }));
    census(true);
    const opts = { root, ledger, now, apply: true, io: { stateRoot: root, policy: loadIncidentPolicy().policy! },
      federation: () => ({ hosts: [], seats: {}, path: root }), panes: () => [] };
    // not-policy: a short synthetic reading deadline makes both boundary cases observable.
    const budgetMs = 100;
    let calls = 0;
    const cut = await sanityTick({ ...opts, budgetMs, federation: () => {
      const until = Date.now() + budgetMs * 2;
      while (Date.now() < until) { /* a slow source */ }
      return { hosts: [], seats: {}, path: root };
    }, retire: async () => { calls++; } });
    if (calls || !cut.unknown.some(x => x.includes('incomplete list; no servers retired'))) return simWorldFailure('A cut read retired a server or did not report the cut');
    const file = join(root, 'host-registry/sanity-retirements.json');
    const pending = () => JSON.parse(readFileSync(file, 'utf8')).pending as unknown[];
    let started!: () => void, finish!: () => void;
    const began = new Promise<void>(resolve => { started = resolve; });
    const gate = new Promise<void>(resolve => { finish = resolve; });
    const tick = sanityTick({ ...opts, budgetMs, retire: async () => { started(); await gate; throw Error('interrupted'); } });
    if (!await Promise.race([began.then(() => true), tick.then(() => false)])) return simWorldFailure('No retirement began');
    if (pending().length !== 1) { finish(); await tick; return simWorldFailure('Retirement was not recorded before it began'); }
    // #59534 bounds a started retirement too; its work remains fenced until it settles.
    const failed = await tick;
    if (!failed.errors.some(x => x.includes('retire(over budget)'))) { finish(); return simWorldFailure('Retirement did not report its timeout'); }
    if (pending().length !== 1) { finish(); return simWorldFailure('Unfinished retirement was lost'); }
    finish();
    // Allow the late rejection and its fence cleanup to settle before resuming.
    await new Promise(resolve => setTimeout(resolve, 0));
    census(false);
    await sanityTick({ ...opts, scheduled: true, retire: async () => { calls++; } });
    if (calls !== 1 || pending().length) return simWorldFailure('Unfinished retirement was not resumed');
    ctx.recorder.event('retirement.boundary', { cut: true, recorded: true, resumed: true });
    return { ok: true };
  },
}];
