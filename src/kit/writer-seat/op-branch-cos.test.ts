// OP-ELAN T3 (12-09): a case on an OP-authored branch goes to OP's role address COS (the OP organ's captain), never the retiring
// eln OP tab — #43719's needs-finisher case (owner OP by branch) sat two days in the OP inbox. The last escalation step is the
// Director channel (CLAUDE-OP). Reads the live policy (graphs/loop-agents/land-steward/policies.yaml).
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { landPolicyPath } from '../../land-graph/lane-order.js';
import { resolveWriterSeat } from './index.js';
import { liveWriterRules } from './live.js';

test('an OP/ branch case goes to COS (the role address), never the OP tab', () => {
  const pick = resolveWriterSeat({ pr: { body: '', headRef: 'OP/op-elan-bottleneck-doctor-1207' } }, liveWriterRules());
  expect([pick.seat, pick.basis]).toEqual(['COS', 'branch']);
});

test('the escalation ladder ends at the Director channel, not the OP tab', () => {
  const doc = parse(readFileSync(landPolicyPath(), 'utf8')) as { incident: { eln_op: string } };
  expect(doc.incident.eln_op).toBe('CLAUDE-OP');
});
