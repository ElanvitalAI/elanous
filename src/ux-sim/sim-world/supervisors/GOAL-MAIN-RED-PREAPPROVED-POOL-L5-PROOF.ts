import { existsSync, readFileSync } from 'node:fs';
import { DEFAULT_HOSTS } from '../../../kit/resource-facts/defaults.js';
import { PREGATE_HOSTS_LEDGER, preapprovedPool, runNeedsResApproval } from '../../../seat/resource-preapproval.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-RED-PREAPPROVED-POOL-L5-PROOF',
  title: 'Policy controls approval when the RES ledger is absent',
  async run(ctx) {
    const eligible = DEFAULT_HOSTS.filter(h => !h.paid && !h.hq && h.roles.includes('test')).map(h => h.host);
    const ledgerPath = `${ctx.universeRoot}/${PREGATE_HOSTS_LEDGER}`;
    const absent = preapprovedPool(ctx.universeRoot);
    const deny = (host: string, pool: typeof absent) => runNeedsResApproval({ host, universe: 'test', readOnly: true }, pool).needsResApproval;
    ctx.recorder.step('absent-ledger-policy');
    if (existsSync(ledgerPath)) return { ok: false, diff: `expected RES ledger to be absent at ${ledgerPath}, observed it exists` };
    if (!eligible.length || JSON.stringify(absent.hosts) !== JSON.stringify(eligible) || eligible.some(host => deny(host, absent))) return { ok: false, diff: 'absent ledger did not use the policy for approval' };
    const missing = () => { throw new Error('missing'); };
    const changed = preapprovedPool(ctx.universeRoot, missing, path => readFileSync(path, 'utf8').replace('roles: [test]', 'roles: []'));
    ctx.recorder.step('changed-policy');
    if (changed.hosts.length || eligible.some(host => !deny(host, changed))) return { ok: false, diff: 'policy change did not change approval' };
    const broken = preapprovedPool(ctx.universeRoot, missing, missing);
    ctx.recorder.step('unreadable-policy');
    if (broken.hosts.length || eligible.some(host => !deny(host, broken))) return { ok: false, diff: 'unreadable policy did not fail closed' };
    const empty = preapprovedPool(ctx.universeRoot, () => JSON.stringify({ hosts: [] }));
    if (empty.hosts.length || eligible.some(host => !deny(host, empty))) return { ok: false, diff: 'empty ledger did not deny' };
    for (const host of eligible) {
      if (!runNeedsResApproval({ host, universe: 'prod', readOnly: true }, absent).needsResApproval || !runNeedsResApproval({ host, universe: 'test', readOnly: false }, absent).needsResApproval) return { ok: false, diff: 'approval boundary failed' };
    }
    ctx.recorder.step('outside-pool-host');
    for (const host of ['mshq', 'aws1', 'aws2', 'gcp1']) {
      const outside = runNeedsResApproval({ host, universe: 'test', readOnly: true }, absent);
      if (!outside.needsResApproval) {
        return { ok: false, diff: `expected test-universe run on outside host ${host} to require RES approval (needsResApproval=true), observed needsResApproval=${String(outside.needsResApproval)}` };
      }
    }
    const enoent = () => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); };
    const restricted = preapprovedPool(ctx.universeRoot, enoent, path => readFileSync(path, 'utf8').replace('roles: [test]', 'roles: []'));
    const outsideRestricted = runNeedsResApproval({ host: 'minim5', universe: 'test', readOnly: true }, restricted);
    if (!outsideRestricted.needsResApproval) {
      return { ok: false, diff: `expected test-universe run on host minim5 outside restricted policy pool to require RES approval (needsResApproval=true), observed needsResApproval=${String(outsideRestricted.needsResApproval)}` };
    }
    return { ok: true };
  },
}];
