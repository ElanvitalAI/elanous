import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ladderCases, ladderScene } from './capsule-isolation-ladder.js';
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
for (const name of ['mixed', 'concurrent', 'missing-values'] as const) test(`mutation: worktree for all makes ${name} RED`, async () => {
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'ladder-mutant-'));
  try { expect(await ladderScene(root, name, true)).toMatchObject({ ok: false }); }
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
    const result = await runSimWorlds({ worldId: 'fleet', seed: 1, engine: 'both', only: 'GOAL-CAPSULE-ISOLATION-LADDER-V2-PROOF',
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
