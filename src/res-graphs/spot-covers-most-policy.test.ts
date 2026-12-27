import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { parseSpotPolicy } from './spot-workers.js';
import { loadReviewPlacementPolicy } from '../agent-substrate/review-placement.js';
import { spotWorkReviewRows } from './spot-work-review.js';

const spotText = () => readFileSync('graphs/policies/guardian-spot-workers.yaml', 'utf8');

test('guardian policy requires justification and grants review only through relay admission', () => {
  const text = spotText();
  const raw = parse(text);
  expect(raw.on_demand_requires_justification).toBe(true);
  expect(raw.onboard.relay_review_role).toBe('review');
  const policy = parseSpotPolicy(text);
  expect(policy.onboard.relayReviewRole).toBe('review');
  expect(policy.onboard.registerRoles).not.toContain('review');
  expect(() => parseSpotPolicy(text.replace('on_demand_requires_justification: true', 'on_demand_requires_justification: false'))).toThrow('on_demand_requires_justification must be true');
});

test('review policy routes supported reviewer identities through spot relay, never grok', () => {
  const raw = parse(readFileSync('graphs/policies/review-host-caps.yaml', 'utf8'));
  expect(raw.placement.relay.route_purposes).toContain('review');
  // Source: #57092 — relay review capacity is the reviewed policy default.
  expect(raw.placement.relay.cap).toBeGreaterThanOrEqual(2);
  expect(raw.placement.relay.backends).toEqual({ 'claude-acp': 'claude', 'gemini-acp': 'agy', terra: 'codex' });
  expect(raw.placement.relay.backends.grok).toBeUndefined();
  const relay = loadReviewPlacementPolicy().relay!;
  // Source: #57092 — the loaded relay policy keeps the reviewed capacity floor.
  expect(relay.cap).toBeGreaterThanOrEqual(2);
  expect(relay.routePurposes).toContain('review');
});

test('daily work review keeps absent event sources unknown', () => {
  const rows = spotWorkReviewRows({
    at: '2026-12-14T00:00:00.000Z', day: '2026-12-14', by: 'test',
    hosts: new Map(), fixedOnly: [],
  });
  expect(rows.every(row => row.counts === null && row.spotCapablePercent === null)).toBe(true);
});
