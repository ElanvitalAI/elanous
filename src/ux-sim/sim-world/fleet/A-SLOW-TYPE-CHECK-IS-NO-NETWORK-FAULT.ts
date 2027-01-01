// A-SLOW-TYPE-CHECK-IS-NO-NETWORK-FAULT — 12-31: the type check inside a run has a limit of our own, 180 s. It ended there, its line held the word ETIMEDOUT, and
// the run read that as a network fault: the whole check ran again, up to twice, then the run ended without a repair round. 14 of 20 runs of one failure case.
// Real: the gate of a run with a real compiler process that is ended at its limit, the run's end, the capsule's answer to HQ, the conductor's ready door and the
// train's boarding, on a small repository. Synthetic: how long the compiler takes, the other checks of the gate, and GitHub.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePass, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { TYPES_NOT_CHECKED_BODY, TYPES_NOT_CHECKED_END, saysTypesNotChecked, typesAnswered } from '../../../kit/receipt/types-answer.js';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import { loadTscRadiusPolicy } from '../../../kit/tsc-radius/live.js';
import type { LandDeps, PrInfo } from '../../../land-graph/land-graph.js';
import { boardingEnvelope, type LivePaths } from '../../../land-graph/train/live.js';
import { classifyGateEnvDeficit } from '../../../self-implement/gate-env-retry.js';
import { runSelfImplement } from '../../../self-implement/orchestrator.js';
import { defaultSeams } from '../../../self-implement/seams.js';
import { seams } from '../../../self-implement/test-seams.js';
import { endAfterShip } from '../../../worker/capsule-ship-to-hq.js';
import { judgeGraphRunEnd, parseGraphRunEnd } from '../../../worker/child-harness-graph.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-SLOW-TYPE-CHECK-IS-NO-NETWORK-FAULT', title: 'A type check that ends at our own limit hands finished work over with that said, and is never read as a network fault',
  async run(ctx) {
    const root = ctx.universeRoot!, bin = join(root, 'bin'), calls = join(root, 'calls'), path = process.env.PATH, slots = process.env.ELANOUS_TSC_SLOT_DIR;
    const LIMIT = 1500, policyRed = { gate: 'mock-module-restore-gate' as const, lines: ['[mock-module-restore] 1 un-restored module mock'] }; // not-policy: the scene's short limit
    mkdirSync(bin, { recursive: true });
    const compiler = (does: 'slow' | 'green' | 'red'): void => { writeFileSync(calls, ''); writeFileSync(join(bin, 'bunx'), `#!/bin/sh\necho "$1" >> '${calls}'\n${does === 'slow' ? 'exec sleep 20' : does === 'red' ? `echo "a.ts(1,14): error TS2322: Type 'string' is not assignable to type 'number'."; exit 2` : 'exit 0'}\n`, { mode: 0o755 }); };
    const asked = (): number => readFileSync(calls, 'utf8').split('\n').filter(Boolean).length;
    let n = 0;
    const work = (fast?: 'green' | 'red') => {
      const cwd = join(root, `repo-${++n}`), git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...args], { cwd, encoding: 'utf8' }).trim();
      mkdirSync(cwd); git('init', '-q', '-b', 'main');
      writeFileSync(join(cwd, '.gitignore'), 'node_modules\n'); writeFileSync(join(cwd, 'a.ts'), 'export const a: number = 1;\n'); writeFileSync(join(cwd, 'tsconfig.gate.json'), '{"files":["a.ts"]}\n');
      git('add', '.'); git('commit', '-qm', 'base'); const base = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', base);
      writeFileSync(join(cwd, 'a.ts'), fast === 'red' ? "export const a: number = 'x';\n" : 'export const a: number = 2;\n');
      if (fast) {
        const p = loadTscRadiusPolicy().compiler, dir = join(cwd, 'node_modules', p.tsgoPackage); mkdirSync(join(dir, 'bin'), { recursive: true });
        writeFileSync(join(dir, 'package.json'), JSON.stringify({ version: p.tsgoVersion }));
        writeFileSync(join(dir, 'bin/tsgo'), fast === 'red' ? `console.log("a.ts(1,14): error TS2322: Type 'string' is not assignable to type 'number'."); process.exit(2);` : 'process.exit(0);');
      }
      return { cwd, base };
    };
    const gateOf = (red: boolean) => defaultSeams({ typecheckLimitMs: LIMIT, runIntegrityGate: () => ({ passed: true, steps: [], log: '[test] SKIPPED' }),
      runHarnessPolicyGates: async () => ({ passed: !red, failures: red ? [policyRed] : [] }) }).gate;
    process.env.PATH = `${bin}:${path}`; process.env.ELANOUS_TSC_SLOT_DIR = join(root, 'slots');
    try {
      // Only the types did not finish: the run ends well, in one check, and every step on the way says what is missing.
      compiler('slow'); const only = work();
      const terminal = await runSelfImplement({ feature: 'a slow type check', memory: false, completion: 'worktree-only',
        seams: seams({ createWorktree: async ({ branch, base }) => ({ path: only.cwd, branch, base, resolvedBase: only.base, invokedHead: only.base }), gate: gateOf(false) }) });
      assert.equal(asked(), 1, `the check ran once: ${asked()} ${terminal.stage}: ${terminal.detail}`);
      assert.equal(terminal.stage, 'worktree-completed', `${terminal.stage}: ${terminal.detail} | ${terminal.gate?.log?.slice(0, 900)}`); assert.equal(terminal.detail, TYPES_NOT_CHECKED_END, `the end says it: ${terminal.detail}`);
      assert.equal(terminal.gate?.passed, false, 'it is not called passed'); assert.equal(terminal.gate?.typesNotChecked?.limitMs, LIMIT, `the record: ${JSON.stringify(terminal.gate).slice(0, 600)}`);
      const end = judgeGraphRunEnd(parseGraphRunEnd(JSON.stringify(terminal)), 0, { 'worktree-completed': 'done' }, null);
      const answer = endAfterShip(end, { branch: 'capsule/x', head: 'a'.repeat(40), line: `CAPSULE_SHIP GOAL branch=capsule/x head=${'a'.repeat(40)}` });
      assert.ok(answer.state === 'done' && saysTypesNotChecked(answer.reply) && /\nCAPSULE_SHIP [^\n]+$/u.test(answer.reply), answer.reply);
      // Something real is red beside it: an ordinary repair round, with the red in its log.
      compiler('slow'); const both = await gateOf(true)(work().cwd);
      assert.ok(!both.passed && !both.deferredToPrCheck && both.log!.includes(policyRed.lines[0]!) && both.log!.includes('our own limit'), both.log);
      assert.deepEqual(classifyGateEnvDeficit(both), { envDeficit: false, reason: 'no-env-signal' });
      assert.equal(classifyGateEnvDeficit({ passed: false, log: 'fatal: unable to access origin: ETIMEDOUT' }).envDeficit, true, 'a network that did not answer keeps its second try');
      // The fast compiler first: its green is the answer. Its red is asked again, and stands when the other one does not finish.
      compiler('slow'); const quick = await gateOf(false)(work('green').cwd); assert.ok(quick.passed && asked() === 0, `${quick.log} ${asked()}`);
      compiler('slow'); const red = await gateOf(false)(work('red').cwd);
      assert.ok(!red.passed && !red.deferredToPrCheck && red.log!.includes('TS2322') && asked() === 1, `a red is never handed over as «not checked»: ${red.log}`);
      // The conductor and the train: only an own check that ran the types to the end lets it out.
      const seat = join(root, 'seat'), state = join(root, 'state'), repo = only.cwd; mkdirSync(join(state, 'fleet-conductor'), { recursive: true });
      const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...args], { cwd: repo, encoding: 'utf8' }).trim();
      git('commit', '-qam', 'the work'); const head = git('rev-parse', 'HEAD');
      const receipt = (pr: number, tsc: number | null) => { const f = { pr, head, host: 'sim', mode: 'light', status: 'LIGHT_PASS_NOT_FULL_GATE' }, dir = join(seat, 'RES/evidence/PREGATE-GREEN', `${pr}-${head.slice(0, 12)}-sim`);
        writePregateReceipt(dir, { ...f, steps: [{ name: 'diff-check', exit: 0 }, { name: 'focused', exit: 0 }, { name: 'ratchet', exit: 0 }, ...(tsc === null ? [] : [{ name: 'changed-tsc', exit: tsc }])], security: { status: 'CLEAR', candidates: [], scanned: true } }, f); return dir; };
      const dirs = { 71: receipt(71, 0), 72: receipt(72, null), 73: receipt(73, null) };
      assert.deepEqual([71, 72, 74].map(pr => typesAnswered(seat, pr, head)), [true, false, false]); assert.equal(typesAnswered(seat, 71, 'b'.repeat(40)), false, 'another head is not answered');
      const row = (pr: number, marked: boolean) => ({ pr, cell: null, world: null, version: null, state: 'pass', head, host: 'h', tried: ['h'], requeues: 0, at: new Date(0).toISOString(), ...(marked ? { typesNotChecked: true } : {}) });
      writeFileSync(join(state, 'fleet-conductor/ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: { 71: row(71, true), 72: row(72, true), 73: row(73, false) } }));
      const readied: number[] = [];
      await nodePass({ dir: join(state, 'fleet-conductor'), now: new Date(), runId: 'sim', policy: loadFleetConductorPolicy(), ports: { prView: (pr: number) => ({ state: 'OPEN', isDraft: !readied.includes(pr), head, title: `work ${pr}`, labels: [] }),
        prReady: (pr: number) => { readied.push(pr); return true; }, held: () => null, typesAnswered: (pr: number, at: string) => typesAnswered(seat, pr, at) } as unknown as ConductorPorts } as ConductorDeps);
      assert.deepEqual(readied.sort(), [71, 73], 'the one without an answer about its types stays a draft');
      const paths: LivePaths = { stateRoot: state, seatState: seat, repo, tools: root, landDirect: ['false'], ledgerFile: join(root, 'train.jsonl'), landLock: join(root, 'land.lock'), predictorFile: join(root, 'p.json'), knowhowFile: join(root, 'k.md') };
      const board = (pr: 71 | 72 | 73, body: string) => boardingEnvelope({ stateRoot: state, now: () => new Date(), receipt: () => ({ dir: dirs[pr] }), reviewHold: () => ({ admit: true, via: 'clear', why: 'sim' }) } as unknown as LandDeps, paths,
        { number: pr, head, base: 'main', draft: false, state: 'OPEN', title: 'Sim', author: 'sim', files: ['a.ts'], body } as PrInfo);
      assert.equal(board(71, TYPES_NOT_CHECKED_BODY).lane, 'board', JSON.stringify(board(71, TYPES_NOT_CHECKED_BODY))); assert.equal(board(73, 'ordinary').lane, 'board', 'a pull request without the line boards as before');
      const kept = board(72, TYPES_NOT_CHECKED_BODY); assert.ok(kept.lane === 'receipt' && 'why' in kept && kept.why.includes('types'), JSON.stringify(kept));
      ctx.recorder.event('fleet.slow-types', { stage: terminal.stage, readied, kept: kept.lane });
      return { ok: true };
    } finally {
      if (path === undefined) delete process.env.PATH; else process.env.PATH = path;
      if (slots === undefined) delete process.env.ELANOUS_TSC_SLOT_DIR; else process.env.ELANOUS_TSC_SLOT_DIR = slots;
      rmSync(bin, { recursive: true, force: true });
    }
  },
}];
