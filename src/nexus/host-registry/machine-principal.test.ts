import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createMachinePrincipalStore,
  loadMachinePrincipalPolicy,
} from './machine-principal.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDbPath(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return join(dir, 'machine-principals.sqlite');
}

describe('NEXUS-MACHINE-REGISTRATION-PRINCIPAL', () => {
  test('loads declarative YAML policy cleanly', () => {
    const policy = loadMachinePrincipalPolicy();
    expect(policy.schema).toBe(1);
    expect(policy.principalIdPrefix).toBe('mch_');
    expect(policy.tokenPrefix).toBe('eln_mch_');
    expect(policy.requireHostMatchOnVerify).toBe(true);
    expect(policy.allowImmutableIdRename).toBe(false);
  });

  test('mints immutable machineId bound to host and generation, and verifies remote tab ownership', () => {
    let clock = 1_800_000_000_000;
    const dbPath = tempDbPath('mch-principal-');
    const store = createMachinePrincipalStore({ path: dbPath, nowMs: () => clock });
    try {
      const issued = store.registerMachine({ hostName: 'worker-alpha', fleetTier: 'external' });
      expect(issued.principal.machineId.startsWith('mch_')).toBe(true);
      expect(issued.principal.hostName).toBe('worker-alpha');
      expect(issued.principal.currentGeneration).toBe(1);
      expect(issued.token.startsWith('eln_mch_')).toBe(true);

      // Duplicate host registration rejected
      expect(() => store.registerMachine({ hostName: 'WORKER-ALPHA' })).toThrow('already registered');

      // Valid verification with exact host & machineId
      const ok = store.verifyMachineToken(issued.token, {
        claimedHost: 'worker-alpha',
        claimedMachineId: issued.principal.machineId,
      });
      expect(ok.ok).toBe(true);
      if (ok.ok) {
        expect(ok.principal.machineId).toBe(issued.principal.machineId);
        expect(ok.generation).toBe(1);
        expect(ok.boundHost).toBe('worker-alpha');
      }

      // Spoofed host fails closed
      expect(
        store.verifyMachineToken(issued.token, { claimedHost: 'worker-spoofed' }),
      ).toEqual({ ok: false, reason: 'host_mismatch' });

      // Spoofed machineId fails closed
      expect(
        store.verifyMachineToken(issued.token, { claimedMachineId: 'mch_other' }),
      ).toEqual({ ok: false, reason: 'machine_id_mismatch' });

      // Remote tab owner assertion passes for true owner and throws on spoofed host
      const proof = store.assertRemoteTabOwner({
        rawToken: issued.token,
        claimedMachineId: issued.principal.machineId,
        claimedHost: 'worker-alpha',
      });
      expect(proof.machineId).toBe(issued.principal.machineId);
      expect(proof.generation).toBe(1);

      expect(() =>
        store.assertRemoteTabOwner({
          rawToken: issued.token,
          claimedMachineId: issued.principal.machineId,
          claimedHost: 'worker-other',
        }),
      ).toThrow('host_mismatch');
    } finally {
      store.close();
    }
  });

  test('generation rotation revokes prior token and survives cold SQLite reopen; machine revocation blocks all tokens', () => {
    let clock = 1_800_000_000_000;
    const dbPath = tempDbPath('mch-rotate-');
    let machineId = '';
    let gen1Token = '';
    let gen2Token = '';

    const store = createMachinePrincipalStore({ path: dbPath, nowMs: () => clock });
    try {
      const gen1 = store.registerMachine({ hostName: 'worker-beta', fleetTier: 'core' });
      machineId = gen1.principal.machineId;
      gen1Token = gen1.token;

      clock += 60_000;
      const gen2 = store.rotateMachineToken(machineId);
      gen2Token = gen2.token;
      expect(gen2.generation).toBe(2);
      expect(gen2.principal.machineId).toBe(machineId);
      expect(store.verifyMachineToken(gen1Token)).toEqual({ ok: false, reason: 'token_revoked' });
      expect(store.verifyMachineToken(gen2Token).ok).toBe(true);
    } finally {
      store.close();
    }

    const reopened = createMachinePrincipalStore({ path: dbPath, nowMs: () => clock + 120_000 });
    try {
      expect(reopened.getPrincipal('worker-beta')?.machineId).toBe(machineId);
      expect(reopened.getPrincipal(machineId)?.currentGeneration).toBe(2);
      expect(reopened.verifyMachineToken(gen1Token)).toEqual({ ok: false, reason: 'token_revoked' });
      expect(reopened.verifyMachineToken(gen2Token, { claimedHost: 'worker-beta' }).ok).toBe(true);

      expect(reopened.revokeMachine(machineId)).toBe(true);
      expect(reopened.verifyMachineToken(gen2Token)).toEqual({ ok: false, reason: 'machine_revoked' });
      expect(() => reopened.rotateMachineToken(machineId)).toThrow('revoked machine');
    } finally {
      reopened.close();
    }
  });
});
