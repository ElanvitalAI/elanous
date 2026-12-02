import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deleteMemory, saveMemory } from '../../../memory.js';
import {
  createBackupRecoveryKeyPair,
  createBackupSenderKeyPair,
  encryptMemoryStoreBackup,
  restoreMemoryStoreBackup,
  verifyMemoryRecallParity,
} from '../../../nexus/members/cloud-backup-e2e.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'SUP-MEM-CLOUD-RESTORE-RECALL-PARITY',
    title: 'Encrypted memory cloud backup restores to empty VM with 5-query recall parity and fail-closed controls',
    async run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
      const scratch = mkdtempSync(join(tmpdir(), `sim-mem-restore-s${ctx.seed}-`));
      try {
        const sourceRoot = join(scratch, 'source');
        const restoredRoot = join(scratch, 'restored');
        const driftRoot = join(scratch, 'drift');
        mkdirSync(sourceRoot, { recursive: true });

        const tag = `seed-${ctx.seed}`;
        const cards = [
          {
            type: 'user' as const,
            name: `release-policy-${tag}`,
            description: `Release gate checklist verification for ${tag}`,
            body: `Every release artifact for ${tag} requires green verification.`,
            pinned: true,
            priority: 3,
          },
          {
            type: 'feedback' as const,
            name: `typescript-determinism-${tag}`,
            description: `Keep strict typescript modules deterministic in ${tag}`,
            body: `Deterministic sorting guarantees identical recall order for ${tag}.`,
            priority: 2,
          },
          {
            type: 'project' as const,
            name: `backup-encryption-scope-${tag}`,
            description: `Client side xchacha20poly1305 encryption contract for ${tag}`,
            body: `Server stores opaque ciphertext envelopes only during ${tag}.`,
          },
          {
            type: 'reference' as const,
            name: `quota-ledger-reference-${tag}`,
            description: `Catalog quota ledger reconciliation guide for ${tag}`,
            body: `Quota dataKinds come strictly from catalog rows in ${tag}.`,
          },
          {
            type: 'project' as const,
            name: `복원-일치-규칙-${tag}`,
            description: `새 머신 복원 뒤 기억 회상 일치 검증 ${tag}`,
            body: `빈 머신 복원 뒤 다섯 건의 질의로 회상 일치를 증명한다 ${tag}.`,
            priority: 1,
          },
        ];

        const savedIds = cards.map((card) => saveMemory(card, sourceRoot).id);
        const recovery = await createBackupRecoveryKeyPair();
        const sender = await createBackupSenderKeyPair();
        const packed = await encryptMemoryStoreBackup(sourceRoot, recovery.publicKey, sender);

        ctx.recorder.event('memory-backup.encrypted', {
          seed: ctx.seed,
          engine: ctx.engine,
          dataKind: packed.envelope.dataKind,
          fileCount: packed.bundle.fileCount,
        });

        const restored = await restoreMemoryStoreBackup(packed.envelope, restoredRoot, recovery, {
          id: packed.envelope.id,
          minGeneration: packed.envelope.generation,
          trustedSenderPublicKey: sender.publicKey,
        });

        const queries = [
          `release gate checklist ${tag}`,
          `strict typescript deterministic ${tag}`,
          `xchacha20poly1305 encryption contract ${tag}`,
          `quota ledger reconciliation ${tag}`,
          `새 머신 복원 기억 회상 ${tag}`,
        ];
        const receipt = verifyMemoryRecallParity(sourceRoot, restoredRoot, queries);
        ctx.recorder.event('memory-backup.parity', {
          seed: ctx.seed,
          engine: ctx.engine,
          ok: receipt.ok,
          matchedCount: receipt.matchedCount,
          indexMatched: receipt.indexMatched,
        });

        if (!receipt.ok || !receipt.indexMatched || receipt.matchedCount !== queries.length) {
          return {
            ok: false,
            reason: 'parity-mismatch',
            diff: `ok=${receipt.ok} matched=${receipt.matchedCount}/${queries.length}`,
          };
        }
        for (let idx = 0; idx < savedIds.length; idx += 1) {
          if (!receipt.queries[idx]?.restoredHitIds.includes(savedIds[idx]!)) {
            return { ok: false, reason: 'missing-expected-hit', diff: `query index ${idx}` };
          }
        }

        // Negative control: deleting one restored card must flip parity receipt to false.
        await restoreMemoryStoreBackup(packed.envelope, driftRoot, recovery, {
          id: packed.envelope.id,
          minGeneration: packed.envelope.generation,
          trustedSenderPublicKey: sender.publicKey,
        });
        deleteMemory(savedIds[3]!, driftRoot);
        const drifted = verifyMemoryRecallParity(sourceRoot, driftRoot, queries);
        if (drifted.ok) {
          return { ok: false, reason: 'drift-not-detected', diff: 'drifted.ok was true after deleting restored card' };
        }

        // Negative control: wrong recovery key must be denied.
        const wrongKey = await createBackupRecoveryKeyPair();
        let deniedWrongKey = false;
        try {
          await restoreMemoryStoreBackup(packed.envelope, join(scratch, 'wrong-key'), wrongKey, {
            id: packed.envelope.id,
            minGeneration: packed.envelope.generation,
            trustedSenderPublicKey: sender.publicKey,
          });
        } catch {
          deniedWrongKey = true;
        }
        if (!deniedWrongKey) {
          return { ok: false, reason: 'wrong-key-not-denied', diff: 'wrong recovery key was accepted' };
        }

        ctx.recorder.event('memory-backup.verified', {
          seed: ctx.seed,
          engine: ctx.engine,
          restoredCount: restored.restoredFiles.length,
          receiptSha256: receipt.receiptSha256,
        });

        return { ok: true };
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    },
  },
];
