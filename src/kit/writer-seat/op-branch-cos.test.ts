// OP-ELAN T3 (12-09): a case on an OP-authored branch goes to a role address, never the retiring
// eln OP tab — #43719's needs-finisher case (owner OP by branch) sat two days in the OP inbox. The last escalation step is the
// Director channel. MAIL-READER-REGISTRY-ONE (#45651): the rung must be an address a body reads — CLAUDE-OP had no reader, so the
// rung is now the registry-checked address. Reads the live policy (graphs/loop-agents/land-steward/policies.yaml).
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { landPolicyPath } from '../../land-graph/lane-order.js';
import { readReaderRegistry, readsMail } from '../mail-door/readers.js';
import { resolveWriterSeat } from './index.js';
import { liveWriterRules } from './live.js';

// PR-FIX-MAIL-REACHES-REPAIR (12-23): COS keeps tables; 960 of its 4,029 mails of a day were these and none became a repair.
test('an OP/ branch case goes to the owner of repairs, never the OP tab', () => {
  const pick = resolveWriterSeat({ pr: { body: '', headRef: 'OP/op-elan-bottleneck-doctor-1207' } }, liveWriterRules());
  expect([pick.seat, pick.basis]).toEqual(['RUN-DOCTOR', 'branch']);
});

test('the escalation ladder ends at an address a body reads (reader registry), never a reader-less box', () => {
  const doc = parse(readFileSync(landPolicyPath(), 'utf8')) as { incident: { eln_op: string } };
  const reg = readReaderRegistry();
  expect(readsMail(reg, doc.incident.eln_op)).toBe(true);
  expect(readsMail(reg, 'CLAUDE-OP')).toBe(false);
});
