// TRUST-ROOT-REVOKE-ORDER (0.4.16 P1 · Terra r3 #40665):
// Verifies:
//   1. `revokeApprovalSigner` persists trust-root.json BEFORE deleting the private key —
//      if writing trust-root.json fails, the private key stays intact and signing continues cleanly.
//   2. Normal `revokeApprovalSigner` writes trust-root.json first and removes the private key afterward.
//   3. `DecisionLedger.repairLegacyChain()` safely repairs an operational ledger broken by an interleaved
//      unhashed legacy TG runner row (with `.bak` backup), while refusing fail-closed on tampered chained rows.

import { afterEach, describe, expect, test } from 'bun:test';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ensureApprovalSigner,
  revokeApprovalSigner,
  signApprovalProof,
  signerPaths,
  signerStatus,
} from './approval-signer.js';
import { DecisionLedger } from './decision-ledger.js';

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0) {
    try { rmSync(tempDirs.pop()!, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

describe('TRUST-ROOT-REVOKE-ORDER (0.4.16 P1): fail-closed revoke order & legacy chain repair', () => {
  test('revokeApprovalSigner writes trust-root.json BEFORE deleting private key; write failure keeps signing intact', () => {
    const root = mkdtempSync(join(tmpdir(), 'trust-root-revoke-order-'));
    tempDirs.push(root);
    const ownerLedgerPath = join(root, 'cred-owner.json');
    const baseOpts = { stateDir: root, ownerLedgerPath, host: 'test-host' };

    const init = ensureApprovalSigner(baseOpts);
    expect(init.state).toBe('generated');
    expect(init.keyId).toBeTruthy();

    const paths = signerPaths(root);
    expect(existsSync(paths.key)).toBe(true);
    expect(existsSync(paths.trustRoot)).toBe(true);

    // 1. Simulate trust-root.json write failure -> private key MUST NOT be deleted and signing still works!
    expect(() =>
      revokeApprovalSigner(init.keyId!, {
        ...baseOpts,
        writeTrustRoot: () => {
          throw new Error('simulated ENOSPC on trust-root.json');
        },
      }),
    ).toThrow('simulated ENOSPC');

    expect(existsSync(paths.key)).toBe(true);
    expect(signerStatus(baseOpts).state).toBe('ready');
    const signed = signApprovalProof(
      {
        ref: 'release-critpath/0.4.16/deadbeef/notes123',
        cardId: 'DEC-1',
        raisedAt: '2026-12-01T00:00:00.000Z',
        choice: 'a',
        via: 'telegram',
        platformUserId: '1001',
      },
      baseOpts,
    );
    expect(signed.ok).toBe(true);

    // 2. Normal revoke succeeds: trust-root written first, then private key deleted
    let keyExistedDuringTrustRootWrite = false;
    const realWrite = (path: string, file: unknown) => {
      keyExistedDuringTrustRootWrite = existsSync(paths.key);
      writeFileSync(path, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o644 });
    };
    const res = revokeApprovalSigner(init.keyId!, { ...baseOpts, writeTrustRoot: realWrite });
    expect(keyExistedDuringTrustRootWrite).toBe(true);
    expect(res).toEqual({ revoked: true, deletedPrivateKey: true });
    expect(existsSync(paths.key)).toBe(false);
  });

  test('DecisionLedger.repairLegacyChain recovers interleaved unhashed legacy TG rows with backup and refuses tampered rows', () => {
    const root = mkdtempSync(join(tmpdir(), 'decision-chain-repair-'));
    tempDirs.push(root);
    const ledgerPath = join(root, 'decisions', 'decisions.jsonl');
    const ledger = new DecisionLedger({
      stateDir: root,
      resolveVersion: () => ({ released: '0.4.16', dev: '0.4.17-dev.0', codename: null }),
    });

    // Append 1st chained decision
    const first = ledger.raise({
      title: 'First chained card',
      category: 'scope',
      scqa: { s: 's1', c: 'c1', q: 'q1', a: 'a1' },
      options: [
        { key: 'a', label: 'Yes', consequence: 'proceed' },
        { key: 'b', label: 'No', consequence: 'stop' },
      ],
      recommendation: { option: 'a', why: 'safe' },
      raisedBy: { agent: 'OP' },
    });

    // Simulate old TG runner appending an unhashed legacy `decided` row (missing chainSha/chainPrev & via)
    appendFileSync(
      ledgerPath,
      `${JSON.stringify({
        type: 'decided',
        id: first.id,
        at: '2026-12-01T01:00:00.000Z',
        by: { kind: 'human' },
        choice: 'a',
      })}\n`,
      'utf8',
    );

    // Append another chained decision after the unhashed row
    ledger.raise({
      title: 'Second chained card',
      category: 'scope',
      scqa: { s: 's2', c: 'c2', q: 'q2', a: 'a2' },
      options: [
        { key: 'a', label: 'Yes', consequence: 'proceed' },
        { key: 'b', label: 'No', consequence: 'stop' },
      ],
      recommendation: { option: 'a', why: 'safe' },
      raisedBy: { agent: 'OP' },
    });

    // Before repair: verifyChain reports broken chain on row 2
    const broken = ledger.verifyChain();
    expect(broken.ok).toBe(false);
    expect(broken.problems.some((p) => p.includes('chain fields missing after chained rows'))).toBe(true);

    // Repair recovers chain cleanly and preserves backup
    const repaired = ledger.repairLegacyChain();
    expect(repaired.ok).toBe(true);
    expect(repaired.repaired).toBe(1);
    expect(repaired.backupPath).toBeTruthy();
    expect(existsSync(repaired.backupPath!)).toBe(true);
    expect(ledger.verifyChain()).toEqual({ ok: true, problems: [], legacy: 0 });
    expect(ledger.show(first.id).status).toBe('decided');

    // Genuine payload tampering on a chained row MUST be refused fail-closed
    const tamperedContent = readFileSync(ledgerPath, 'utf8').replace('Second chained card', 'Tampered card title');
    writeFileSync(ledgerPath, tamperedContent, 'utf8');
    const refused = ledger.repairLegacyChain();
    expect(refused.ok).toBe(false);
    expect(refused.reason).toContain('payload tampered');
  });
});
