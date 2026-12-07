import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { evaluatePracticePcFallback } from '../../../release/practice-pc-fallback.js';
import type { PracticePcFallbackEvent, PracticePcFallbackPolicy, PracticePcFallbackVerdict } from '../../../release/practice-pc-fallback-contract.js';
import type { SimWorldScenario } from '../types.js';

const id = 'PRACTICE-PC-FALLBACK-AINUC-WINVM';
const releasePolicy: Pick<PracticePcFallbackPolicy, 'closesAt' | 'version'> = parse(readFileSync(
  new URL('../../../../graphs/policies/practice-pc-fallback.yaml', import.meta.url), 'utf8',
));
const policy = {
  ...releasePolicy,
  hostId: 'synthetic-host',
  vmIds: ['synthetic-vm-1', 'synthetic-vm-2', 'synthetic-vm-3'],

} as const satisfies PracticePcFallbackPolicy;
const at = '2026-12-12T14:00:00+09:00';
const receipts = policy.vmIds.map(vmId => ({
  kind: 'desktop-smoke', hostId: policy.hostId, vmId, version: policy.version,
  install: 'passed', launch: 'passed', at, attachment: `synthetic/${vmId}/smoke.log`,
} as const));
const [first, second, third] = receipts as [typeof receipts[number], typeof receipts[number], typeof receipts[number]];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Practice PCs arrive or three Windows VMs pass desktop install and launch by the deadline',
  async run(ctx) {
    const cases: [string, PracticePcFallbackEvent[], PracticePcFallbackVerdict['outcome'], number][] = [
      ['duplicate-vm', [first, second, first], 'pending', 2],
      ['failed-install', [first, second, { ...third, install: 'failed' }], 'pending', 2],
      ['failed-launch', [first, second, { ...third, launch: 'failed' }], 'pending', 2],
      ['wrong-host', [first, second, { ...third, hostId: 'synthetic-other-host' }], 'pending', 2],
      ['wrong-version', [first, second, { ...third, version: '0.4.6' }], 'pending', 2],
      ['unexpected-vm', [first, second, { ...third, vmId: 'synthetic-extra' }], 'pending', 2],
      ['late-smoke', [first, second, { ...third, at: '2026-12-13T00:00:00+09:00' }], 'pending', 2],
      ['late-arrival', [{ kind: 'practice-pcs-arrived', at: '2026-12-13T00:00:00+09:00', attachment: 'synthetic/arrival.log' }], 'pending', 0],
      ['three-vms', receipts, 'fallback-ready', 3],
      ['pcs-arrived', [{ kind: 'practice-pcs-arrived', at, attachment: 'synthetic/arrival.log' }], 'practice-pcs-arrived', 0],
    ];
    for (const [name, events, outcome, count] of cases) {
      const verdict = evaluatePracticePcFallback(outcome === 'practice-pcs-arrived' ? { ...policy, vmIds: undefined } : policy, events);
      ctx.recorder.event('practice-pc-fallback.synthetic-evidence', { name, events, verdict });
      if (verdict.outcome !== outcome || verdict.passedVmIds.length !== count) {
        return { ok: false, diff: `${name}: ${JSON.stringify(verdict)}` };
      }
    }
    return { ok: true };
  },
}];
