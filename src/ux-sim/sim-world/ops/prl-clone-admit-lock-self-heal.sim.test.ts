import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exerciseLockSelfHeal } from './prl-clone-admit-lock-self-heal.js';

// Independent oracle: changing the scene's own expectation must not bless a regression.
const EXPECTED = {
  recordedOwner: true, healed: 'got', secondAsker: 'vm-busy', afterUnlock: 'gone', leftovers: [],
  deadButYoung: 'vm-busy', liveOwner: 'prl-lock-stale', liveOwnerToken: 36, unrecordedOwner: 'prl-lock-stale',
  foreignHost: 'prl-lock-stale', tamperedOwner: 'prl-lock-stale', tamperedSideEffect: false,
};

const SRC = join(import.meta.dir, '../../../land-graph/win-scenario-prlctl-transport.ts');

test('PRL-CLONE-ADMIT-LOCK-SELF-HEAL: a lock whose runner was SIGKILLed is reclaimed · every doubtful lock stays stale', async () => {
  const root = mkdtempSync(join(tmpdir(), 'prl-heal-'));
  try { expect(await exerciseLockSelfHeal(root)).toEqual(EXPECTED); } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

// Mutation: break one clause of the self-healing rule in a copy of the product module → the scene must go RED.
const MUTANTS: Record<string, [string, string]> = {
  'never reclaims': ["word === 'stale' && reclaimDeadOwner(o, id)", "false && reclaimDeadOwner(o, id)"],
  'ignores a live owner': ['|| alive(Number(m[2]))', '|| false'],
  'ignores the owner host': ["m[1] !== prlLockOwnerRef().replace(/:\\d+$/, '') ||", ''],
  'interpolates any owner text': ['!/^[\\w-]{8,64}$/.test(tok)', 'false'],
};
for (const [name, [from, to]] of Object.entries(MUTANTS)) {
  test(`mutation RED: ${name}`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'prl-heal-mut-'));
    try {
      const src = readFileSync(SRC, 'utf8');
      expect(src.split(from).length).toBe(2);   // the mutation point exists exactly once
      const copy = join(root, 'mutant.ts');
      writeFileSync(copy, src.replace(from, to));
      const seen = await exerciseLockSelfHeal(join(root, 'u'), await import(copy));
      expect(seen).not.toEqual(EXPECTED);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 60_000);
}
