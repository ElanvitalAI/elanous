import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { kindTagCases, kindTagScene, namedBriefScene, reviewCellScene, shareOrderScene } from './subagent-kind-tags.js';
import { runSimWorlds } from '../kernel.js';

const inRoot = async (run: (root: string) => Promise<void>) => {
  const root = mkdtempSync(join(tmpdir(), 'kind-tags-'));
  try { await run(root); } finally { rmSync(root, { recursive: true, force: true }); }
};
for (const name of kindTagCases) test(`untagged board goals ${name}`, () => inRoot(async root => {
  expect(await kindTagScene(root, name)).toMatchObject({ ok: true });
}), 60_000);
test('subagents take their share in board order', () => inRoot(async root => {
  expect(await shareOrderScene(root)).toMatchObject({ ok: true });
}), 120_000);
test('only a goal that names its files and its test becomes subagent code work', () => inRoot(async root => {
  expect(await namedBriefScene(root)).toMatchObject({ ok: true });
}));
test('a cell named REVIEW- gets a body that can write', () => inRoot(async root => {
  expect(await reviewCellScene(root)).toMatchObject({ ok: true });
}));
test('the proof is registered in both SimKit engines', () => inRoot(async root => {
  const result = await runSimWorlds({ worldId: 'fleet', seed: 1, engine: 'both', only: 'GOAL-SUBAGENT-CAPSULE-KIND-TAGS-PROOF',
    stateRoot: root, runId: 'kind-tags', expectBaseFile: null, isolate: 'inline' });
  expect(result.scenarios.map(s => s.verdict)).toEqual(['pass', 'pass']);
}), 60_000);
