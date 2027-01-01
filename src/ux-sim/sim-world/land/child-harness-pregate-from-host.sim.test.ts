import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveSimKitPackRef } from '../../simkit/pack-ref.js';
import { runSimWorlds } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import {
  checkPackContract,
  childHarnessEnvironment,
  runChildHarnessPregateScene,
  hostFacts,
} from './child-harness-pregate-from-host.js';

setDefaultTimeout(120_000);

const packFile = new URL('../../worlds/packs/land/child-harness-pregate-from-host.yaml', import.meta.url);
const scene = 'CHILD-HARNESS-PREGATE-FROM-HOST';
const ref = `land/${scene}`;

const tempRoots: string[] = [];
afterEach(() => {
  for (const dir of tempRoots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('CHILD-HARNESS-PREGATE-FROM-HOST-2: host receipt and failure assertions', () => {
  test('sealed worker admission and repository paths stay outside the simulated controller', () => {
    const parent = {
      ...process.env,
      ELANOUS_HQ_ELN: '/outer/hq-bin/eln',
      RES_ADMITTED_HOSTS: 'outer-worker',
      PREGATE_LOCAL_GIT: '/outer/repo.git',
      PREGATE_OPEN_PR_SNAPSHOT: '/outer/prs.json',
    };
    const env = childHarnessEnvironment(parent);
    expect(env.ELANOUS_HQ_ELN).toBeUndefined();
    expect(env.RES_ADMITTED_HOSTS).toBeUndefined();
    expect(env.PREGATE_LOCAL_GIT).toBeUndefined();
    expect(env.PREGATE_OPEN_PR_SNAPSHOT).toBeUndefined();
    expect(parent.RES_ADMITTED_HOSTS).toBe('outer-worker');
  });

  test('a failed worker transfer does not count the origin preflight as a worker invocation', async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'child-pregate-scp-'));
    tempRoots.push(universeRoot);
    const recorder = { event: () => {} } as unknown as SimWorldScenarioContext['recorder'];
    const result = await runChildHarnessPregateScene({ universeRoot, seed: 1, recorder, failScp: true });
    expect(result.ok, result.ok ? undefined : result.diff ?? result.reason).toBe(true);
    expect(result.observation?.sshFailure.gateStatus).toBe('RECEIPT_SYNC_RED');
    expect(result.observation?.sshFailure.workerInvoked).toBe(false);
    expect(result.observation?.sshFailure.greenReceiptExists).toBe(false);
  });

  for (const [seed, expectedFailure] of [
    [1, 'host-unreachable'],
    [2, 'host-refused'],
    [3, 'host-timed-out'],
  ] as const) {
    test(`seed ${seed} checks registration, local PR receipts, ${expectedFailure} and ledger failure`, async () => {
      const { workers, mirrorWorker, forbidden } = hostFacts;
      const expectedHosts = [...workers, mirrorWorker];
      const universeRoot = mkdtempSync(join(tmpdir(), `child-pregate-s${seed}-`));
      tempRoots.push(universeRoot);
      const events: Array<{ kind: string; data: unknown }> = [];
      const recorder = {
        event: (kind: string, data?: unknown) => { events.push({ kind, data }); },
      } as unknown as SimWorldScenarioContext['recorder'];
      const result = await runChildHarnessPregateScene({ universeRoot, seed, recorder });
      expect(result.ok, result.ok ? undefined : result.diff ?? result.reason).toBe(true);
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
      expect(obs.registration.admitted).not.toContain(forbidden);

      // Per-host PR receipt rows
      expect(obs.executions.map((row) => row.host)).toEqual(expectedHosts);
      expect(new Set(obs.executions.map((row) => row.pr)).size).toBe(expectedHosts.length);
      const basePr = 45000 + seed * 10;
      for (const [index, row] of obs.executions.entries()) {
        expect(row.pr).toBe(basePr + index + 1);
        expect(row.argv.slice(2, 5)).toEqual([String(row.pr), '--host', expectedHosts[index]]);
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
      const awsRow = obs.executions.find((row) => row.host === mirrorWorker);
      expect(awsRow).toBeDefined();
      expect(awsRow?.argv).toContain(String(awsRow?.pr));
      expect(awsRow?.argv).toContain(mirrorWorker);
      expect(awsRow?.gateStatus).toBe('LIGHT_PASS_NOT_FULL_GATE');
      expect(awsRow?.sshInvoked).toBe(false);

      const ssh = obs.sshFailure;
      const ledger = obs.ledgerWriteFailure;
      expect(ssh).toMatchObject({
        kind: 'ssh-failure', pr: basePr + 8, host: workers[1], exitCode: 255, sshInvoked: true, workerInvoked: true,
      });
      expect(ledger).toMatchObject({
        kind: 'ledger-write-failure', pr: basePr + 9, host: workers[0], exitCode: 4, sshInvoked: false,
        failureReason: 'lane-mkdir-FileExistsError',
      });
      for (const failure of [ssh, ledger]) {
        expect(failure.gateStatus).toBe('RECEIPT_SYNC_RED');
        expect(failure.outcome).toMatchObject({ state: 'draft', host: failure.host, status: 'RECEIPT_SYNC_RED' });
        expect(failure.prDraftAfter).toBe(true);
        expect(failure.greenReceiptExists).toBe(false);
        expect(failure.redReceipt).toMatchObject({
          status: 'ERROR', host: failure.host, pr: failure.pr, head: failure.head,
        });
      }
      expect(ledger.redReceipt?.failure).toBe('receipt-sync-red:lane-mkdir-FileExistsError');
      expect(ssh.redReceipt?.failure).toBe(expectedFailure);
      expect(events.some((ev) => ev.kind === 'host-registration')).toBe(true);
    });
  }
});

describe('CHILD-HARNESS-PREGATE-FROM-HOST-3 land registration', () => {
  test('the named scene and explicit shard run against the default expectations', async () => {
    const named = resolveSimKitPackRef(ref);
    // On a case-insensitive filesystem the ref also matches the shard file name; both forms name this one scene.
    expect(named).toMatchObject({ world: 'land', scenes: [scene] });
    // An implicit module/expect pair can still resolve when the YAML registration is missing.
    expect(resolveSimKitPackRef(packFile.pathname)).toMatchObject({
      world: named.world, kind: 'shard', scenes: named.scenes,
    });

    const stateRoot = mkdtempSync(join(tmpdir(), 'child-pregate-kernel-'));
    tempRoots.push(stateRoot);
    const summary = await runSimWorlds({
      worldId: named.world,
      only: named.scenes[0]!,
      seed: 1,
      engine: 'both',
      expectBaseFile: null,
      runId: 'child-harness-pregate-from-host-sim',
      stateRoot,
      isolate: 'inline',
      // A worker's command-level signing policy must not require keys in the synthetic HOME.
      env: { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'commit.gpgsign', GIT_CONFIG_VALUE_0: 'true' },
    });
    expect(summary.scenarios).toMatchObject(['legacy', 'graph'].map(engine => ({
      scenario: scene, engine, expected: 'green', actual: 'pass', verdict: 'pass',
    })));
    expect(summary.ok).toBe(true);
  });

  test('CLI sim run honors registered, unregistered, and renamed scene refs', async () => {
    expect(await checkPackContract()).toEqual([]);
  });

  test('renaming the registration leaves the old name unresolved', () => {
    const packRoot = mkdtempSync(join(tmpdir(), 'child-pregate-pack-'));
    tempRoots.push(packRoot);
    const dir = join(packRoot, 'packs', 'land');
    mkdirSync(dir, { recursive: true });
    const renamed = `${scene}-RENAMED`;
    // A shard file name unrelated to the scene ID keeps the lookup scene-based on every filesystem.
    writeFileSync(join(dir, 'renamed-pregate-pack.yaml'), readFileSync(packFile, 'utf8').replace(scene, renamed));
    expect(resolveSimKitPackRef(`land/${renamed}`, { packRoot }).scenes).toEqual([renamed]);
    expect(() => resolveSimKitPackRef(ref, { packRoot })).toThrow(`land has no pack shard or scene named ${scene}`);
  });
});
