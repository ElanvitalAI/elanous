import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runBodyWrap, type WrapStep } from '../../../worker/body-wrap.js';
import type { SimWorldScenarioContext } from '../types.js';
import { setup, simWorldScenarios } from './BODY-WRAP-EVIDENCE-RECOVERED.js';
import { simWorldScenarios as boardLaunchScenarios } from './fleet-conductor-board-launch.js';
import { simWorldScenarios as yieldScenarios } from './fleet-yield-capacity-mix.js';
import { nodeCards, nodeCheckpoint, nodePlace, readLedger, runConductorNode } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadSpotCheckpointPolicy, spotCheckpointPolicyPath } from '../../../worker/spot-checkpoint.js';

async function withWorld(run: (root: string) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'evidence-regression-'));
  try { await run(root); } finally { rmSync(root, { recursive: true, force: true }); }
}

test('direct nodePlace does not use a seat when evidence cannot be found', () => withWorld(async root => {
  const w = setup(root, 'SIM-DIRECT-NONE', { found: null });
  await nodePlace(w.d);
  expect(w.launched.length).toBe(0);
  expect(Object.keys(JSON.parse(readFileSync(join(w.dir, 'ledger.json'), 'utf8')).batches)).toHaveLength(0);
  await runConductorNode('place', w.d);
  expect(w.searched()).toBe(1);
  expect(w.launched.length).toBe(0);
}));

test('checkpoint placement does not use a seat without evidence', () => withWorld(async root => {
  const id = 'SIM-CHECKPOINT-NONE';
  const w = setup(root, id, { found: null });
  const ledgerPath = join(w.dir, 'ledger.json');
  const ledger = JSON.parse(readFileSync(ledgerPath, 'utf8'));
  ledger.goals[id].why = 'infra_interrupted';
  writeFileSync(ledgerPath, JSON.stringify(ledger));
  const d = { ...w.d, checkpoint: loadSpotCheckpointPolicy(spotCheckpointPolicyPath(join(import.meta.dir, '../../../..'))),
    ports: { ...w.d.ports, fetchCheckpoints: () => ({ ok: true as const, refs: [] }) } };
  nodeCheckpoint(d, undefined, true);
  expect(w.events().some(e => e.kind === 'place-tick')).toBe(true);
  expect(w.launched.length).toBe(0);
  expect(Object.keys(JSON.parse(readFileSync(ledgerPath, 'utf8')).batches)).toHaveLength(0);
  await runConductorNode('place', w.d);
  expect(w.searched()).toBe(1);
  expect(w.launched.length).toBe(0);
}));

test('existing free-form task text remains placeable without a search', () => withWorld(async root => {
  const w = setup(root, 'SIM-FREEFORM', { found: null });
  const path = join(w.dir, 'ledger.json');
  const ledger = JSON.parse(readFileSync(path, 'utf8'));
  ledger.goals['SIM-FREEFORM'].goal = 'g SIM-FREEFORM';
  writeFileSync(path, JSON.stringify(ledger));
  await runConductorNode('place', w.d);
  expect(w.searched()).toBe(0);
  expect(w.launched.length).toBe(1);
}));

for (const scene of [boardLaunchScenarios[0]!, yieldScenarios[0]!]) {
  test(`preserves ${scene.id}`, () => withWorld(async root => {
    const events: Array<{ ok: boolean; reason: string }> = [];
    const ctx = { universeRoot: root, recorder: { step() {}, event(_kind: string, value: unknown) { events.push(value as { ok: boolean; reason: string }); } } } as unknown as SimWorldScenarioContext;
    const result = await scene.run(ctx);
    expect(events.filter(event => !event.ok).map(event => event.reason)).toEqual([]);
    expect(result.ok).toBe(true);
  }));
}

test('missing failure details are recovered by one search and placed', () => withWorld(async root => {
  const w = setup(root, 'FU-RECOVERY-INC-1', { found: { notes: ['Test src/check.test.ts failed: expected 1, received 0'] } });
  w.d.ports.failureFacts = () => new Map([['INC-1', { status: 'open', line: '', evidence: '{"state":"failed"}' }]]);
  await runConductorNode('place', w.d);
  expect(w.searched()).toBe(1);
  expect(w.launched.length).toBe(1);
  expect(w.launched[0]!.goal).toContain('Test src/check.test.ts failed: expected 1, received 0');
}));

test('missing failure details recovered as files are placed after one search', () => withWorld(async root => {
  const w = setup(root, 'FU-RECOVERY-INC-FILES', { found: { files: ['src/check.test.ts'] } });
  w.d.ports.failureFacts = () => new Map([['INC-FILES', { status: 'open', line: '', evidence: '{"state":"failed"}' }]]);
  await runConductorNode('place', w.d);
  expect(w.searched()).toBe(1);
  expect(w.launched.length).toBe(1);
  expect(w.launched[0]!.files).toEqual(['src/check.test.ts']);
}));

for (const prefix of ['FU-RECOVERY-', 'FU-MAIN-', 'FAIL-STRUCT-']) {
  test(`${prefix} accepts recovered notes without files`, () => withWorld(async root => {
    const w = setup(root, `${prefix}INC-2`, { found: { notes: ['Test src/check.test.ts failed: expected 1, received 0'] } });
    await runConductorNode('place', w.d);
    expect(w.searched()).toBe(1);
    expect(w.launched.length).toBe(1);
    expect(w.launched[0]!.goal).toContain('Test src/check.test.ts failed: expected 1, received 0');
  }));
}

for (const scene of simWorldScenarios) {
  test(scene.id, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'body-wrap-evidence-'));
    try {
      expect(await scene.run({ universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  }, 30_000);
}

test('runBodyWrap evidence: returns before place when search finds nothing, and proceeds to place when found', async () => {
  const seenNone: WrapStep[] = [];
  const none = await runBodyWrap({
    acts: ['evidence'],
    record: () => {},
    step: async name => {
      seenNone.push(name);
      return name === 'pick' ? 'evidence missing' : null;
    },
    repair: async () => 'no evidence found',
  });
  expect(none.ok).toBe(false);
  expect(none.repairs).toBe(1);
  expect(seenNone).toEqual(['pick']);

  let attached = false;
  const seenFound: WrapStep[] = [];
  const found = await runBodyWrap({
    acts: ['evidence'],
    record: () => {},
    step: async name => {
      seenFound.push(name);
      return name === 'pick' && !attached ? 'evidence missing' : null;
    },
    repair: async () => {
      attached = true;
      return null;
    },
  });
  expect(found.ok).toBe(true);
  expect(found.repairs).toBe(1);
  expect(seenFound).toEqual(['pick', 'pick', 'place', 'prepare', 'author', 'start', 'work', 'check', 'commit', 'push', 'pr']);
}, 30_000);

test('no-detail and no-evidence goal reaches card and releases instead of staying verified', () => withWorld(async root => {
  const id = 'FU-RECOVERY-NO-DETAIL-NO-EVIDENCE';
  const w = setup(root, id, { found: null });
  w.d.ports.failureFacts = () => new Map([['NO-DETAIL-NO-EVIDENCE', { status: 'open', line: '', evidence: '{"state":"failed"}' }]]);
  await runConductorNode('place', w.d);
  expect(w.searched()).toBe(1);
  expect(w.launched.length).toBe(0);
  const goal = readLedger(w.d).goals[id]!;
  expect(goal.status).toBe('card');
  nodeCards(w.d);
  expect(readLedger(w.d).goals[id]!.status).toBe('carded');
}));

test('recovery goal retains failure evidence under prefix-stripped key when facts.detail is false', () => withWorld(async root => {
  const id = 'FU-RECOVERY-STRIPPED-KEY';
  const w = setup(root, id, {});
  delete (w.d.ports as { findEvidence?: unknown }).findEvidence;
  w.d.ports.failureFacts = () => new Map([
    ['LINKED-NO-DETAIL', { status: 'open', line: 'Body hand-tab: stalled', evidence: '{"state":"stalled"}', goalId: id }],
    ['STRIPPED-KEY', { status: 'open', line: 'Test src/check.test.ts failed', evidence: '{"error":"EPIPE"}', ref: 'batch:1' }],
  ]);
  await runConductorNode('place', w.d);
  expect(w.launched.length).toBe(1);
  expect(w.launched[0]!.goal).toContain('Test src/check.test.ts failed');
  expect(w.launched[0]!.goal).toContain('EPIPE');
}));

test('recovery goal reads prefix-stripped failure evidence when findEvidence is available', () => withWorld(async root => {
  const id = 'FU-RECOVERY-STRIPPED-KEY-WITH-SEARCH';
  const w = setup(root, id, {});
  w.d.ports.failureFacts = () => new Map([
    ['LINKED-NO-DETAIL', { status: 'open', line: 'Body hand-tab: stalled', evidence: '{"state":"stalled"}', goalId: id }],
    ['STRIPPED-KEY-WITH-SEARCH', { status: 'open', line: 'Test src/check.test.ts failed', evidence: '{"error":"EPIPE"}', ref: 'batch:1' }],
  ]);
  await runConductorNode('place', w.d);
  expect(w.searched()).toBe(1);
  expect(w.launched.length).toBe(1);
  expect(w.launched[0]!.goal).toContain('Test src/check.test.ts failed');
  expect(w.launched[0]!.goal).toContain('EPIPE');
}));
