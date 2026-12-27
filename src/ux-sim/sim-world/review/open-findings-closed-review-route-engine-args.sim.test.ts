import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import { selfReviewArgsFor } from '../../../llm-route/route-cli.js';
import { routedReviewInvalid } from '../../../llm-route/route-cli.js';
import { DEFAULT_ROUTE_POLICY } from '../../../llm-route/route-store.js';

test('review route arguments use the matching reviewer row rather than an engine-specific backend', () => {
  const route = { ...DEFAULT_ROUTE_POLICY.routes['agy-claude-acp']!, model: 'independent-test-model' };
  const reviewers = {
    custom: { engine: 'agy-claude-acp', acpBackend: 'independent-backend', channels: ['acp'] },
  };
  expect(selfReviewArgsFor(route, reviewers)).toEqual([
    '--acp', '--acp-backend', 'independent-backend', '--acp-model', 'independent-test-model',
  ]);
});

test('a reviewer row with a native channel keeps the route model without ACP flags', () => {
  const route = { ...DEFAULT_ROUTE_POLICY.routes['agy-claude-acp']!, model: 'independent-native-model' };
  const reviewers = {
    custom: { engine: 'agy-claude-acp', acpBackend: 'independent-backend', channels: ['native', 'acp'] },
  };
  expect(selfReviewArgsFor(route, reviewers)).toEqual(['--model', 'independent-native-model']);
});

test('OPEN-FINDINGS-CLOSED-REVIEW-ROUTE-ENGINE-ARGS runs through SimKit with two seeds', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'simkit-open-findings-review-route-'));
  try {
    const result = await runSimKit({
      ref: 'review/OPEN-FINDINGS-CLOSED-REVIEW-ROUTE-ENGINE-ARGS',
      seeds: [1, 2],
      isolate: 'inline',
      parent,
      publish: () => null,
      sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    if (result.receipt.verdict !== 'green') throw new Error(JSON.stringify(result.receipt));

    expect(result.receipt.verdict).toBe('green');
    expect(result.receipt.scenes).toEqual(['OPEN-FINDINGS-CLOSED-REVIEW-ROUTE-ENGINE-ARGS']);
    expect(result.receipt.totals).toMatchObject({ runs: 2, pass: 2, failures: 0 });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test('placement fallback refuses same-family responders outside the authorized fallback models', () => {
  const ac = DEFAULT_ROUTE_POLICY.routes['agy-claude-acp']!;
  const claudeAcp = DEFAULT_ROUTE_POLICY.routes['claude-acp']!;
  const grok = DEFAULT_ROUTE_POLICY.routes['grok']!;
  const gemini = DEFAULT_ROUTE_POLICY.routes['gemini-neon-acp']!;

  expect(
    routedReviewInvalid(ac, { reviewer: 'claude-acp', fallback: 'no eligible host', respondedModel: claudeAcp.model }, []),
  ).toStartWith('responded-model-mismatch');
  expect(
    routedReviewInvalid(ac, { reviewer: 'grok', fallback: 'no eligible host', respondedModel: ac.model }, [grok.model]),
  ).toStartWith('responded-model-mismatch');
  expect(
    routedReviewInvalid(ac, { reviewer: 'gemini-acp', fallback: 'no eligible host' }, [gemini.model]),
  ).toStartWith('responded-model-unknown');
  expect(
    routedReviewInvalid(ac, { reviewer: 'gemini-acp', fallback: 'no eligible host', respondedModel: 'default' }, [gemini.model]),
  ).toStartWith('responded-model-unknown');
  expect(
    routedReviewInvalid(ac, { reviewer: 'gemini-acp', fallback: 'no eligible host', respondedModel: gemini.model }, [gemini.model]),
  ).toBeNull();
});
