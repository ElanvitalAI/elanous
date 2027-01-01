import { expect, test } from 'bun:test';
import { readerDecision, readChangedFiles } from './index.js';
import { holdForReader, type ConductorDeps } from '../fleet-conductor/graph-nodes.js';
import { runGreenHands, type HandsPorts } from '../grid/green-hands.js';
import { runHandDoor } from '../grid/green-hands-live.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from '../../ux-sim/sim-world/supervisors/TESTS-ONLY-PR-IS-NOT-HELD-BY-HABIT.js';

test('changed material and removed sensitive checks decide the hold', () => {
  expect(readerDecision([{ path: 'docs/readme.md', patch: '@@ -0,0 +1 @@\n+hello' }]).hold).toBe(false);
  expect(readerDecision([{ path: 'src/app.ts', patch: '@@ -1 +1 @@\n-old\n+new' }]).hold).toBe(true);
  expect(readerDecision([{ path: 'tests/permissions.test.ts', patch: '@@ -7 +7 @@\n-test("access", () => {\n+test.skip("access", () => {' }]).reason).toContain('tests/permissions.test.ts:7');
  expect(readerDecision([{ path: 'tests/payment.test.ts', patch: '@@ -2 +2 @@\n-test("refund", () => {})\n+test.skip("refund", () => {})' }]).hold).toBe(true);
  expect(readerDecision(null)).toMatchObject({ hold: true, retry: true });
});

test('scene paths and removed sensitive lines', () => {
  const paths = ['src/ux-sim/sim-world/supervisors/a.ts', 'src/ux-sim/worlds/packs/supervisors/a.yaml', 'src/ux-sim/worlds/expect/supervisors/a.json', 'test/fixtures/a.json', 'docs/a.md', 'tests/a.test.ts'];
  for (const path of paths) {
    expect(readerDecision([{ path, patch: '@@ -0,0 +1 @@\n+ordinary' }]).hold).toBe(false);
    expect(readerDecision([{ path, patch: '@@ -12 +12 @@\n-permission denied\n+allowed' }])).toMatchObject({ hold: true, reason: `${path}:12: removed sensitive line` });
  }
});

test('explicit reader without a dash remains held', () => {
  const now = new Date('2026-12-26T12:00:00Z');
  const held: string[] = [];
  const goal = { id: 'g', pr: 1, goal: 'Read first: DIRECTOR', at: now.toISOString() };
  const deps = { now, dir: tmpdir(), runId: 'reader', ports: { holdPr: (_pr: number, reason: string) => held.push(reason) } } as unknown as ConductorDeps;
  holdForReader(deps, { goals: { g: goal } } as unknown as Parameters<typeof holdForReader>[1]);
  expect(held).toEqual(['DIRECTOR reads first (the goal g says so)']);
});

test('explicit reader hold retries failure and is recorded once after success', () => {
  const root = mkdtempSync(join(tmpdir(), 'reader-retry-'));
  try {
    const now = new Date('2026-12-26T12:00:00Z');
    const goal = { id: 'g', pr: 42, goal: 'Read first: DIRECTOR', at: now.toISOString() };
    const ledger = { goals: { g: goal } } as unknown as Parameters<typeof holdForReader>[1];
    const attempts: string[] = [];
    const deps = { now, dir: root, runId: 'reader', ports: { holdPr: (_pr: number, reason: string) => { attempts.push(reason); if (attempts.length === 1) throw new Error('unavailable'); } } } as unknown as ConductorDeps;
    holdForReader(deps, ledger);
    holdForReader(deps, ledger);
    holdForReader(deps, ledger);
    expect(attempts).toEqual(['DIRECTOR reads first (the goal g says so)', 'DIRECTOR reads first (the goal g says so)']);
    expect(ledger.goals.g!.heldForReader).toBe(42);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('only sensitive product goals start the hold door', async () => {
  for (const sensitive of [false, true]) {
    const root = mkdtempSync(join(tmpdir(), 'reader-hands-'));
    try {
      const started: string[] = [];
      const card = { cell: 'C1', promise: 'p', organ: 'x', sensitive, verdict: 'rebuild', depth: 'D1', at: [], why: '', next: '', when: 1 };
      const ports: HandsPorts = { now: () => 100, cards: () => [card], promise: () => 'p', elsewhere: () => [], start: g => { started.push(g.kind); }, said: () => ({ run: 'run' }), asked: () => ({ state: 'done', pr: 1, why: '' }), landed: () => false, text: () => [], drop: () => [], stands: () => true };
      const policy = { goals: 1, round: 1, cells: 1, shared: 2, readFirst: 1, read: 0, doorMs: 1000, landMs: 1000 };
      await runGreenHands(root, ports, policy);
      await runGreenHands(root, ports, policy);
      await runGreenHands(root, ports, policy);
      expect(started).toEqual(sensitive ? ['product', 'hold'] : ['product']);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});

test('supervisor scene at two seeds', async () => {
  for (const seed of [1, 47]) {
    const universeRoot = mkdtempSync(join(tmpdir(), 'reader-scene-'));
    try {
      expect(await simWorldScenarios[0]!.run({ universeRoot, seed, engine: 'graph', recorder: { event() {} } } as never)).toEqual({ ok: true });
    } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  }
});

test('removed permission content beginning with dashes is held at its old line', async () => {
  const held: string[] = [];
  const result = await runHandDoor({ root: tmpdir(), main: 'main', goal: { id: 'dash', kind: 'hold', cells: [], promises: {}, at: 0, prs: [9] }, cards: [], texts: [], minutes: 1 }, {
    changed: () => readChangedFiles(9, args => ({ ok: true, stdout: Buffer.from(JSON.stringify(args.includes('--slurp') ? [[{ filename: 'src/ux-sim/worlds/packs/supervisors/a.yaml', patch: '@@ -12 +12 @@\n--- permission denied\n+allowed', additions: 1, deletions: 1, changes: 2 }]] : { changed_files: 1 })) })),
    hold: (_pr, reason) => { held.push(reason); }, run: () => { throw new Error('unexpected command'); }, reader: async () => null,
  });
  expect(result).toEqual({});
  expect(held).toEqual(['src/ux-sim/worlds/packs/supervisors/a.yaml:12: removed sensitive line']);
});

test('a malformed patch cannot authorize an unlocated sensitive removal', () => {
  const read = readChangedFiles(1, args => ({ ok: true, stdout: Buffer.from(JSON.stringify(args.includes('--slurp') ? [[{ filename: 'test/fixtures/a.json', patch: '@@ broken @@\n-permission denied\n+allowed', additions: 1, deletions: 1, changes: 2 }]] : { changed_files: 1 })) }));
  expect(read).toBeNull();
});

test('scene material holds each kind of removed protection at its old line', () => {
  const cases = [
    ['src/ux-sim/sim-world/supervisors/a.ts', 'money refused'],
    ['src/ux-sim/worlds/packs/supervisors/a.yaml', 'permission denied'],
    ['src/ux-sim/worlds/expect/supervisors/a.json', 'secret rejected'],
    ['test/fixtures/a.json', 'deletion denied'],
    ['tests/a.test.ts', 'customer email refused'],
    ['docs/a.md', 'payment refused'],
  ];
  for (const [path, line] of cases) {
    expect(readerDecision([{ path: path!, patch: `@@ -37 +37 @@\n-${line}\n+allowed` }])).toEqual({ hold: true, reason: `${path}:37: removed sensitive line` });
  }
});

test('unread changed files hold and request a retry through the real door', async () => {
  const held: string[] = [];
  const result = await runHandDoor({ root: tmpdir(), main: 'main', goal: { id: 'unread', kind: 'hold', cells: [], promises: {}, at: 0, prs: [91] }, cards: [], texts: [], minutes: 1 }, {
    changed: () => null,
    hold: (_pr, reason) => { held.push(reason); }, run: () => { throw new Error('unexpected command'); }, reader: async () => null,
  });
  expect(held).toEqual(['changed files could not be read']);
  expect(result.cut).toBeTruthy();
});

test('incomplete and truncated file facts are unread', () => {
  const read = (patch: string) => readChangedFiles(1, args => ({ ok: true, stdout: Buffer.from(JSON.stringify(args.includes('--slurp') ? [[{ filename: 'tests/payment.test.ts', patch, additions: 1, deletions: 1 }]] : { changed_files: 1 })) }));
  expect(read('@@ -1 +1 @@\n-expect(x)\n+// gone')).toHaveLength(1);
  expect(read('@@ -1 +1 @@\n-expect(x)')).toBeNull();
});

// 출처: OP 12-30 — the first rule called `packs/`, skills, agent prompts, public documents and the simulator's engine «words» or «tests».
test('what ships is product, whatever its folder is called', () => {
  const added = '@@ -0,0 +1 @@\n+ordinary';
  for (const path of ['packs/image-first-shorts/skills/image-first-shorts/SKILL.md', 'plugins/agent-team/agents/critic.md', 'release/public/docs/architecture.md',
    'src/tui/widgets/scenes/burst-allin.ts', 'src/design/docs/doc-answers.ts', 'src/ux-sim/sim-world/kernel.ts', 'src/ux-sim/simkit/run.ts', 'apps/pwa/src/app/setup/rebuild-sim.tsx',
    '.rules/30-harness/testing-gates.md', 'AGENTS.md', 'graphs/demo/invest-orch/fixtures/board-pin.json', 'notes.txt']) {
    expect(readerDecision([{ path, patch: added }])).toEqual({ hold: true, reason: `${path}: product change needs a reader` });
  }
  for (const path of ['src/ux-sim/sim-world/supervisors/a.ts', 'src/ux-sim/worlds/packs/supervisors/a.yaml', 'src/ux-sim/worlds/expect/supervisors/a.json',
    'test/fixtures/a.json', 'tests/a.test.ts', 'src/kit/reader-hold/index.test.ts', 'apps/pwa/src/x/__tests__/a.tsx', 'docs/a.md', '.rules/reviews/a.md']) {
    expect(readerDecision([{ path, patch: added }]).hold).toBe(false);
  }
});

// 출처: DIRECTOR 12-30 — GitHub reports a moved file under its new name only; the old name is in `previous_filename`.
test('a product file moved into a document or test folder is held, with or without a change', () => {
  const page = (rows: unknown[]) => readChangedFiles(7, args => ({ ok: true, stdout: Buffer.from(JSON.stringify(args.includes('--slurp') ? [rows] : { changed_files: rows.length })) }));
  const moved = page([{ filename: 'docs/old-rule.md', previous_filename: 'src/kit/rule.ts', status: 'renamed', additions: 0, deletions: 0, changes: 0 }]);
  expect(moved).toEqual([{ path: 'docs/old-rule.md', patch: '', from: 'src/kit/rule.ts' }]);
  expect(readerDecision(moved)).toEqual({ hold: true, reason: 'src/kit/rule.ts → docs/old-rule.md: a product file was moved away' });
  const edited = page([{ filename: 'test/fixtures/rule.ts', previous_filename: 'src/kit/rule.ts', status: 'renamed', patch: '@@ -1 +1 @@\n-old\n+new', additions: 1, deletions: 1, changes: 2 }]);
  expect(readerDecision(edited)).toMatchObject({ hold: true, reason: 'src/kit/rule.ts → test/fixtures/rule.ts: a product file was moved away' });
  const within = page([{ filename: 'docs/b.md', previous_filename: 'docs/a.md', status: 'renamed', additions: 0, deletions: 0, changes: 0 }]);
  expect(readerDecision(within)).toEqual({ hold: false, reason: 'only tests, scenes or documents changed' });
  // A changed file whose patch GitHub left out is still unread.
  expect(page([{ filename: 'docs/a.md', additions: 3, deletions: 0, changes: 3 }])).toBeNull();
});
