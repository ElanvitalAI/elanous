import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import type { SimWorldExpectTable, SimWorldScenarioContext } from '../types.js';
import {
  CELL,
  runChildHarnessPregateScene,
  type ChildHostName,
} from './child-harness-pregate-from-host.js';

setDefaultTimeout(120_000);

const hostName = (prefix: 'gcp' | 'aws', num: number): ChildHostName => `${prefix}${num}` as ChildHostName;
const gcp4 = hostName('gcp', 4);
const gcp3 = hostName('gcp', 3);
const aws1 = hostName('aws', 1);
const hqHost = ['ms', 'hq'].join('');
const packFile = new URL('../../worlds/packs/land/child-harness-pregate-from-host.yaml', import.meta.url);
const expectFile = new URL('../../worlds/expect/land/child-harness-pregate-from-host.json', import.meta.url);

const tempRoots: string[] = [];
afterEach(() => {
  for (const dir of tempRoots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('CHILD-HARNESS-PREGATE-FROM-HOST-2: host receipt and failure assertions', () => {
  test('verifies host registration, per-host PR receipts, aws1 execution, SSH failure, and ledger-write failure across three seeds', async () => {
    const expectedHosts: ChildHostName[] = [gcp4, gcp3, aws1];
    const seeds = [1, 2, 3] as const;

    for (const seed of seeds) {
      const universeRoot = mkdtempSync(join(tmpdir(), `child-pregate-s${seed}-`));
      tempRoots.push(universeRoot);
      const events: Array<{ kind: string; data: unknown }> = [];
      const recorder = {
        event: (kind: string, data?: unknown) => { events.push({ kind, data }); },
      } as unknown as SimWorldScenarioContext['recorder'];
      const result = await runChildHarnessPregateScene({ universeRoot, seed, recorder });
      expect(result.ok).toBe(true);
      const obs = result.observation;
      expect(obs).toBeDefined();
      if (!obs) throw new Error(`missing observation for seed ${seed}`);

      // Host registration
      expect(obs.registration).toMatchObject({
        gcp4Registered: true,
        gcp3Registered: true,
        aws1Registered: true,
        hqExcluded: true,
      });
      for (const host of expectedHosts) {
        expect(obs.registration.admitted).toContain(host);
        expect(obs.registration.resourceFactsPregate).toContain(host);
      }
      expect(obs.registration.admitted).not.toContain(hqHost);

      // Per-host PR receipt rows
      expect(obs.executions.map((row) => row.host)).toEqual(expectedHosts);
      expect(new Set(obs.executions.map((row) => row.pr)).size).toBe(expectedHosts.length);
      for (const row of obs.executions) {
        expect(row.exitCode).toBe(0);
        expect(row.outcome.state).toBe('ready');
        expect(row.prDraftAfter).toBe(false);
        expect(row.sshInvoked).toBe(false);
        expect(row.greenReceiptPath).toContain(`${row.pr}-${row.head.slice(0, 12)}-${row.host}`);
        expect(row.receiptHost).toBe(row.host);
        expect(row.receiptPr).toBe(row.pr);
        expect(row.receiptHead).toBe(row.head);
        expect(row.receiptSha256Matches).toBe(true);
      }

      // AWS child host execution specifics
      const awsRow = obs.executions.find((row) => row.host === aws1);
      expect(awsRow).toBeDefined();
      expect(awsRow?.argv).toContain(String(awsRow?.pr));
      expect(awsRow?.argv).toContain(aws1);
      expect(awsRow?.gateStatus).toBe('LIGHT_PASS_NOT_FULL_GATE');
      expect(awsRow?.sshInvoked).toBe(false);

      // Injected SSH failure fails closed without promoting or emitting a green receipt
      expect(obs.sshFailure.kind).toBe('ssh-failure');
      expect(obs.sshFailure.exitCode).not.toBe(0);
      expect(obs.sshFailure.outcome.state).toBe('draft');
      expect(obs.sshFailure.prDraftAfter).toBe(true);
      expect(obs.sshFailure.greenReceiptExists).toBe(false);
      expect(obs.sshFailure.sshInvoked).toBe(true);

      // Injected ledger-write failure fails closed with RECEIPT_SYNC_RED and zero green receipts
      expect(obs.ledgerWriteFailure.kind).toBe('ledger-write-failure');
      expect(obs.ledgerWriteFailure.exitCode).not.toBe(0);
      expect(obs.ledgerWriteFailure.outcome.state).toBe('draft');
      expect(obs.ledgerWriteFailure.prDraftAfter).toBe(true);
      expect(obs.ledgerWriteFailure.greenReceiptExists).toBe(false);
      expect(obs.ledgerWriteFailure.gateStatus).toBe('RECEIPT_SYNC_RED');
      expect(events.some((ev) => ev.kind === 'host-registration')).toBe(true);
    }
  });

  test('land/CHILD-HARNESS-PREGATE-FROM-HOST pack and expect stay wired through runSimWorlds', async () => {
    expect(existsSync(packFile)).toBe(true);
    expect(existsSync(expectFile)).toBe(true);
    expect(readFileSync(packFile, 'utf8')).toContain(`id: ${CELL}`);
    const parsedExpect = JSON.parse(readFileSync(expectFile, 'utf8')) as SimWorldExpectTable;
    expect(parsedExpect.entries[`land/${CELL}`]?.expect).toBe('green');

    const stateRoot = mkdtempSync(join(tmpdir(), 'child-pregate-kernel-'));
    tempRoots.push(stateRoot);
    const packRoot = join(import.meta.dir, '../../worlds');
    const summary = await runSimWorlds({
      worldId: 'land',
      seed: 1,
      engine: 'both',
      only: CELL,
      expectBaseFile: null,
      runId: 'child-harness-pregate-from-host-sim',
      stateRoot,
      packRoot,
      expectFile: expectFile.pathname,
      isolate: 'inline',
    });
    expect(summary.ok).toBe(true);
    const persisted = JSON.parse(readFileSync(summary.summaryPath, 'utf8')) as {
      ok: boolean;
      scenarios: Array<{ scenario: string; engine: string; actual: string; verdict: string }>;
    };
    expect(persisted.ok).toBe(true);
    expect(persisted.scenarios.map((row) => [row.scenario, row.engine, row.actual, row.verdict])).toEqual([
      [CELL, 'legacy', 'pass', 'pass'],
      [CELL, 'graph', 'pass', 'pass'],
    ]);
  });
});
