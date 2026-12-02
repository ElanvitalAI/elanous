import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseGraphTemplateYaml } from '../self-implement/graph-yaml.js';
import {
  isAuthorizedRlaCleanupRequest,
  loadMacrophageRlaOnlyPolicy,
  parseMacrophageRlaOnlyPolicy,
  runMacrophageHeal,
  type MacrophageScrap,
} from './macrophage-heal.js';

const SUBSCRIBER_PATH = resolve(import.meta.dir, '../../graphs/release/macrophage-subscriber.yaml');

const SAMPLE_SCRAPS: readonly MacrophageScrap[] = [
  {
    id: 'orphan-wt-1',
    kind: 'orphan-worktree',
    owner: 'seat-a',
    evidence: {
      ownerRunStatus: 'done',
      ownershipVerified: true,
      mergedMainline: true,
      worktreePath: '/tmp/wt-merged-1',
    },
  },
  {
    id: 'queue-row-1',
    kind: 'merged-land-queue-row',
    evidence: {
      mergedMainline: true,
      queueRow: 'row-1',
    },
  },
];

describe('MACROPHAGE-RLA-ONLY (S4)', () => {
  test('loads declarative YAML policy and registers rla.cleanup.request in macrophage-subscriber.yaml', () => {
    const policy = loadMacrophageRlaOnlyPolicy();
    expect(Number.isInteger(policy.version)).toBe(true);
    expect(policy.allowedRequesters).toContain('rla');
    expect(policy.rlaCleanupEvent).toBe('rla.cleanup.request');
    expect(() => parseMacrophageRlaOnlyPolicy(null)).toThrow();
    expect(() => parseMacrophageRlaOnlyPolicy({ version: 1 })).toThrow();

    const parsed = parseGraphTemplateYaml(readFileSync(SUBSCRIBER_PATH, 'utf8'), SUBSCRIBER_PATH);
    expect(parsed.errors).toEqual([]);
    const healNode = parsed.template?.nodes.find((n) => n.nodeId === 'macrophage-heal');
    expect(healNode?.subscribes?.some((s) => s.event === 'rla.cleanup.request')).toBe(true);
  });

  test('blocks mutating cleanups when rlaOnly is enabled without an authorized RLA request', () => {
    const policy = loadMacrophageRlaOnlyPolicy();
    expect(isAuthorizedRlaCleanupRequest(undefined, policy)).toBe(false);
    expect(isAuthorizedRlaCleanupRequest({ requester: 'random-cron', requestId: 'req-1' }, policy)).toBe(false);
    expect(isAuthorizedRlaCleanupRequest({ requester: 'rla', requestId: '  ' }, policy)).toBe(false);

    const blocked = runMacrophageHeal({
      phase: 'idle',
      mode: 'simulation',
      now: new Date(),
      consecutiveFailureLimit: policy.version,
      inventory: SAMPLE_SCRAPS,
      rlaOnly: true,
      rlaOnlyPolicy: policy,
    });

    expect(blocked.events.every((e) => e.action === 'retain' && !e.applied)).toBe(true);
    expect(blocked.events.every((e) => e.rlaBlockedReason === 'rla-request-required')).toBe(true);
    expect(blocked.remaining).toEqual(['orphan-wt-1', 'queue-row-1']);
  });

  test('executes cleanups only when explicitly requested by RLA', () => {
    const policy = loadMacrophageRlaOnlyPolicy();
    const request = { requester: 'RLA', requestId: 'rla-req-101', reason: 'post-cut cleanup' };
    expect(isAuthorizedRlaCleanupRequest(request, policy)).toBe(true);

    const allowed = runMacrophageHeal({
      phase: 'idle',
      mode: 'simulation',
      now: new Date(),
      consecutiveFailureLimit: policy.version,
      inventory: SAMPLE_SCRAPS,
      rlaOnly: true,
      rlaRequest: request,
      rlaOnlyPolicy: policy,
    });

    expect(allowed.events.map((e) => e.action)).toEqual(['remove-resource', 'remove-queue-row']);
    expect(allowed.events.every((e) => e.applied && e.rlaRequestId === 'rla-req-101')).toBe(true);
    expect(allowed.remaining).toEqual([]);
  });
});
