import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ladderCases, ladderScene, runLadderBatch } from './capsule-isolation-ladder.js';
import { loadFleetBatchPolicy } from '../../../worker/fleet-batch.js';
import { loadFleetPoolPolicy } from '../../../worker/fleet-pool.js';

for (const [label, shared, decision] of [
  ['shared tags and source path', { isolationTags: ['verb:make'], files: ['src/shared.ts'] }, 'L2b/path:src'],
  ['shared security', { security4: 'unknown' }, 'L3/risk:security4'],
  ['shared duration', { expectedMinutes: 31 }, 'L3/risk:long'],
  ['unknown shared tag', { isolationTags: ['unrecognized:shared'] }, 'L3/unknown:unrecognized:shared'],
] as const) test(`batch capacity honors ${label} at the real spawn door`, async () => {
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'ladder-capacity-'));
  try {
    const r = await runLadderBatch(root, [{ goal: 'Analyze the work item.', verb: 'research', isolationTags: ['size:small'] }], () => undefined, undefined, undefined, shared);
    expect(r.rows.map(row => `${row.level}/${row.tag}`)).toEqual([decision]);
    expect(r.result.plan.slots.perCapsuleMb).toBe(loadFleetPoolPolicy().bodies['in-process'].rssMb + loadFleetBatchPolicy().testPeakMb);
    if (decision.startsWith('L2')) expect(r.events).toEqual([decision]);
    else expect(r.result.envelopes[0]?.state).toBe('refused');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);

test('synthetic provider ignores an inherited brain receipt', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ladder-brain-'));
  try {
    const r = await runLadderBatch(root, [{ goal: 'Analyze the work item.', verb: 'watch',
      brainEnv: { ELANOUS_LLM_MODEL: 'proof-invalid-model', ELANOUS_LLM_PROVIDER: 'proof-invalid-provider' } }], () => undefined);
    expect(r.result.envelopes.map(e => e.state)).toEqual(['done']);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000); // source: src/ux-sim/sim-world/fleet/capsule-isolation-ladder.test.ts

test('explicit isolation floor is the workspace decision in the ledger and event', async () => {
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'ladder-floor-'));
  try {
    const r = await runLadderBatch(root, [{ goal: 'Analyze the work item.', verb: 'research', files: ['note'], isolationLevel: 'L2b' }], () => undefined);
    expect(r.rows.map(row => `${row.level}/${row.tag}`)).toEqual(['L2b/isolationLevel:L2b']);
    const ledger = readFileSync(join(root, 'state', 'capsule-workspace.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(ledger).toMatchObject([{ level: 'L2b', tag: 'isolationLevel:L2b' }]);
    expect(r.events).toEqual(['L2b/isolationLevel:L2b']);
    expect(r.result.envelopes[0]?.state).toBe('done');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);
test('source writer records and releases each snapshot including CoW', async () => {
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'ladder-cow-lease-'));
  try {
    expect(await ladderScene(root, 'source-writer')).toMatchObject({
      ok: true, counts: [0, 1, 1, 1], folders: 1, leases: 3, releases: 3,
      states: ['done', 'done', 'done'],
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000); // source: src/ux-sim/sim-world/fleet/capsule-isolation-ladder.test.ts

for (const name of ladderCases) test(`capsule ladder ${name}`, async () => {
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'ladder-'));
  try { expect(await ladderScene(root, name)).toMatchObject({ ok: true }); }
  finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);
test('capsule ladder mixed through symlinked state root', async () => {
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'ladder-link-'));
  try {
    mkdirSync(join(root, 'real'));
    symlinkSync(join(root, 'real'), join(root, 'alias'));
    expect(await ladderScene(join(root, 'alias'), 'mixed')).toMatchObject({
      ok: true, counts: [8, 4, 3, 2], folders: 2,
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);
for (const name of ['mixed', 'concurrent', 'missing-values', 'research-write', 'source-writer'] as const) test(`mutation: worktree for all makes ${name} RED`, async () => {
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'ladder-mutant-'));
  try { expect(await ladderScene(root, name, true)).toMatchObject({ ok: false }); }
  finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);

test('mutation: sending all twenty items to L3 makes the mixed proof RED', async () => {
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'ladder-all-strong-'));
  try { expect(await ladderScene(root, 'mixed', 'all-L3')).toMatchObject({ ok: false, folders: 0, counts: [0, 0, 0, 0] }); }
  finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);

import { mkdirSync, writeFileSync, symlinkSync } from 'node:fs';
import { isolationCatalog, isolationTags, resolveCapsuleIsolation } from '../../../worker/capsule-isolation.js';
import { parseGoalsText } from '../../../cli/fleet-cli.js';
test('CLI preserves risk inputs; snapshot reads refuse traversal and symlinks', async () => {
  const [goal] = parseGoalsText(JSON.stringify([{ goal: 'review', isolationTags: ['verb:research', 'repo:read'], expectedMinutes: 31, security4: 'none' }]));
  expect(resolveCapsuleIsolation(isolationTags(goal!, key => key.endsWith('long_minutes') ? 30 : undefined))).toMatchObject({ level: 'L3', tag: 'risk:long' });
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'ladder-read-'));
  try {
    const snapshot = join(root, 'snapshot'); mkdirSync(snapshot); writeFileSync(join(root, 'secret'), 'private');
    writeFileSync(join(snapshot, 'note'), 'public'); symlinkSync(join(root, 'secret'), join(snapshot, 'link'));
    const base = { definition: { name: 'proof', systemPrompt: '', tools: ['Read', 'Write', 'Bash'] } };
    const read = isolationCatalog(base, { level: 'L1', tag: 'repo:read' }, snapshot);
    expect(await read.dispatchTool!('Read', { file_path: 'note' })).toBe('public');
    for (const path of ['../secret', 'link', join(root, 'secret')])
      expect(await read.dispatchTool!('Read', { file_path: path })).toMatchObject({ code: 'workspace-tool-refused' });
    expect(isolationCatalog(base, { level: 'L0', tag: 'verb:watch' }, '').tools).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

import { runSimWorlds } from '../kernel.js';
test('ladder proof is registered in both SimKit engines', async () => {
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'ladder-pack-'));
  try {
    const result = await runSimWorlds({ worldId: 'fleet', seed: 1, engine: 'both', only: 'GOAL-CAPSULE-ISOLATION-LADDER-PROOF',
      stateRoot: root, runId: 'ladder-proof', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(s => s.verdict)).toEqual(['pass', 'pass']);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);

import { setOpsValue } from '../../../kit/ops-values/live.js';
import { isolationLedgerReader } from '../../../worker/capsule-isolation.js';
test('registered ledger values reach the parent resolver', async () => {
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'ladder-ledger-'));
  try {
    const write = await setOpsValue({ key: 'capsule-isolation.yaml#capsule.isolation.floor.verb.make', value: 3,
      by: 'OP', why: 'Synthetic isolation policy proof' }, { stateRoot: root });
    expect(write).toMatchObject({ ok: true });
    expect(resolveCapsuleIsolation(['verb:make'], isolationLedgerReader(root))).toMatchObject({ level: 'L2b', tag: 'verb:make' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('workspace ledger rows expose optional event kinds at the batch boundary', async () => {
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'ladder-row-kind-'));
  try {
    const r = await runLadderBatch(root, [{ goal: 'Analyze the work item.', verb: 'research', files: ['note'] }], () => undefined);
    expect(r.rows.every(row => row.kind === undefined || ['tool-refused', 'watch'].includes(row.kind))).toBe(true);
    expect(r.rows.every(row => row.root === null)).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
