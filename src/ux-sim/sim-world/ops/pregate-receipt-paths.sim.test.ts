import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { LIVE_PREGATE_RECEIPT_OWNERSHIP_MAP, verifyLiveReceiptPathFiles } from './pregate-receipt-paths.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('PREGATE-RECEIPT-TO-HQ-1 live receipt & lease ownership map', () => {
  test('names the live pregate receipt writer, landing receipt reader, and HQ lease ownership symbols present on main', () => {
    expect(verifyLiveReceiptPathFiles(REPO_ROOT)).toEqual([]);

    const writerSrc = readFileSync(join(REPO_ROOT, LIVE_PREGATE_RECEIPT_OWNERSHIP_MAP.writer.receiptKitFile), 'utf8');
    const gateDeskSrc = readFileSync(join(REPO_ROOT, LIVE_PREGATE_RECEIPT_OWNERSHIP_MAP.writer.gateDeskFile), 'utf8');
    for (const sym of LIVE_PREGATE_RECEIPT_OWNERSHIP_MAP.writer.receiptKitSymbols) {
      expect(writerSrc).toContain(sym);
    }
    expect(gateDeskSrc).toContain('writePregateReceipt');

    const helperSrc = readFileSync(join(REPO_ROOT, LIVE_PREGATE_RECEIPT_OWNERSHIP_MAP.reader.pathHelperFile), 'utf8');
    const trainSrc = readFileSync(join(REPO_ROOT, LIVE_PREGATE_RECEIPT_OWNERSHIP_MAP.reader.trainLiveFile), 'utf8');
    for (const sym of LIVE_PREGATE_RECEIPT_OWNERSHIP_MAP.reader.pathHelperSymbols) {
      expect(helperSrc).toContain(sym);
    }
    expect(trainSrc).toContain('liveGreenDir');
    expect(trainSrc).toContain('indexPregateReceiptDirs');

    const declSrc = readFileSync(join(REPO_ROOT, LIVE_PREGATE_RECEIPT_OWNERSHIP_MAP.hqLeaseOwnership.declarationFile), 'utf8');
    const leaseSrc = readFileSync(join(REPO_ROOT, LIVE_PREGATE_RECEIPT_OWNERSHIP_MAP.hqLeaseOwnership.leaseFile), 'utf8');
    for (const sym of LIVE_PREGATE_RECEIPT_OWNERSHIP_MAP.hqLeaseOwnership.declarationSymbols) {
      expect(declSrc).toContain(sym);
    }
    for (const sym of LIVE_PREGATE_RECEIPT_OWNERSHIP_MAP.hqLeaseOwnership.leaseSymbols) {
      expect(leaseSrc).toContain(sym);
    }
  });

  test('SimKit scene ops/PREGATE-RECEIPT-PATHS passes in isolated kernel run', async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'pregate-receipt-paths-'));
    tempDirs.push(stateRoot);

    const summary = await runSimWorlds({
      worldId: 'ops',
      seed: 1,
      engine: 'legacy',
      only: 'PREGATE-RECEIPT-PATHS',
      expectBaseFile: null,
      stateRoot,
      runId: 'pregate-receipt-paths-unit',
      isolate: 'inline',
    });

    expect(summary.ok).toBe(true);
    expect(summary.counts.pass).toBe(1);
    expect(summary.scenarios[0]?.verdict).toBe('pass');
  });
});
