import { afterEach, expect, test } from 'bun:test';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { oldFormText } from '../../../graph-v2/graph-document.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { proofAsks, proofOnly, type ProofFacts } from '../../../land-graph/train/proof-only.js';
import { landOwned } from '../../../land-graph/train/system-share.js';
import { runSimWorldPackInProcess } from '../kernel.js';
import { runWeeklyLessonTest, simWorldScenarios } from './elan-ask-run-b616cbcb-80bb-4023-9532-fe6925869d64-6-rest-e1.js';

test.skipIf(process.platform === 'win32')('weekly subprocess requires exact passing counts and a successful exit', () => {
  const root = mkdtempSync(join(tmpdir(), 'e1-fake-bun-'));
  const previousPath = process.env.PATH;
  const previousOutput = process.env.E1_FAKE_OUTPUT;
  const previousStatus = process.env.E1_FAKE_STATUS;
  try {
    const executable = join(root, 'bun');
    writeFileSync(executable, '#!/bin/sh\nprintf "%s\\n" "$E1_FAKE_OUTPUT" >&2\nexit "$E1_FAKE_STATUS"\n');
    chmodSync(executable, 0o755);
    process.env.PATH = `${root}:${previousPath ?? ''}`;
    process.env.E1_FAKE_STATUS = '0';
    process.env.E1_FAKE_OUTPUT = '15 pass\n10 fail';
    expect(runWeeklyLessonTest('unused', root).ok).toBe(false);
    process.env.E1_FAKE_OUTPUT = '';
    expect(runWeeklyLessonTest('unused', root).ok).toBe(false);
    process.env.E1_FAKE_OUTPUT = ' 5 pass\n 0 fail';
    expect(runWeeklyLessonTest('unused', root).ok).toBe(true);
    process.env.E1_FAKE_STATUS = '1';
    expect(runWeeklyLessonTest('unused', root).ok).toBe(false);
  } finally {
    if (previousPath === undefined) delete process.env.PATH; else process.env.PATH = previousPath;
    if (previousOutput === undefined) delete process.env.E1_FAKE_OUTPUT; else process.env.E1_FAKE_OUTPUT = previousOutput;
    if (previousStatus === undefined) delete process.env.E1_FAKE_STATUS; else process.env.E1_FAKE_STATUS = previousStatus;
    rmSync(root, { recursive: true, force: true });
  }
});

test.skipIf(process.platform === 'win32')('the scenario rejects malformed repository-graph test counts', async () => {
  const root = mkdtempSync(join(tmpdir(), 'e1-repo-counts-'));
  const previousPath = process.env.PATH;
  try {
    writeFileSync(join(root, 'bun'), `#!/bin/sh\nif [ "$1" != test ]; then exec '${process.execPath}' "$@"; fi\ncase "$ELANOUS_STATE_DIR" in\n  *state-old) printf "5 pass\\n0 fail\\n" ;;\n  *) printf "5 pass 0 fail\\n" ;;\nesac\n`);
    chmodSync(join(root, 'bun'), 0o755);
    process.env.PATH = `${root}:${previousPath ?? ''}`;
    const result = await simWorldScenarios[0]!.run({ universeRoot: root, recorder: { event: () => {} } } as never);
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).toContain('weekly-lesson.test.ts failed on repo graphs');
  } finally {
    if (previousPath === undefined) delete process.env.PATH; else process.env.PATH = previousPath;
    rmSync(root, { recursive: true, force: true });
  }
}, 300_000);

test.skipIf(process.platform === 'win32')('weekly subprocess rejects contradictory passing and failing summaries', () => {
  const root = mkdtempSync(join(tmpdir(), 'e1-contradictory-'));
  const previousPath = process.env.PATH;
  try {
    writeFileSync(join(root, 'bun'), '#!/bin/sh\nprintf "5 pass\\n0 fail\\n15 pass\\n10 fail\\n"\n');
    chmodSync(join(root, 'bun'), 0o755);
    process.env.PATH = `${root}:${previousPath ?? ''}`;
    expect(runWeeklyLessonTest('unused', root).ok).toBe(false);
  } finally {
    if (previousPath === undefined) delete process.env.PATH; else process.env.PATH = previousPath;
    rmSync(root, { recursive: true, force: true });
  }
});

test.skipIf(process.platform === 'win32')('legacy subprocess uses an isolated temporary directory', async () => {
  const root = mkdtempSync(join(tmpdir(), 'e1-old-tmp-'));
  const previousPath = process.env.PATH;
  try {
    writeFileSync(join(root, 'bun'), `#!/bin/sh\nif [ "$1" != test ]; then exec '${process.execPath}' "$@"; fi\ncase "$ELANOUS_STATE_DIR" in\n  *state-old) [ "$TMPDIR" = "${root}/tmp-old" ] || exit 1 ;;\nesac\nprintf '5 pass\\n0 fail\\n'\n`);
    chmodSync(join(root, 'bun'), 0o755);
    process.env.PATH = `${root}:${previousPath ?? ''}`;
    const events: string[] = [];
    await simWorldScenarios[0]!.run({ universeRoot: root, recorder: { event: (name: string) => events.push(name) } } as never);
    expect(events).toContain('synthetic-old-tick');
  } finally {
    if (previousPath === undefined) delete process.env.PATH; else process.env.PATH = previousPath;
    rmSync(root, { recursive: true, force: true });
  }
}, 300_000);

const initialCwd = process.cwd();
afterEach(() => { process.chdir(initialCwd); });

test('PR #57318 graph proof keeps old-form and Weave weekly-lesson behavior and clears proof-only', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-57318-'));
  try {
    const result = await runSimWorldPackInProcess({
      world: 'graph',
      packRoot: 'src/ux-sim/worlds',
      only: 'ELAN-ASK-RUN-B616CBCB-80BB-4023-9532-FE6925869D64-6-REST-E1',
      seed: 1,
      engine: 'both',
      expectFile: 'src/ux-sim/worlds/expect/graph/elan-ask-run-b616cbcb-80bb-4023-9532-fe6925869d64-6-rest-e1.json',
      expectBaseFile: null,
      runDir: root,
    });
    expect(result.rows.every((row) => row.verdict === 'pass'), JSON.stringify(result.rows)).toBe(true);
    expect(result.rows.map((row) => [row.engine, row.expected, row.actual, row.verdict])).toEqual([
      ['legacy', 'green', 'pass', 'pass'],
      ['graph', 'green', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 300_000);

test('the registered E1 scenario runs with both repository graphs in old form', async () => {
  const repo = resolve('.');
  const root = mkdtempSync(join(tmpdir(), 'e1-old-repository-'));
  const demo = join(root, 'graphs', 'demo', 'persona-teacher');
  try {
    mkdirSync(demo, { recursive: true });
    for (const name of ['src', 'scripts', 'node_modules', 'package.json']) {
      symlinkSync(join(repo, name), join(root, name));
    }
    symlinkSync(join(repo, 'graphs', 'policies'), join(root, 'graphs', 'policies'));
    for (const name of ['weekly-lesson.yaml', 'lesson-pack.yaml']) {
      const source = join(repo, 'graphs', 'demo', 'persona-teacher', name);
      writeFileSync(join(demo, name), oldFormText(readFileSync(source, 'utf8'), source));
    }
    for (const name of ['recipes.yaml', 'weekly-lesson.test.ts']) {
      copyFileSync(join(repo, 'graphs', 'demo', 'persona-teacher', name), join(demo, name));
    }
    process.chdir(root);
    const result = await runSimWorldPackInProcess({
      world: 'graph',
      packRoot: join(repo, 'src/ux-sim/worlds'),
      only: 'ELAN-ASK-RUN-B616CBCB-80BB-4023-9532-FE6925869D64-6-REST-E1',
      seed: 1,
      engine: 'both',
      expectFile: join(repo, 'src/ux-sim/worlds/expect/graph/elan-ask-run-b616cbcb-80bb-4023-9532-fe6925869d64-6-rest-e1.json'),
      expectBaseFile: null,
      runDir: join(root, 'runs'),
    });
    expect(result.rows.map((row) => [row.engine, row.expected, row.actual, row.verdict])).toEqual([
      ['legacy', 'green', 'pass', 'pass'],
      ['graph', 'green', 'pass', 'pass'],
    ]);
  } finally {
    process.chdir(repo);
    rmSync(root, { recursive: true, force: true });
  }
}, 300_000);

test('PR #57318 legacy graph replacements keep weekly-lesson.test.ts runnable', () => {
  const demoDir = resolve('graphs/demo/persona-teacher');
  const oldDir = mkdtempSync(join(resolve('graphs/demo'), 'persona-teacher-e1-regression-'));
  try {
    const weeklyPath = join(demoDir, 'weekly-lesson.yaml');
    const packPath = join(demoDir, 'lesson-pack.yaml');
    const legacyWeekly = oldFormText(readFileSync(weeklyPath, 'utf8'), weeklyPath);
    const legacyPack = oldFormText(readFileSync(packPath, 'utf8'), packPath);
    writeFileSync(join(oldDir, 'weekly-lesson.yaml'), legacyWeekly);
    writeFileSync(join(oldDir, 'lesson-pack.yaml'), legacyPack);
    copyFileSync(join(demoDir, 'recipes.yaml'), join(oldDir, 'recipes.yaml'));
    copyFileSync(join(demoDir, 'weekly-lesson.test.ts'), join(oldDir, 'weekly-lesson.test.ts'));

    const result = spawnSync('bun', ['test', join(oldDir, 'weekly-lesson.test.ts')], {
      cwd: resolve('.'),
      env: { ...process.env, ELANOUS_STATE_DIR: join(oldDir, 'state'), ELANOUS_STATE_DIR_SOURCE: 'explicit' },
      encoding: 'utf8',
    });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    expect(legacyWeekly).not.toContain('apiVersion: elanous.dev/graph/v2');
    expect(legacyPack).not.toContain('apiVersion: elanous.dev/graph/v2');
    expect(result.status).toBe(0);
    expect(output).toContain('5 pass');
    expect(output).toContain('0 fail');
  } finally {
    rmSync(oldDir, { recursive: true, force: true });
  }
}, 120_000);

test('the exact HQ handoff line clears the body-only proof check', () => {
  const policy = parseLandTrainPolicy(readFileSync(resolve('graphs/policies/land-train.yaml'), 'utf8'));
  const cell = 'ELAN-ASK-RUN-B616CBCB-80BB-4023-9532-FE6925869D64-6-REST-E1';
  const facts = {
    ...policy.proofOnly!, names: [cell], cells: [{ id: cell, kind: 'code', owner: 'TC' }],
  };
  const declaration = 'Changes: tests only — proves weekly-lesson.test.ts accepts old-form graphs while preserving the existing Weave graph behavior.';
  expect(proofAsks({ ...facts, body: `Summary\n${declaration}\n` })).toBeNull();
  expect(proofAsks({ ...facts, body: 'Changes: tests only — ' })?.reason).toBe(`proof only: ${cell} asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.`);
  expect(proofAsks({ ...facts, body: ` ${declaration}` })?.cell).toBe(cell);
});

test('the HQ body declaration clears proof-only without treating an empty body as approval', () => {
  const policy = parseLandTrainPolicy(readFileSync(resolve('graphs/policies/land-train.yaml'), 'utf8'));
  const cell = 'ELAN-ASK-RUN-B616CBCB-80BB-4023-9532-FE6925869D64-6-REST-E1';
  const files = [
    { path: 'src/ux-sim/sim-world/graph/elan-ask-run-b616cbcb-80bb-4023-9532-fe6925869d64-6-rest-e1.test.ts', removed: '0' },
    { path: 'src/ux-sim/sim-world/graph/elan-ask-run-b616cbcb-80bb-4023-9532-fe6925869d64-6-rest-e1.ts', removed: '0' },
    { path: 'src/ux-sim/worlds/expect/graph/elan-ask-run-b616cbcb-80bb-4023-9532-fe6925869d64-6-rest-e1.json', removed: '0' },
  ];
  const facts: Omit<ProofFacts, 'body'> = {
    ...policy.proofOnly!, kinds: policy.systemLands!.kinds, names: [cell],
    cells: [{ id: cell, kind: 'code', owner: 'TC' }],
  };
  expect(proofOnly(files, { ...facts, body: '' })?.cell).toBe(cell);
  expect(proofOnly(files, { ...facts, body: 'Changes: tests only — verifies the E1 weekly-lesson scenario with legacy and Weave graph formats while preserving existing behavior.' })).toBeNull();
});

test('a normal PR summary carrying the exact HQ handoff line clears proof-only', () => {
  const policy = parseLandTrainPolicy(readFileSync(resolve('graphs/policies/land-train.yaml'), 'utf8'));
  const cell = 'ELAN-ASK-RUN-B616CBCB-80BB-4023-9532-FE6925869D64-6-REST-E1';
  const files = [
    { path: 'src/ux-sim/sim-world/graph/elan-ask-run-b616cbcb-80bb-4023-9532-fe6925869d64-6-rest-e1.test.ts', removed: '0' },
    { path: 'src/ux-sim/sim-world/graph/elan-ask-run-b616cbcb-80bb-4023-9532-fe6925869d64-6-rest-e1.ts', removed: '0' },
    { path: 'src/ux-sim/worlds/expect/graph/elan-ask-run-b616cbcb-80bb-4023-9532-fe6925869d64-6-rest-e1.json', removed: '0' },
  ];
  const body = [
    'Summary: preserve the existing Weave graph behavior.',
    'Changes: tests only — verifies weekly-lesson graph compatibility in old and Weave forms and the proof-only landing declaration.',
    'No product behavior changes.',
  ].join('\n');
  const facts: Omit<ProofFacts, 'body'> = {
    ...policy.proofOnly!,
    kinds: policy.systemLands!.kinds,
    names: [cell],
    cells: [{ id: cell, kind: 'code', owner: 'TC' }],
  };
  expect(proofOnly(files, { ...facts, body })).toBeNull();
});

test('PR #57318 landOwned refuses proof-only head without PR body declaration and lands once when declared', async () => {
  const policy = parseLandTrainPolicy(readFileSync(resolve('graphs/policies/land-train.yaml'), 'utf8'));
  const cell = 'ELAN-ASK-RUN-B616CBCB-80BB-4023-9532-FE6925869D64-6-REST-E1';
  const prFiles = [
    { path: 'src/ux-sim/sim-world/graph/elan-ask-run-b616cbcb-80bb-4023-9532-fe6925869d64-6-rest-e1.test.ts', removed: '0' },
    { path: 'src/ux-sim/sim-world/graph/elan-ask-run-b616cbcb-80bb-4023-9532-fe6925869d64-6-rest-e1.ts', removed: '0' },
    { path: 'src/ux-sim/worlds/expect/graph/elan-ask-run-b616cbcb-80bb-4023-9532-fe6925869d64-6-rest-e1.json', removed: '0' },
  ];
  const baseFacts: Omit<ProofFacts, 'body'> = {
    ...policy.proofOnly!,
    kinds: policy.systemLands!.kinds,
    names: [cell],
    cells: [{ id: cell, kind: 'code', owner: 'TC' }],
  };
  const refused = proofOnly(prFiles, { ...baseFacts, body: `칸: ${cell}` });
  const cleared = proofOnly(prFiles, {
    ...baseFacts,
    body: 'Changes: tests only — proves weekly-lesson.test.ts accepts old-form graphs while preserving C1 Weave graphs.',
  });
  let landCalls = 0;
  const oldLand = await landOwned(
    {
      ledger: () => {},
      systemSharePct: () => 100,
      unnamedKinds: () => [],
      landsLeft: () => 1,
      headVerdict: () => 'green',
      proofOnly: () => refused,
      land: async () => { landCalls++; return { landed: true, detail: 'merged' }; },
    },
    { pr: 57318, head: '5c5b9e66eeab4758b4ce034fa300b4e5d6290a80' } as never,
    { checks: 'fast', head: '5c5b9e66eeab4758b4ce034fa300b4e5d6290a80' } as never,
  );
  const newLand = await landOwned(
    {
      ledger: () => {},
      systemSharePct: () => 100,
      unnamedKinds: () => [],
      landsLeft: () => 1,
      headVerdict: () => 'green',
      proofOnly: () => cleared,
      land: async () => { landCalls++; return { landed: true, detail: 'merged' }; },
    },
    { pr: 57318, head: '1b8c46944c360000000000000000000000000000' } as never,
    { checks: 'fast', head: '1b8c46944c360000000000000000000000000000' } as never,
  );
  expect(oldLand.landed).toBe(false);
  expect(oldLand.detail).toBe(`proof only: ${cell} asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.`);
  expect(newLand.landed).toBe(true);
  expect(landCalls).toBe(1);
});
