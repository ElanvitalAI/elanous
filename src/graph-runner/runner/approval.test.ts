import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GraphNodeSpec } from '../../self-implement/graph-yaml.js';
import type { GraphRunState } from '../runner-types.js';
import {
  approvalDecisionPath,
  approvedInputBinding,
  decideGraphApprovalWithReader,
  graphInputAtPath,
  hitlChoiceDecision,
  pendingHitlChoices,
} from './approval.js';

describe('RUNNER-SPLIT-APPROVAL (src/graph-runner/runner/approval.ts)', () => {
  test('hitlChoiceDecision and pendingHitlChoices preserve 2-option vs 3+-option rules', () => {
    expect(hitlChoiceDecision({ default: true })).toBe('rejected');
    expect(hitlChoiceDecision({ default: false })).toBe('approved');
    expect(hitlChoiceDecision({})).toBe('approved');

    const twoOpt = {
      nodeId: 'confirm',
      kind: 'hitl',
      recipe: 'approval:go',
      hitl: { options: [{ key: 'y', exit: 'approved' }, { key: 'n', exit: 'rejected', default: true }] },
    } as unknown as GraphNodeSpec;
    expect(pendingHitlChoices(twoOpt)).toEqual({});

    const threeOpt = {
      nodeId: 'choose',
      kind: 'hitl',
      recipe: 'approval:choose',
      hitl: {
        options: [
          { key: 'a', exit: 'opt-a' },
          { key: 'b', exit: 'opt-b' },
          { key: 'cancel', exit: 'rejected', default: true },
        ],
      },
    } as unknown as GraphNodeSpec;
    expect(pendingHitlChoices(threeOpt).choices?.map((c) => c.key)).toEqual(['a', 'b', 'cancel']);
  });

  test('graphInputAtPath resolves nested dot paths and approvedInputBinding validates cmd binding shape', () => {
    expect(graphInputAtPath({ a: { b: 'ok' } }, 'a.b')).toEqual({ found: true, value: 'ok' });
    expect(graphInputAtPath({ a: {} }, 'a.missing')).toEqual({ found: false });

    const validAgeMs = 60_000; // 출처: unit test fixture
    const validNode = {
      nodeId: 'deploy',
      kind: 'agent',
      recipe: 'cmd:deploy',
      input: { approvedInput: { nodeId: 'gate-hitl', inputPath: 'target.env', maxAgeMs: validAgeMs } },
    } as unknown as GraphNodeSpec;
    expect(approvedInputBinding(validNode)).toEqual({ nodeId: 'gate-hitl', inputPath: 'target.env', maxAgeMs: validAgeMs });
  });

  test('decideGraphApprovalWithReader records an atomic decision claim and rejects duplicate claims', () => {
    const root = mkdtempSync(join(tmpdir(), 'runner-split-approval-'));
    try {
      const input = { target: 'prod' };
      const inputSha256 = createHash('sha256').update(JSON.stringify(input)).digest('hex');
      const statePath = join(root, 'run-1.json');
      const makePendingState = (): GraphRunState => ({
        graphId: 'demo',
        runId: 'run-1',
        status: 'awaiting-approval',
        path: ['approve'],
        nodes: [],
        executed: 0,
        dryRun: false,
        input,
        statePath,
        pending: { nodeId: 'approve', message: 'proceed?', since: '2026-12-02T00:00:00.000Z', inputSha256 },
      });

      expect(approvalDecisionPath(makePendingState())).toBe(`${statePath}.1.decision.json`);

      const decided = decideGraphApprovalWithReader(
        () => makePendingState(),
        'demo',
        'run-1',
        'approved',
        'OP',
        root,
      );
      expect(decided.pending?.decision).toBe('approved');
      expect(decided.pending?.decidedBy).toBe('OP');

      expect(() =>
        decideGraphApprovalWithReader(() => makePendingState(), 'demo', 'run-1', 'approved', 'OP', root),
      ).toThrow(/not awaiting an undecided approval/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
