// SIM-WORLD supervisors · NEXUS-MACHINE-REGISTRATION-PRINCIPAL:
// Verifies immutable Nexus machine principal ID, (machineId, host, generation) token binding, rotation, and revocation.
import { join } from 'node:path';
import {
  createMachinePrincipalStore,
  loadMachinePrincipalPolicy,
} from '../../../nexus/host-registry/machine-principal.js';
import type {
  SimWorldScenario,
  SimWorldScenarioContext,
  SimWorldScenarioOutcome,
} from '../types.js';

async function runScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = loadMachinePrincipalPolicy();
  const dbPath = join(ctx.universeRoot, `principals-s${ctx.seed}.sqlite`);
  let clock = 1_800_000_000_000 + ctx.seed * 60_000;
  const hostName = `fleet-node-${ctx.seed}`;

  const store = createMachinePrincipalStore({ path: dbPath, policy, nowMs: () => clock });
  try {
    const g1 = store.registerMachine({ hostName, fleetTier: 'external' });
    const spoofed = store.verifyMachineToken(g1.token, { claimedHost: `wrong-node-${ctx.seed}` });

    clock += 10_000;
    const g2 = store.rotateMachineToken(g1.principal.machineId);
    const oldTokenCheck = store.verifyMachineToken(g1.token, { claimedHost: hostName });
    const ownerProof = store.assertRemoteTabOwner({
      rawToken: g2.token,
      claimedMachineId: g1.principal.machineId,
      claimedHost: hostName,
    });

    const revoked = store.revokeMachine(g1.principal.machineId);
    const afterRevoke = store.verifyMachineToken(g2.token, { claimedHost: hostName });

    const obs = {
      idImmutableAcrossRotate: g1.principal.machineId === g2.principal.machineId,
      spoofedReason: spoofed.ok ? 'unexpected_ok' : spoofed.reason,
      oldTokenReason: oldTokenCheck.ok ? 'unexpected_ok' : oldTokenCheck.reason,
      ownerProofGen: ownerProof.generation,
      revoked,
      afterRevokeReason: afterRevoke.ok ? 'unexpected_ok' : afterRevoke.reason,
    };
    ctx.recorder.event('sup:nexus-machine-registration-principal', obs);

    const want = {
      idImmutableAcrossRotate: true,
      spoofedReason: 'host_mismatch',
      oldTokenReason: 'token_revoked',
      ownerProofGen: 2,
      revoked: true,
      afterRevokeReason: 'machine_revoked',
    };

    if (JSON.stringify(obs) !== JSON.stringify(want)) {
      return {
        ok: false,
        reason: 'nexus-machine-registration-principal-mismatch',
        diff: JSON.stringify({ obs, want }),
      };
    }
    return { ok: true };
  } finally {
    store.close();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-NEXUS-MACHINE-REGISTRATION-PRINCIPAL',
    title:
      'Nexus machine principal store binds tokens to immutable machineId, host, and generation, revokes stale generations, and proves remote tab ownership',
    run: runScene,
  },
];
