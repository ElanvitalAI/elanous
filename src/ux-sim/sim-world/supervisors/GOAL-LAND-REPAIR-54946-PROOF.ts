import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  createScopeCoordination,
  runRetention,
  type LeaseStore,
  type ObservationIO,
} from '../../../../scripts/release-loop/release-retention.js';
import { readLedger, tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Synthetic landing facts exercise the real admission path; live pregate is measured separately by HQ.
const PR = 54946;
const REPAIRED_HEAD = '7a3625bbaffc65f55ea8e03fb8fafeff30c2945f';
const OLD_HEAD = '2db58bb294073d8fc7b7206196a34a3c140d9795';
const GRACE_MS = 604_800_000;
const FIRST_SEEN = '2026-12-01T00:00:00.000Z';
const AT_EXPIRY = new Date('2026-12-08T00:00:00.000Z');
const PR_FILES = [
  'scripts/release-loop/release-retention.ts',
  'scripts/release-loop/release-retention.test.ts',
  'scripts/release-loop/doctor-remedy-publish.ts',
  'scripts/release-loop/desktop-feed-publish.ts',
];

function createMemoryStores(scope: string, orphan: string) {
  let obsState: { v: 1; scope: string; orphans: Record<string, string> } | null = {
    v: 1,
    scope,
    orphans: { [orphan]: FIRST_SEEN },
  };
  let obsGen = '1';
  let leaseState: { v: 1; scope: string; role: 'publish' | 'retention'; holder: string; expiresAt: string } | null = null;
  let leaseGen = '0';

  const observations: ObservationIO = {
    read: async () => ({ state: obsState, generation: obsGen }),
    write: async (_scope, next, expectedGen) => {
      if (expectedGen !== obsGen) throw new Error('observation generation mismatch');
      obsState = next;
      obsGen = String(Number(obsGen) + 1);
    },
  };
  const leaseStore: LeaseStore = {
    read: async () => ({ lease: leaseState, generation: leaseGen }),
    write: async (_scope, next, expectedGen) => {
      if (expectedGen !== leaseGen) throw new Error('lease generation mismatch');
      leaseState = next;
      leaseGen = String(Number(leaseGen) + 1);
      return leaseGen;
    },
    remove: async (_scope, expectedGen) => {
      if (expectedGen !== leaseGen) throw new Error('lease generation mismatch');
      leaseState = null;
      leaseGen = '0';
    },
  };
  return { observations, leaseStore };
}

async function verifyRetentionCoordination() {
  for (const [scope, orphan] of [
    ['feed', 'releases/0.4.1/elanous-0.4.1.dmg'],
    ['doctor-remedy', 'doctor-remedy/parts/old-part.tgz'],
  ] as const) {
    const uncoordinated = createMemoryStores(scope, orphan);
    const uncoordRemoved: string[] = [];
    const refused = await runRetention(
      { scope, decisions: [{ name: orphan, action: 'grace', reason: 'orphan awaiting observation' }] },
      {
        observations: uncoordinated.observations,
        remove: async name => { uncoordRemoved.push(name); },
        writeReceipt: async () => undefined,
      },
      true,
      AT_EXPIRY,
      'receipts/',
      GRACE_MS,
    );
    if (!refused.refused?.includes('not coordinated') || uncoordRemoved.length !== 0) {
      return { ok: false as const, detail: `${scope}: expected uncoordinated refusal, got ${JSON.stringify(refused)}` };
    }

    const blocked = createMemoryStores(scope, orphan);
    const pubCoord = createScopeCoordination(blocked.leaseStore, { holder: 'pub-1', ttlMs: 60_000 });
    const pubLease = await pubCoord.acquire(scope, 'publish', AT_EXPIRY);
    const blockedRemoved: string[] = [];
    const blockedReceipt = await runRetention(
      { scope, decisions: [{ name: orphan, action: 'grace', reason: 'orphan awaiting observation' }] },
      {
        observations: blocked.observations,
        coordination: createScopeCoordination(blocked.leaseStore, { holder: 'ret-1', isReferenced: async () => false }),
        remove: async name => { blockedRemoved.push(name); },
        writeReceipt: async () => undefined,
      },
      true,
      AT_EXPIRY,
      'receipts/',
      GRACE_MS,
    );
    await pubCoord.release(scope, pubLease);
    if (blockedReceipt.refused !== 'unsafe deletion: retention and publication are not coordinated' || blockedRemoved.length !== 0) {
      return { ok: false as const, detail: `${scope}: expected active publisher lease refusal, got ${JSON.stringify(blockedReceipt)}` };
    }

    const coordinated = createMemoryStores(scope, orphan);
    const coordRemoved: string[] = [];
    const applied = await runRetention(
      { scope, decisions: [{ name: orphan, action: 'grace', reason: 'orphan awaiting observation' }] },
      {
        observations: coordinated.observations,
        coordination: createScopeCoordination(coordinated.leaseStore, { holder: 'ret-2', isReferenced: async () => false }),
        remove: async name => { coordRemoved.push(name); },
        writeReceipt: async () => undefined,
      },
      true,
      AT_EXPIRY,
      'receipts/',
      GRACE_MS,
    );
    if (applied.refused !== undefined || coordRemoved.join(',') !== orphan || applied.deleted.join(',') !== orphan) {
      return { ok: false as const, detail: `${scope}: expected coordinated deletion, got ${JSON.stringify(applied)}` };
    }
  }
  return { ok: true as const };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-54946-PROOF',
  title: 'PR #54946 coordinated retention proof passes and only a green same-head receipt lands once',
  async run(ctx) {
    const retentionCheck = await verifyRetentionCoordination();
    if (!retentionCheck.ok) {
      return simWorldFailure('PR #54946 retention coordination proof failed', retentionCheck.detail);
    }

    const pr: PrInfo = {
      number: PR, head: REPAIRED_HEAD, base: 'main', draft: false, state: 'OPEN',
      title: 'Repair PR #54946 coordinated retention and merge conflicts', author: 'fixture', files: PR_FILES,
    };
    const green: Receipt = {
      dir: ctx.universeRoot, rawDir: ctx.universeRoot, head: REPAIRED_HEAD, host: 'fixture',
      focused: ['src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-54946-PROOF.sim.test.ts'],
      focusedExit: 0,
    };
    const attempts: string[] = [];

    async function tick(name: string, receipt: Receipt | null) {
      const stateRoot = join(ctx.universeRoot, name);
      mkdirSync(stateRoot, { recursive: true });
      const deps: LandDeps = {
        stateRoot, now: () => new Date('2026-12-28T13:50:00Z'), mode: 'live', synthetic: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => number === PR && receipt?.head === wanted ? receipt : null,
        olderReceiptHead: () => null,
        focused: row => row.focusedExit === 0 ? { pass: 2, fail: 0 } : { pass: 0, fail: 1 },
        security: () => [],
        land: async () => { attempts.push(name); return { rc: 0, text: 'merged' }; },
        post: () => {}, record: () => {},
      };
      const result = await tickLand(deps);
      return {
        error: result.error,
        decision: result.decisions.find(row => row.pr === PR),
        landed: readLedger(stateRoot).find(row => row.pr === PR && row.event === 'landed'),
      };
    }

    const missing = await tick('missing', null);
    const stale = await tick('stale', { ...green, head: OLD_HEAD });
    const conflict = await tick('conflict', { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } });
    const red = await tick('red', { ...green, red: { failed: [{ name: 'rules-and-ratchets', exit: 1 }] } });
    const unchecked = await tick('unchecked', { ...green, contractScenes: 'absent' });
    const accepted = await tick('green', green);
    const repeated = await tick('green', green);
    const observed = { retentionOk: retentionCheck.ok, missing, stale, conflict, red, unchecked, accepted, repeated, attempts };
    ctx.recorder.event('land.repair.54946.proof', observed);

    if (missing.error || missing.decision?.cls !== 'no-receipt'
      || stale.error || stale.decision?.cls !== 'no-receipt'
      || conflict.error || conflict.decision?.cls !== 'merge-conflict'
      || red.error || red.decision?.cls !== 'pregate-red'
      || unchecked.error || unchecked.decision?.cls !== 'contract-scene-absent'
      || accepted.error || accepted.decision?.action !== 'land' || accepted.landed?.head !== REPAIRED_HEAD
      || repeated.error || repeated.decision !== undefined || attempts.join(',') !== 'green') {
      return simWorldFailure('landing admission differs from the PR #54946 repair contract', JSON.stringify(observed));
    }
    return { ok: true };
  },
}];
