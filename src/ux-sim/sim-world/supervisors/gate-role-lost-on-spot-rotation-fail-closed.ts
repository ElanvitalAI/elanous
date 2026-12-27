// GATE-ROLE-LOST-ON-SPOT-ROTATION-FAIL-CLOSED — supervisor proof for fail-closed onboarding registration and malformed policy handling.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadReady } from '../../../res-graphs/burst.js';
import { loadOnboardLedger, onboardHost } from '../../../res-graphs/onboard-door.js';
import { simWorldScenarios as opsScenarios } from '../ops/gate-role-lost-on-spot-rotation.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const NOW = new Date(Date.UTC(2026, 11, 27, 6, 0, 0));
const DETECT = JSON.stringify({ os: 'linux-ubuntu', cpus: 8, ramGiB: 32, container: 'none', wsl: false });
const fakeActuate = () => ({ status: 0, stdout: DETECT, stderr: '' });

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GATE-ROLE-LOST-ON-SPOT-ROTATION-FAIL-CLOSED',
    title: 'Guardian onboard preserves role:gate and fails closed on malformed policy or partial registration write failures',
    async run(ctx) {
      const rotation = await opsScenarios[0]!.run(ctx);
      if (!rotation.ok) return rotation;

      const base = join(ctx.universeRoot, `gate-role-fail-closed-${ctx.engine}`);
      const host = 'gate-host-a';

      ctx.recorder.step('malformed-policy-fails-closed');
      for (const [name, content] of [
        ['missing-policy', null],
        ['non-object-policy', '[]'],
        ['malformed-row', JSON.stringify({ hosts: { [host]: null } })],
      ] as const) {
        const dir = join(base, name);
        const root = join(dir, 'res');
        const ledger = join(dir, 'world.jsonl');
        const policyFile = join(dir, 'policy.json');
        mkdirSync(root, { recursive: true });
        if (content !== null) writeFileSync(policyFile, content);
        const result = await onboardHost(root, host, { requester: 'guardian', reason: name }, {
          actuate: fakeActuate, now: () => NOW, policyFile, registryLedgerPath: ledger,
        });
        if (result.outcome !== 'incident' || result.step !== 'register') {
          return simWorldFailure(name, `expected register incident, got ${JSON.stringify(result)}`);
        }
        if (loadReady(root)[host]?.state !== 'failed' || existsSync(ledger)) {
          return simWorldFailure(`${name}-state`, `ready=${loadReady(root)[host]?.state ?? 'none'} ledgerExists=${existsSync(ledger)}`);
        }
      }

      ctx.recorder.step('partial-write-fails-closed');
      for (const seam of ['markReady', 'registerBurstHost', 'appendOnboardLedger', 'receipt'] as const) {
        const dir = join(base, `seam-${seam}`);
        const root = join(dir, 'res');
        const ledger = join(dir, 'world.jsonl');
        const policyFile = join(dir, 'policy.json');
        mkdirSync(root, { recursive: true });
        writeFileSync(policyFile, JSON.stringify({ hosts: { [host]: { tags: ['role:gate'] } } }));
        const result = await onboardHost(root, host, { requester: 'guardian', reason: `seam-${seam}` }, {
          actuate: fakeActuate, now: () => NOW, policyFile, registryLedgerPath: ledger,
          [seam]: () => { throw new Error(`injected ${seam}`); },
        });
        const outcomes = loadOnboardLedger(root).map((row) => row.outcome);
        if (result.outcome !== 'incident' || result.step !== 'register' || !result.reason.includes(`injected ${seam}`)) {
          return simWorldFailure(`seam-${seam}`, `expected injected incident, got ${JSON.stringify(result)}`);
        }
        if (loadReady(root)[host]?.state !== 'failed' || existsSync(ledger) || outcomes.join(',') !== 'incident') {
          return simWorldFailure(`seam-${seam}-state`, `ready=${loadReady(root)[host]?.state ?? 'none'} ledgerExists=${existsSync(ledger)} outcomes=${outcomes.join(',')}`);
        }
      }

      ctx.recorder.event('gate.fail-closed', { checkedPolicies: 3, checkedSeams: 4 });
      return { ok: true };
    },
  },
];
