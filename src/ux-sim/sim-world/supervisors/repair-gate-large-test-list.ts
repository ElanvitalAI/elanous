import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultSeams } from '../../../self-implement/seams.js';
import { runSelfImplement } from '../../../self-implement/orchestrator.js';
import { seams } from '../../../self-implement/test-seams.js';
import { endAfterRepair, repairPushStage } from '../../../worker/capsule-repair-target.js';
import { judgeGraphRunEnd, parseGraphRunEnd } from '../../../worker/child-harness-graph.js';
import { endAfterShip, shipLocal } from '../../../worker/capsule-ship-to-hq.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REPAIR-GATE-LARGE-TEST-LIST',
  title: 'A long repair test list runs nearest tests first',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot!, 'repair-list-'));
    try {
      const repo = join(root, 'repo'), body = join(root, 'body');
      mkdirSync(repo); mkdirSync(body);
      const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
      git('init', '-q', '-b', 'main'); git('config', 'user.name', 'SimKit'); git('config', 'user.email', 'sim@example.invalid');
      writeFileSync(join(repo, 'subject.ts'), 'export const value = 1;\n');
      writeFileSync(join(repo, 'subject.test.ts'), 'import { value } from "./subject";\n');
      writeFileSync(join(repo, 'z-changed.test.ts'), 'import { value } from "./subject";\n');
      for (let i = 0; i < 180; i++) writeFileSync(join(repo, `a-${i.toString().padStart(3, '0')}.test.ts`), 'import { value } from "./subject";\n');
      git('add', '.'); git('commit', '-qm', 'base'); const base = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', base);
      writeFileSync(join(repo, 'subject.ts'), 'export const value = 2;\n');
      writeFileSync(join(repo, 'z-changed.test.ts'), 'import { value } from "./subject"; // changed\n');
      git('add', '.'); git('commit', '-qm', 'repair');
      writeFileSync(join(body, 'repair-gate.json'), JSON.stringify({ base, capMs: 600_000 }));
      const calls: string[][] = [];
      const gate = await defaultSeams({ repoRoot: repo, repairGateEnv: { ELANOUS_ELAN_BODY: 'child-harness', TMPDIR: body },
        repairRunCmd: async (_cmd, args) => { calls.push(args); return { code: 1, stdout: '', stderr: 'nearest failed', timedOut: false }; } }).gate(repo);
      const files = calls[0]?.slice(1) ?? [];
      const ordered = calls.length === 1 && files.length === 182 && new Set(files).size === 182
        && files.slice(0, 2).join(',') === './subject.test.ts,./z-changed.test.ts' && !gate.passed && !gate.deferredToPrCheck;
      const timedCalls: string[][] = [];
      const timedGate = defaultSeams({ repoRoot: repo, repairGateEnv: { ELANOUS_ELAN_BODY: 'child-harness', TMPDIR: body },
        repairRunCmd: async (_cmd, args) => { timedCalls.push(args); return { code: 124, stdout: '', stderr: '(pass) nearest\n', timedOut: true }; } }).gate;
      const terminal = await runSelfImplement({ feature: 'repair test list', memory: false, completion: 'worktree-only',
        seams: seams({ createWorktree: async ({ branch, base: b }) => ({ path: repo, branch, base: b, resolvedBase: base, invokedHead: base }), gate: timedGate }) });
      const judged = judgeGraphRunEnd(parseGraphRunEnd(JSON.stringify(terminal)), 0, { 'worktree-completed': 'done' }, null);
      const delivered = endAfterRepair(judged, { pr: 42, branch: 'repair', head: base },
        { pushed: 'a'.repeat(40), reached: true, remoteHead: 'a'.repeat(40), stranded: null, line: 'pushed' }, 'REPAIR-GATE-LARGE-TEST-LIST');
      const shipped = endAfterShip(judged, shipLocal({ id: 'sim', goalId: 'REPAIR-GATE-LARGE-TEST-LIST', goal: 'repair', baseSha: base, end: judged,
        policy: { env: 'SIM', value: '1', from: 'pr', runtime: 'local', branchPrefix: 'capsule/' },
        repair: { pr: 42, mark: { trailer: 'Sim', value: 'yes' }, notFinished: judged.repairTestsNotFinished },
        git: args => execFileSync('git', [...args], { cwd: repo, encoding: 'utf8' }).trim() }));
      const handoff = terminal.stage === 'worktree-completed' && terminal.gate?.passed === false
        && terminal.gate.deferredToPrCheck === true && terminal.gate.log?.includes('tests not finished') && !terminal.gate.log.includes('[test] FAIL')
        && terminal.detail === 'tests not finished — PR check decides' && timedCalls.length === 1
        && repairPushStage(judged, { pushOnTerminal: [] }) === 'done'
        && delivered.reply.includes('tests=not-finished') && !delivered.reply.includes('tests=red')
        && shipped.reply.includes('tests=not-finished') && !shipped.reply.includes('tests=red');
      const failedTimeout = await defaultSeams({ repoRoot: repo, repairGateEnv: { ELANOUS_ELAN_BODY: 'child-harness', TMPDIR: body },
        repairRunCmd: async () => ({ code: 124, stdout: '', stderr: '(fail) nearest\n', timedOut: true }) }).gate(repo);
      const red = !failedTimeout.passed && !failedTimeout.deferredToPrCheck;
      ctx.recorder.event('repair-list', { first: files.slice(0, 2), count: files.length, passed: gate.passed, handoff, red });
      return ordered && handoff && red ? { ok: true } : simWorldFailure('repair list order, unfinished handoff, or failure precedence was wrong', JSON.stringify({ ordered, handoff, red, terminal: terminal.stage, detail: terminal.detail, gate: terminal.gate, shipped }));
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
