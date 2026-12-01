// BUS-ROLE-SUBSCRIPTION (0.4.2 P1) unit + all 5 mandatory failure-path tests:
//   - role_subscription: MK receives doc events only, never non-doc events
//   - digest_limit: oversized digest strictly bounded by graphs/policies/context-bus.yaml
//   - overdue_promise: audit loop creates exactly 1 owner card per overdue commitment
//   - Failure path 1: subscription config read failure -> error explicitly recorded
//   - Failure path 2: owner card write failure -> writeFailures recorded, 0 cards created
//   - Failure path 3: concurrent overdue detection -> exactly 1 owner card
//   - Failure path 4: audit loop restart -> card count stays 1 (no duplicates)
//   - Failure path 5: empty events + oversized digest -> 0 received / digest <= YAML maxChars
import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { busPost, readBus } from './bus.js';
import {
  auditOverdueCommitments,
  buildRoleBusDigest,
  listOverdueCommitmentCards,
  overdueAuditLedgerPath,
  overdueCardsDir,
} from './role-subscription.js';
import { loadBusDigestPolicy } from './seat-turn.js';

const roots: string[] = [];
const mkRoot = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'bus-role-sub-'));
  roots.push(dir);
  return dir;
};
const canDenyWrite = typeof process.getuid !== 'function' || process.getuid() !== 0;

afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('BUS-ROLE-SUBSCRIPTION (role_subscription · digest_limit · overdue_promise)', () => {
  test('role_subscription: MK receives only doc events and excludes non-doc events', () => {
    const root = mkRoot();
    const t0 = Date.parse('2026-12-01T00:00:00.000Z');
    busPost(root, { type: 'decision', from: 'OP', body: 'publish release notes', refs: ['topic:docs', 'cell:DOCS-042'] }, { space: 'HQ', now: t0 });
    busPost(root, { type: 'handoff', from: 'OP', body: 'update homepage hero', refs: ['path:website/index.html'] }, { space: 'HQ', now: t0 + 1_000 });
    busPost(root, { type: 'decision', from: 'TC', body: 'refactor kernel lock', refs: ['topic:engineering', 'path:src/els/core.ts'] }, { space: 'HQ', now: t0 + 2_000 });
    busPost(root, { type: 'status', from: 'RES', body: 'host slot rebalance', refs: ['topic:infra', 'cell:RES-POOL-1'] }, { space: 'HQ', now: t0 + 3_000 });

    const items = readBus(root, 'HQ');
    const mk = buildRoleBusDigest({ seat: 'MK', items, isOwnSpace: false });
    expect(mk.ok).toBe(true);
    expect(mk.received).toHaveLength(2);
    expect(mk.filteredOut).toHaveLength(2);
    expect(mk.received.every((i) => i.body.includes('release notes') || i.body.includes('homepage'))).toBe(true);
    expect(mk.digestChars <= mk.maxChars).toBe(true);
  });

  test('digest_limit & failure path 5: empty events yield empty digest; oversized batch stays within context-bus.yaml cap', () => {
    const policy = loadBusDigestPolicy();
    const emptyRes = buildRoleBusDigest({ seat: 'MK', items: [], isOwnSpace: false });
    expect(emptyRes.ok).toBe(true);
    expect(emptyRes.received).toEqual([]);
    expect(emptyRes.digestChars).toBe(0);

    const root = mkRoot();
    const t0 = Date.parse('2026-12-01T01:00:00.000Z');
    for (let i = 0; i < 30; i++) {
      busPost(
        root,
        {
          type: 'decision',
          from: 'OP',
          body: `doc update #${i}: ${'documentation-detail '.repeat(12)}`,
          refs: ['topic:docs'],
        },
        { space: 'HQ', now: t0 + i * 1_000 },
      );
    }
    const items = readBus(root, 'HQ');
    const res = buildRoleBusDigest({ seat: 'MK', items, isOwnSpace: false });
    expect(res.ok).toBe(true);
    expect(res.maxChars).toBe(policy.otherMaxChars);
    expect(res.truncated).toBe(true);
    expect(res.digestChars <= policy.otherMaxChars).toBe(true);
    expect(res.digestText).toContain('omitted)');
  });

  test('overdue_promise & failure paths 3 & 4: concurrent detection and audit restart yield exactly 1 owner card', async () => {
    const root = mkRoot();
    const t0 = Date.parse('2026-12-01T02:00:00.000Z');
    const posted = busPost(
      root,
      {
        type: 'commitment',
        from: 'MK',
        owner: 'MK',
        due: '2026-12-01T01:00:00.000Z',
        doneWhen: 'release notes published',
        body: 'publish 0.4.2 release notes',
        refs: ['topic:docs'],
      },
      { space: 'HQ', now: t0 - 3_600_000 },
    );
    expect(posted.kind).toBe('posted');

    // Failure path 3: concurrent overdue detections -> exactly 1 owner card created.
    const [a, b] = await Promise.all([
      Promise.resolve().then(() => auditOverdueCommitments({ stateRoot: root, space: 'HQ', nowMs: t0 })),
      Promise.resolve().then(() => auditOverdueCommitments({ stateRoot: root, space: 'HQ', nowMs: t0 })),
    ]);
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);
    expect(a.createdCards.length + b.createdCards.length).toBe(1);
    expect(listOverdueCommitmentCards(root)).toHaveLength(1);
    expect(listOverdueCommitmentCards(root)[0]?.owner).toBe('MK');

    // Failure path 4: audit loop restarts -> persisted card recognized, card count remains 1.
    const afterRestart = auditOverdueCommitments({ stateRoot: root, space: 'HQ', nowMs: t0 + 600_000 });
    expect(afterRestart.ok).toBe(true);
    expect(afterRestart.createdCards).toHaveLength(0);
    expect(afterRestart.existingCards).toHaveLength(1);
    expect(afterRestart.totalCardsOnDisk).toBe(1);
  });

  test('failure path 1: unreadable subscription config is explicitly recorded and fails closed', () => {
    const root = mkRoot();
    busPost(root, { type: 'decision', from: 'OP', body: 'doc note', refs: ['topic:docs'] }, { space: 'HQ' });
    const items = readBus(root, 'HQ');
    const res = buildRoleBusDigest({
      seat: 'MK',
      items,
      seatRolesPath: join(root, 'missing-seat-roles.yaml'),
    });
    expect(res.ok).toBe(false);
    expect(res.received).toEqual([]);
    expect(res.error).toContain('role subscription config read failed');
  });

  test('failure path 2: owner card write failure is recorded in result & audit ledger without counting a created card', () => {
    const root = mkRoot();
    const t0 = Date.parse('2026-12-01T03:00:00.000Z');
    busPost(
      root,
      {
        type: 'commitment',
        from: 'MK',
        owner: 'MK',
        due: '2026-12-01T02:00:00.000Z',
        doneWhen: 'notes live',
        body: 'overdue doc promise',
        refs: ['topic:docs'],
      },
      { space: 'HQ', now: t0 - 3_600_000 },
    );

    const injected = auditOverdueCommitments({
      stateRoot: root,
      space: 'HQ',
      nowMs: t0,
      writeCard: () => {
        throw new Error('EACCES: injected owner card write failure');
      },
    });
    expect(injected.ok).toBe(false);
    expect(injected.createdCards).toHaveLength(0);
    expect(injected.writeFailures).toHaveLength(1);
    expect(injected.writeFailures[0]?.error).toContain('injected owner card write failure');
    expect(listOverdueCommitmentCards(root)).toHaveLength(0);
    expect(readFileSync(overdueAuditLedgerPath(root), 'utf8')).toContain('"kind":"card-write-failure"');

    if (canDenyWrite) {
      const roDir = overdueCardsDir(root);
      mkdirSync(roDir, { recursive: true });
      chmodSync(roDir, 0o555);
      try {
        const fsFail = auditOverdueCommitments({ stateRoot: root, space: 'HQ', nowMs: t0 });
        expect(fsFail.ok).toBe(false);
        expect(fsFail.writeFailures).toHaveLength(1);
      } finally {
        chmodSync(roDir, 0o755);
      }
    }
  });
});
