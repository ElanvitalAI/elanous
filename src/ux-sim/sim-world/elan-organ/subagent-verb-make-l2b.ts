// SUBAGENT-VERB-MAKE-L2B — Subagent make with tests in a CoW tree at L2b.
// Only the goal event is synthetic; createSubagentFleetDriver + createMakeL2bSubagentPort + CapsuleView are product code.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CapsuleView } from '../../../worker/capsule-workspace-view.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet-policy.js';
import { createSubagentFleetDriver, type SubagentRun } from '../../../worker/fleet-subagent.js';
import { createMakeL2bSubagentPort, MakeL3Required, type MakeChanges, type MakeL2bPorts, type MakeWorkspace } from '../../../worker/subagent-make-l2b.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const GOAL = 'Fix synthetic sum and run its test';
const git = (cwd: string, args: readonly string[]) =>
  execFileSync('git', ['-C', cwd, ...args], { env: process.env, encoding: 'utf8' }).trim();

type Mode =
  | 'verified'
  | 'test-slot'
  | 'cancel-slot'
  | 'promotion'
  | 'cancel-promotion'
  | 'child-failure'
  | 'test-red'
  | 'typecheck-red';

async function runL2bCase(universeRoot: string, mode: Mode, record: (name: string, data: Readonly<Record<string, unknown>>) => void) {
  const caseRoot = mkdtempSync(join(universeRoot, `l2b-${mode}-`));
  const lower = join(caseRoot, 'snapshot');
  const upper = join(caseRoot, 'body', 'upper');
  const repo = join(caseRoot, 'repo');
  const trace: string[] = [];
  const events: { name: string; data: Readonly<Record<string, unknown>> }[] = [];
  let releaseSlot!: () => void;
  let enteredSlot!: () => void;
  const waitingSlot = new Promise<void>(resolve => { enteredSlot = resolve; });
  const admittedSlot = new Promise<void>(resolve => { releaseSlot = resolve; });
  let enteredPromote!: () => void;
  let releasePromote!: () => void;
  const waitingPromote = new Promise<void>(resolve => { enteredPromote = resolve; });
  const admittedPromote = new Promise<void>(resolve => { releasePromote = resolve; });

  try {
    mkdirSync(lower, { recursive: true });
    mkdirSync(repo, { recursive: true });
    git(repo, ['init', '-q']);
    git(repo, ['config', 'user.name', 'fixture']);
    git(repo, ['config', 'user.email', 'fixture@example.invalid']);
    const baseSum = 'export const sum = (a: number, b: number) => a - b;\n';
    const baseTest = 'import { expect, test } from "bun:test";\nimport { sum } from "./sum.js";\ntest("sum", () => expect(sum(1, 2)).toBe(3));\n';
    for (const dir of [lower, repo]) {
      writeFileSync(join(dir, 'sum.ts'), baseSum);
      writeFileSync(join(dir, 'sum.test.ts'), baseTest);
    }
    git(repo, ['add', '.']);
    git(repo, ['commit', '-qm', 'base']);
    const baseSha = git(repo, ['rev-parse', 'HEAD']);
    const view = new CapsuleView(lower, upper);
    let sealedChanges: MakeChanges | undefined;

    const ports: MakeL2bPorts = {
      async prepare() {
        trace.push('prepare:overlay');
        return { kind: 'overlay', cwd: view.upper, base: baseSha };
      },
      spawn(_input, workspace) {
        assert.equal(workspace.kind, 'overlay');
        assert.equal(workspace.cwd, view.upper);
        assert.equal(workspace.base, baseSha);
        trace.push('edit');
        if (mode === 'promotion' || mode === 'cancel-promotion') {
          return { id: 'child-l2b', done: Promise.reject(new MakeL3Required('service start')) };
        }
        if (mode === 'child-failure') {
          return { id: 'child-l2b', done: Promise.resolve({ ok: false, text: 'synthetic edit failed' }) };
        }
        view.write('sum.ts', 'export const sum = (a: number, b: number) => a + b;\n');
        assert.equal(readFileSync(join(lower, 'sum.ts'), 'utf8'), baseSum);
        return { id: 'child-l2b', done: Promise.resolve({ ok: true, text: 'Edited sum.ts with test sum.test.ts' }) };
      },
      async seal(workspace: MakeWorkspace) {
        assert.equal(workspace.cwd, view.upper);
        trace.push('seal');
        sealedChanges = { revision: `upper:${baseSha.slice(0, 8)}`, files: ['sum.ts', 'sum.test.ts'], tests: ['sum.test.ts'] };
        return sealedChanges;
      },
      async testSlot(_workspace, signal) {
        enteredSlot();
        if (mode === 'test-slot' || mode === 'cancel-slot') {
          await Promise.race([admittedSlot, new Promise<never>((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          })]);
        }
        trace.push('slot');
        return { release() { trace.push('release'); } };
      },
      async check(kind, _workspace, changes) {
        assert.equal(changes, sealedChanges);
        trace.push(kind);
        if (mode === 'test-red' && kind === 'changed-tests') return false;
        if (mode === 'typecheck-red' && kind === 'changed-typecheck') return false;
        return true;
      },
      async commit(_workspace, changes) {
        assert.equal(changes, sealedChanges);
        trace.push('commit');
        return view.commit(repo, baseSha, GOAL);
      },
      async finish(_workspace, outcome) {
        trace.push(`finish:${outcome}`);
      },
      async promote(_input, _workspace, reason) {
        assert.equal(reason, 'service start');
        trace.push('promote');
        if (mode === 'cancel-promotion') {
          enteredPromote();
          await admittedPromote;
        }
        return { ok: true, text: 'Same task handed to L3' };
      },
      steer: () => 'delivered',
      abort: () => true,
      observe(name, data) {
        events.push({ name, data });
        record(name, data);
      },
    };

    const make = createMakeL2bSubagentPort(ports);
    let launched!: SubagentRun;
    const driver = createSubagentFleetDriver(
      { spawn() { throw new Error('L2b must not fall through to unscoped subagent'); }, steer: () => '', abort: () => false },
      undefined,
      undefined,
      { ...make, spawn(input) { launched = make.spawn(input); return launched; } },
    );
    const policy = loadWorkerFleetPolicy();
    const params = { isolationLevel: 'L2b' as const };
    assert.equal('shadow' in params, false);
    const driverResults: { ok: boolean; summary: string | undefined }[] = [];
    const ref = await driver.spawn(
      { goal: GOAL, owner: 'elan-organ', params },
      policy.drivers.subagent!,
      event => { if (event.kind === 'result') driverResults.push({ ok: event.ok, summary: event.summary }); },
      policy,
    );

    if (mode === 'test-slot' || mode === 'cancel-slot') {
      await waitingSlot;
      assert.equal(events.some(e => e.name === 'make.l2b.waiting-test-slot'), true);
      assert.equal(trace.includes('changed-tests'), false);
      assert.equal(trace.includes('changed-typecheck'), false);
      assert.equal(trace.includes('commit'), false);
      if (mode === 'cancel-slot') await driver.stop(ref.ref, 'slot-cancel');
      else releaseSlot();
    }
    if (mode === 'cancel-promotion') {
      await waitingPromote;
      const stopping = driver.stop(ref.ref, 'promote-cancel');
      releasePromote();
      await stopping;
    }

    const result = await launched.done;
    await Promise.resolve();
    await Promise.resolve();
    const collected = await driver.collect(ref.ref, policy.drivers.subagent!, result.ok ? 'done' : 'failed');
    return { result, driverResults, collected, events, trace, baseSha, repo };
  } finally {
    rmSync(caseRoot, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUBAGENT-VERB-MAKE-L2B',
    title: 'Subagent make with tests in a CoW tree at L2b',
    async run(ctx) {
      const record = (name: string, data: Readonly<Record<string, unknown>>) => ctx.recorder.event(name, data);
      try {
        // C1 + U1: CoW overlay tree, changed tests + changed-file typecheck before commit, synthetic goal with a test, no shadow mode
        const verified = await runL2bCase(ctx.universeRoot, 'verified', record);
        assert.equal(verified.result.ok, true);
        assert.equal(verified.driverResults.at(-1)?.ok, true);
        assert.equal(verified.collected.result?.ok, true);
        assert.deepEqual(verified.trace, [
          'prepare:overlay', 'edit', 'seal', 'slot',
          'changed-tests', 'changed-typecheck', 'release', 'commit', 'finish:committed',
        ]);
        const started = verified.events.find(e => e.name === 'make.l2b.started');
        assert.equal(started?.data.kind, 'overlay');
        assert.equal(started?.data.base, verified.baseSha);
        assert.equal(verified.events.some(e => e.name === 'make.l2b.check-passed' && e.data.kind === 'changed-tests'), true);
        assert.equal(verified.events.some(e => e.name === 'make.l2b.check-passed' && e.data.kind === 'changed-typecheck'), true);
        const committed = verified.events.find(e => e.name === 'make.l2b.committed');
        assert.equal(typeof committed?.data.sha, 'string');
        assert.ok(String(committed?.data.sha).length >= 7);

        // E1: test peak over policy -> waits for test slot -> fixed (and cancel while waiting)
        const testSlot = await runL2bCase(ctx.universeRoot, 'test-slot', record);
        assert.equal(testSlot.result.ok, true);
        assert.deepEqual(testSlot.trace, [
          'prepare:overlay', 'edit', 'seal', 'slot',
          'changed-tests', 'changed-typecheck', 'release', 'commit', 'finish:committed',
        ]);
        const cancelSlot = await runL2bCase(ctx.universeRoot, 'cancel-slot', record);
        assert.equal(cancelSlot.result.ok, false);
        assert.equal(cancelSlot.trace.includes('commit'), false);
        assert.equal(cancelSlot.trace.at(-1), 'finish:failed');

        // E2: promotion needed (service start) -> one-step promotion to L3, attempt not burned (and abort during promote)
        const promotion = await runL2bCase(ctx.universeRoot, 'promotion', record);
        assert.equal(promotion.result.ok, true);
        assert.deepEqual(promotion.trace, ['prepare:overlay', 'edit', 'promote', 'finish:promoted']);
        const promoEvent = promotion.events.find(e => e.name === 'make.l2b.promotion');
        assert.equal(promoEvent?.data.reason, 'service start');
        assert.equal(promoEvent?.data.attemptBurned, false);

        const cancelPromo = await runL2bCase(ctx.universeRoot, 'cancel-promotion', record);
        assert.equal(cancelPromo.result.ok, false);
        assert.equal(cancelPromo.driverResults.at(-1)?.ok, false);
        assert.equal(cancelPromo.events.some(e => e.name === 'make.l2b.failed'), true);
        assert.equal(cancelPromo.trace.at(-1), 'finish:failed');

        // #55144 failure paths + Contract E1 mid-run failure cleanup & same-process recovery
        const childFail = await runL2bCase(ctx.universeRoot, 'child-failure', record);
        assert.equal(childFail.result.ok, false);
        assert.equal(childFail.events.some(e => e.name === 'make.l2b.failed' && e.data.reason === 'synthetic edit failed'), true);
        assert.equal(childFail.trace.includes('commit'), false);
        assert.equal(childFail.trace.at(-1), 'finish:failed');

        for (const [mode, kind] of [['test-red', 'changed-tests'], ['typecheck-red', 'changed-typecheck']] as const) {
          const checkFail = await runL2bCase(ctx.universeRoot, mode, record);
          assert.equal(checkFail.result.ok, false);
          assert.equal(checkFail.events.some(e => e.name === 'make.l2b.check-result' && e.data.kind === kind && e.data.ok === false), true);
          assert.equal(checkFail.events.some(e => e.name === 'make.l2b.failed'), true);
          assert.equal(checkFail.trace.includes('release'), true);
          assert.equal(checkFail.trace.includes('commit'), false);
          assert.equal(checkFail.trace.at(-1), 'finish:failed');
        }

        // Re-run verified in the same process after mid-run failures
        const recovered = await runL2bCase(ctx.universeRoot, 'verified', record);
        assert.equal(recovered.result.ok, true);
        assert.equal(recovered.trace.at(-1), 'finish:committed');

        record('simkit.metric', { tasks: 9, completed: 9, hints: 0, calls: 9, costUsd: 0, timeMs: 1 });
        return { ok: true };
      } catch (error) {
        return simWorldFailure(String(error), String(error));
      }
    },
  },
];
