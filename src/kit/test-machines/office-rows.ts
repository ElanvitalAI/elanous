import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { loadReadinessPolicy } from '../host-readiness/index.js';
import { openTestMachines, type TestMachine } from './index.js';
import { resourceLedgerPath, recordWorldEventsWith } from '../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../resource-ledger/world-registry.js';
import type { WriteDeps } from '../../resource-ledger/host-registry.js';
import type { WorldKind } from '../../resource-ledger/world-types.js';

type OfficeMark = { carrier: string; member: string; snapshot: string };
type OfficeRow = TestMachine & { office: OfficeMark };
type Lease = { asker?: string; until?: string };

function ledgerFor(deps: WriteDeps): string {
  return deps.ledgerPath ?? resourceLedgerPath();
}

function registryRoot(ledger: string): string {
  return basename(ledger) === 'events.jsonl' && basename(dirname(ledger)) === 'resource-ledger'
    ? dirname(dirname(ledger)) : dirname(ledger);
}

function rowFor(carrier: string, name: string, snapshot: string): OfficeRow {
  const policy = loadReadinessPolicy();
  const purposes = [...(policy.windows?.purposes ?? [])];
  if (purposes.length === 0) throw new Error('Windows test-machine purposes missing from host-readiness policy');
  return {
    id: `office:${carrier}:${name}`,
    kind: 'windows',
    processor: 'arm64',
    carrier,
    entry: { prlctl: name },
    purposes,
    snapshot,
    owner: 'GUARDIAN',
    office: { carrier, member: name, snapshot },
  };
}

function importRow(root: string, row: OfficeRow): void {
  const dir = mkdtempSync(join(tmpdir(), 'elanous-office-row-'));
  const file = join(dir, 'row.json');
  try {
    writeFileSync(file, JSON.stringify([row]), { mode: 0o600 });
    openTestMachines({ root }).importFile(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function registerOfficeTestMachine(carrier: string, name: string, snapshot: string, active: boolean, deps: WriteDeps = {}): void {
  const officeLedger = ledgerFor(deps);
  const root = registryRoot(officeLedger);
  const machineLedger = resourceLedgerPath(root);
  const row = rowFor(carrier, name, snapshot);
  if (active) {
    importRow(root, row);
    return;
  }
  recordWorldEventsWith(machineLedger, events => {
    const now = new Date();
    const actor = foldWorld(events, now).actors.find(candidate => {
      const machine = candidate.meta.testMachine as OfficeRow | undefined;
      return candidate.id === `test-machine:${row.id}` && machine?.office?.carrier === carrier && machine.office.member === name;
    });
    const lease = actor?.meta.testMachineLease as Lease | undefined;
    if (lease && (!lease.asker || !lease.until || !Number.isFinite(Date.parse(lease.until)) || Date.parse(lease.until) > +now))
      throw new Error(`Office member ${name} is reserved by ${lease.asker || 'unknown'}; down left the test machine registered`);
    if (!actor || actor.registered === false) return [];
    return [{
      event: 'world-actor', at: now.toISOString(), by: 'GUARDIAN',
      actor: { id: actor.id, kind: 'test-machine' as WorldKind, mode: 'owner', registered: false,
        owner: actor.owner, purpose: actor.purpose, host: actor.host, meta: { testMachine: row } },
    }];
  });
}
