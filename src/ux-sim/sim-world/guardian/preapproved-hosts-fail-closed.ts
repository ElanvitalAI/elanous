// PREAPPROVED-HOSTS-FAIL-CLOSED — Unreadable policy or corrupted ledger fails closed; policy edits reflect exactly; no hardcoded hosts
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { preapprovedPool, runNeedsResApproval } from '../../../seat/resource-preapproval.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const NO_HARDCODED_HOST_RE = /\b(?:minim5|msb1|minih|mbp|mshq|aws\d|gcp\d|DEFAULT_HOSTS)\b/;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PREAPPROVED-HOSTS-FAIL-CLOSED',
    title: 'Unreadable policy or corrupted ledger fails closed; policy edits reflect exactly; no hardcoded hosts',
    async run(ctx) {
      const seatState = join(ctx.universeRoot, 'seat-state');
      const resDir = join(seatState, 'RES');
      const ledgerPath = join(resDir, 'PREGATE-HOSTS.json');
      const policyPath = join(ctx.universeRoot, 'seat-assign.yaml');
      mkdirSync(resDir, { recursive: true });

      const approvedCount = (hosts: readonly string[], pool: ReturnType<typeof preapprovedPool>): number =>
        hosts.filter(h => !runNeedsResApproval({ host: h, universe: 'test', readOnly: true }, pool).needsResApproval).length;

      // 1. Missing/unreadable policy file -> empty allowlist, zero hosts approved.
      const missingPool = preapprovedPool(seatState, undefined, { path: policyPath });
      if (missingPool.hosts.length !== 0 || approvedCount(['minim5', 'msb1', 'minih', 'alpha'], missingPool) !== 0) {
        return simWorldFailure('missing policy file did not fail closed', JSON.stringify(missingPool));
      }

      writeFileSync(policyPath, 'preapproved_hosts: [alpha, beta]\n');
      try {
        chmodSync(policyPath, 0o000);
        // Note: root in a container ignores chmod 000, so also test malformed YAML below.
        if (process.getuid?.() !== 0) {
          const unreadablePool = preapprovedPool(seatState, undefined, { path: policyPath });
          if (unreadablePool.hosts.length !== 0 || approvedCount(['alpha', 'beta'], unreadablePool) !== 0) {
            return simWorldFailure('unreadable policy file did not fail closed', JSON.stringify(unreadablePool));
          }
        }
      } finally {
        chmodSync(policyPath, 0o644);
      }

      writeFileSync(policyPath, 'preapproved_hosts: "not-a-list"\n');
      const invalidPolicyPool = preapprovedPool(seatState, undefined, { path: policyPath });
      if (invalidPolicyPool.hosts.length !== 0 || approvedCount(['alpha', 'minim5'], invalidPolicyPool) !== 0) {
        return simWorldFailure('invalid policy file did not fail closed', JSON.stringify(invalidPolicyPool));
      }

      // 2. Policy edits are reflected exactly when ledger is absent.
      writeFileSync(policyPath, 'preapproved_hosts: [alpha, beta]\n');
      const poolV1 = preapprovedPool(seatState, undefined, { path: policyPath });
      if (JSON.stringify(poolV1.hosts) !== '["alpha","beta"]' || approvedCount(['alpha', 'beta', 'gamma'], poolV1) !== 2) {
        return simWorldFailure('policy v1 not reflected exactly', JSON.stringify(poolV1));
      }

      writeFileSync(policyPath, 'preapproved_hosts: [gamma]\n');
      const poolV2 = preapprovedPool(seatState, undefined, { path: policyPath });
      if (JSON.stringify(poolV2.hosts) !== '["gamma"]' ||
          runNeedsResApproval({ host: 'gamma', universe: 'test', readOnly: true }, poolV2).needsResApproval ||
          !runNeedsResApproval({ host: 'alpha', universe: 'test', readOnly: true }, poolV2).needsResApproval) {
        return simWorldFailure('policy v2 edit not reflected exactly', JSON.stringify(poolV2));
      }

      // 3. Corrupted ledger -> empty allowlist, zero hosts approved (even with a valid policy).
      writeFileSync(ledgerPath, '{corrupted');
      const corruptPool = preapprovedPool(seatState, undefined, { path: policyPath });
      if (corruptPool.hosts.length !== 0 || approvedCount(['gamma', 'minim5', 'msb1'], corruptPool) !== 0) {
        return simWorldFailure('corrupted ledger did not fail closed', JSON.stringify(corruptPool));
      }

      writeFileSync(ledgerPath, JSON.stringify({ hosts: 'not-an-array' }));
      const badShapePool = preapprovedPool(seatState, undefined, { path: policyPath });
      if (badShapePool.hosts.length !== 0 || approvedCount(['gamma', 'minim5'], badShapePool) !== 0) {
        return simWorldFailure('malformed ledger hosts field did not fail closed', JSON.stringify(badShapePool));
      }

      const mixedCorruptLedgers = [
        JSON.stringify({ hosts: [{ host: 'alpha', preApproved: true }, null] }),
        JSON.stringify({ hosts: [{ host: 'alpha', preApproved: true }, { host: '', preApproved: true }] }),
        JSON.stringify({ hosts: [{ host: 'alpha', preApproved: true }, { host: 'beta', preApproved: 'yes' }] }),
        JSON.stringify({ hosts: [{ host: 'alpha', preApproved: true }, { host: 'beta' }] }),
      ];
      for (const payload of mixedCorruptLedgers) {
        writeFileSync(ledgerPath, payload);
        const mixedPool = preapprovedPool(seatState, undefined, { path: policyPath });
        if (mixedPool.hosts.length !== 0 || mixedPool.source !== 'fail-closed' || approvedCount(['alpha', 'beta', 'gamma'], mixedPool) !== 0) {
          return simWorldFailure('mixed valid/invalid ledger rows did not fail closed', `${payload} -> ${JSON.stringify(mixedPool)}`);
        }
      }
      rmSync(ledgerPath, { force: true });

      // 4. No hardcoded hostnames or DEFAULT_HOSTS in src/seat/resource-preapproval.ts.
      const srcPath = resolve(import.meta.dir, '../../../seat/resource-preapproval.ts');
      const src = readFileSync(srcPath, 'utf8');
      const match = src.match(NO_HARDCODED_HOST_RE);
      if (match) {
        return simWorldFailure('hardcoded host or DEFAULT_HOSTS found in resource-preapproval.ts', match[0]);
      }

      ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0, calls: 6 });
      ctx.recorder.step('preapproved-hosts-fail-closed-verified');
      return { ok: true };
    },
  },
];
