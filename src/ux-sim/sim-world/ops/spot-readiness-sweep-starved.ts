// The periodic sweep took its snapshot before registration. No second tick can rescue onboarding here.
import { join } from 'node:path';
import { sweepStep } from '../../../../graphs/loop-agents/guardian/nodes/host-readiness.js';
import { readinessCurrent } from '../../../kit/host-readiness/index.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { eligibility } from '../../../kit/resource-facts/route.js';
import { readTriggerDecl } from '../../../loops/trigger-registry.js';
import { editFactsPolicy, emptyFleet, nodeOnboard, saveFleet } from '../../../res-graphs/spot-workers.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

async function onboard(root: string, native: string) {
  const ledgerPath = resourceLedgerPath(root);
  const policyFile = join(root, 'facts.json');
  const d = spotWorld(root, { now: new Date(), worldLedgerPath: ledgerPath }).deps();
  const offer = d.policy.offers.find(o => o.market === 'spot')!;
  const host = d.newHost!(offer);
  const fact = () => resourceFacts({ ledgerPath, policyFile, fresh: true }).hosts.find(h => h.host === host)!;
  d.onboardSafety = { sourceTree: d.onboardSafety!.sourceTree };
  d.facts.register = (name, row) => editFactsPolicy(policyFile, rows => { rows[name] = row; });
  const probes: { registered: boolean; admitted: boolean }[] = [];
  d.readiness = { policyFile, tipEpoch: Math.floor(Date.now() / 1000), ssh: async name => {
    const current = fact();
    probes.push({ registered: name === host && current.registryHealth === 'ready', admitted: eligibility(current, 'pregate').ok });
    const ms = Date.now();
    const epoch = Math.floor(ms / 1000);
    return { status: 0, startMs: ms, endMs: ms, stderr: '', stdout: [
      'os=Linux', 'arch=aarch64', 'bun=1.3.4', 'node=v26.0.0', 'git=git version 2.43.0', 'tailnet=ok',
      'repo=/work', 'modules=/work', 'native=' + native, 'disk_free_kb=209715200', 'mem_total_kb=33554432',
      'epoch=' + epoch, 'head_epoch=' + epoch,
    ].join('\n') };
  } };
  const at = d.now.toISOString();
  saveFleet(d, { ...emptyFleet(), workers: [{ ...offer, offerId: offer.id, host, instanceId: null, publicIp: null,
    tailnetIp: null, hourlyUsd: offer.maxHourlyUsd, state: 'onboarding', launchedAt: at, stateAt: at }] });
  const sweep = await sweepStep(root, { hosts: [], tipEpoch: null, done: null });
  const result = await nodeOnboard(d, host);
  const current = fact();
  return { measured: sweep.measured, outcome: result.outcome, probes, verdict: current && readinessCurrent(current)?.verdict,
    admitted: current && eligibility(current, 'pregate').ok };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-READINESS-SWEEP-STARVED',
  title: 'Spot onboarding admits a ready worker before the next periodic sweep',
  async run(ctx) {
    const lane = readTriggerDecl('graphs/triggers/host-readiness.yaml', join(import.meta.dir, '../../../..')).lane;
    const ready = await onboard(join(ctx.universeRoot, 'ready'), 'ok');
    const broken = await onboard(join(ctx.universeRoot, 'broken'), 'fail:node-pty');
    const observed = { lane, ready, broken };
    ctx.recorder.event('spot.onboard.readiness', observed);
    const probed = (r: typeof ready) => r.measured === 0 && r.outcome === 'ok' &&
      r.probes.length === 1 && r.probes[0]!.registered && !r.probes[0]!.admitted;
    return lane === 'reflex' && probed(ready) && ready.verdict === 'ready' && ready.admitted &&
      probed(broken) && broken.verdict === 'not-ready' && !broken.admitted
      ? { ok: true } : simWorldFailure(JSON.stringify(observed), 'Unexpected same-pass pregate admission');
  },
}];
