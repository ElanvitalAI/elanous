// PREGATE-RECEIPT-TO-HQ-1 — Live receipt paths and lease ownership are identified.
// Records the verified live pregate receipt writer, landing receipt reader, and HQ lease ownership symbols
// before either path is modified, and drives those real modules end-to-end inside an isolated universe.
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { findPregateReceipt, liveGreenDir } from '../../../commitment/pregate-receipt-dir.js';
import { hqHostOf, parseHqDeclaration } from '../../../hq/declaration.js';
import { decideAcquire, parseLease, serializeLease } from '../../../hq/lease.js';
import {
  indexPregateReceiptDirs,
  pregateLaneDir,
  readPregateReceipt,
  writePregateReceipt,
} from '../../../kit/receipt/index.js';
import { SIMKIT_METRIC_EVENT } from '../../simkit/receipt.js';
import type { SimWorldScenario } from '../types.js';

export interface PregateReceiptOwnershipMap {
  readonly writer: {
    readonly receiptKitFile: string;
    readonly receiptKitSymbols: readonly string[];
    readonly gateDeskFile: string;
    readonly gateDeskSymbol: string;
    readonly externalToolPath: string;
  };
  readonly reader: {
    readonly pathHelperFile: string;
    readonly pathHelperSymbols: readonly string[];
    readonly trainLiveFile: string;
    readonly trainLiveSymbol: string;
    readonly receiptKitSymbols: readonly string[];
  };
  readonly hqLeaseOwnership: {
    readonly declarationFile: string;
    readonly declarationSymbols: readonly string[];
    readonly leaseFile: string;
    readonly leaseSymbols: readonly string[];
  };
}

export const LIVE_PREGATE_RECEIPT_OWNERSHIP_MAP: PregateReceiptOwnershipMap = {
  writer: {
    receiptKitFile: 'src/kit/receipt/index.ts',
    receiptKitSymbols: ['pregateEvidenceDir', 'pregateLaneDir', 'writePregateReceipt'],
    gateDeskFile: 'src/kit/gate-desk/live.ts',
    gateDeskSymbol: 'finishRemotePregateLight',
    externalToolPath: 'seat-state/RES/tools/pregate.py',
  },
  reader: {
    pathHelperFile: 'src/commitment/pregate-receipt-dir.ts',
    pathHelperSymbols: ['pregateGreenDir', 'liveGreenDir', 'findPregateReceipt'],
    trainLiveFile: 'src/land-graph/train/live.ts',
    trainLiveSymbol: 'greenAfterDiversion',
    receiptKitSymbols: ['indexPregateReceiptDirs', 'listPregateReceiptDirs', 'readPregateReceipt'],
  },
  hqLeaseOwnership: {
    declarationFile: 'src/hq/declaration.ts',
    declarationSymbols: ['parseHqDeclaration', 'readHqDeclaration', 'hqHostOf', 'declaredHqHost'],
    leaseFile: 'src/hq/lease.ts',
    leaseSymbols: ['parseLease', 'decideAcquire', 'decideRenew', 'decideRelease', 'decideArbiterCheck'],
  },
};

export function verifyLiveReceiptPathFiles(repoRoot: string): readonly string[] {
  const paths = [
    LIVE_PREGATE_RECEIPT_OWNERSHIP_MAP.writer.receiptKitFile,
    LIVE_PREGATE_RECEIPT_OWNERSHIP_MAP.writer.gateDeskFile,
    LIVE_PREGATE_RECEIPT_OWNERSHIP_MAP.reader.pathHelperFile,
    LIVE_PREGATE_RECEIPT_OWNERSHIP_MAP.reader.trainLiveFile,
    LIVE_PREGATE_RECEIPT_OWNERSHIP_MAP.hqLeaseOwnership.declarationFile,
    LIVE_PREGATE_RECEIPT_OWNERSHIP_MAP.hqLeaseOwnership.leaseFile,
  ];
  return paths.filter((rel) => !existsSync(resolve(repoRoot, rel)));
}

const PR_NUMBER = 42064;
const PR_HEAD = 'abcdef0123456789abcdef0123456789abcdef01';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PREGATE-RECEIPT-PATHS',
    title: 'Live receipt paths and lease ownership are identified',
    async run(ctx) {
      const repoRoot = resolve(import.meta.dir, '../../../..');
      const missingFiles = verifyLiveReceiptPathFiles(repoRoot);

      const baseDir = ctx.universeRoot || tmpdir();
      mkdirSync(baseDir, { recursive: true });
      const workRoot = mkdtempSync(join(baseDir, 'pregate-paths-'));
      try {
        const acq = decideAcquire(null, 'lease-holder-hq', 1_000, 1_500);
        if (!acq.ok) {
          return { ok: false, diff: acq.reason, reason: acq.reason };
        }
        const parsedLease = parseLease(serializeLease(acq.next));
        const decl = parseHqDeclaration(
          'hq:\n  authorityLocation: fallback-hq\n',
          JSON.stringify({ holder: parsedLease?.holder ?? null }),
        );
        const activeHq = hqHostOf(decl);

        const oldSeatState = join(workRoot, 'old-hq', 'seat-state');
        const holderSeatState = join(workRoot, activeHq ?? 'none', 'seat-state');
        mkdirSync(pregateLaneDir('PREGATE-GREEN', oldSeatState), { recursive: true });

        const receiptDir = join(
          pregateLaneDir('PREGATE-GREEN', holderSeatState),
          `${PR_NUMBER}-${PR_HEAD.slice(0, 12)}-${activeHq}`,
        );
        writePregateReceipt(
          receiptDir,
          {
            pr: PR_NUMBER,
            head: PR_HEAD,
            host: activeHq,
            status: 'LIGHT_PASS_NOT_FULL_GATE',
            steps: [{ name: 'focused', exit: 0 }],
          },
          { pr: PR_NUMBER, head: PR_HEAD, host: activeHq, status: 'LIGHT_PASS_NOT_FULL_GATE' },
        );

        const cleanEnv = {} as NodeJS.ProcessEnv;
        const holderGreenDir = liveGreenDir(holderSeatState, cleanEnv);
        const oldGreenDir = liveGreenDir(oldSeatState, cleanEnv);
        const holderIndex = indexPregateReceiptDirs(holderSeatState, 'PREGATE-GREEN', holderGreenDir);
        const holderMatch = findPregateReceipt(holderGreenDir, PR_NUMBER, PR_HEAD);
        const readBack = holderMatch ? readPregateReceipt(join(holderGreenDir, holderMatch), { expectedPr: PR_NUMBER }) : null;
        const oldMatch = findPregateReceipt(oldGreenDir, PR_NUMBER, PR_HEAD);

        ctx.recorder.event('pregate-paths.ownership', {
          writer: LIVE_PREGATE_RECEIPT_OWNERSHIP_MAP.writer.receiptKitFile,
          reader: LIVE_PREGATE_RECEIPT_OWNERSHIP_MAP.reader.trainLiveFile,
          hqLeaseSource: LIVE_PREGATE_RECEIPT_OWNERSHIP_MAP.hqLeaseOwnership.declarationFile,
          activeHq,
        });
        ctx.recorder.event('pregate-paths.split-observed', {
          holderHasReceipt: Boolean(holderMatch && readBack?.head === PR_HEAD && holderIndex.get(PR_NUMBER)?.length === 1),
          oldSeatHasReceipt: oldMatch !== null,
        });
        ctx.recorder.event(SIMKIT_METRIC_EVENT, {
          tasks: 3,
          completed: 3,
          hints: 0,
          calls: 3,
          costUsd: 0,
          timeMs: 1,
        });

        const errors: string[] = [];
        if (missingFiles.length > 0) errors.push(`missing live files: ${missingFiles.join(', ')}`);
        if (activeHq !== 'lease-holder-hq') errors.push(`expected activeHq=lease-holder-hq, got ${String(activeHq)}`);
        if (!holderMatch || readBack?.head !== PR_HEAD || holderIndex.get(PR_NUMBER)?.length !== 1) {
          errors.push('holder green receipt lookup failed');
        }
        if (oldMatch !== null) errors.push(`expected old seat green lookup null, got ${oldMatch}`);

        if (errors.length > 0) {
          const msg = errors.join('; ');
          return { ok: false, diff: msg, reason: msg };
        }
        return { ok: true, diff: null, reason: 'writer, landing reader, and HQ lease ownership paths verified' };
      } finally {
        rmSync(workRoot, { recursive: true, force: true });
      }
    },
  },
];
