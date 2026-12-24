// Done-when: A done report without the required PR, pushed SHA and receipt is interim and continues in the same session.
// Done-when: A PR alone, or an unverifiable PR, is not completion without a verified pushed SHA and receipt path.
// Done-when: Before cleanup, missing artifacts retain the capsule instead of removing its worktree.
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createChildHarnessFleetDriver, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

function agentRuntime(): string { return 'eln'; }

async function trial(ctx: SimWorldScenarioContext, name: string, replies: string[], pr: boolean | null) {
  const repo = join(ctx.universeRoot, name);
  mkdirSync(repo, { recursive: true });
  let starts = 0;
  const sessions: string[][] = [];
  const host: ChildHarnessHost = {
    git(_cwd, args) {
      if (args[0] === 'worktree' && args[1] === 'add') mkdirSync(args.at(-2)!, { recursive: true });
      if (args[0] === 'worktree' && args[1] === 'remove') rmSync(args.at(-1)!, { recursive: true, force: true });
      return args[0] === 'rev-parse' ? 'base0\n' : '';
    },
    start(argv) {
      sessions.push([...argv]);
      const reply = replies[starts++] ?? 'CHILD_HARNESS_END blocked no more replies';
      const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
      child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => true;
      setTimeout(() => {
        child.stdout.emit('data', Buffer.from(`${JSON.stringify({ sessionId: 'S1', reply })}\n`));
        child.emit('close', 0);
      }, 1);
      return child as unknown as ChildProcess;
    },
    rssBytes: () => null,
    prExists: () => pr,
  };
  const driver = createChildHarnessFleetDriver(host, { continueSettings: { maxContinues: 1, perTurnWallMs: 900000 }, afterDone: null });
  const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
  const params = { repo, runtime: agentRuntime() };
  const spawned = await driver.spawn({ goal: name, owner: 'sim', params }, policy, () => {});
  const clean = await driver.cleanup!(spawned.ref, policy);
  const result = { state: driver.end(spawned.ref)?.state, starts, resumed: sessions[1]?.includes('S1') ?? false,
    kept: (clean.kept ?? []).length, removed: clean.removed.length,
    exists: existsSync(join(repo, '.worktrees/capsule', spawned.ref)) };
  ctx.recorder.event('artifact.trial', { name, ...result });
  return result;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHILD-HARNESS-DONE-NEEDS-ARTIFACT',
  title: 'Child completion requires verified artifacts before cleanup',
  async run(ctx) {
    ctx.recorder.step('missing-artifacts-continue');
    const missing = await trial(ctx, 'missing', [
      'scene GREEN test 1/0\nCHILD_HARNESS_END done scene GREEN',
      'CHILD_HARNESS_END blocked still missing artifacts',
    ], false);
    ctx.recorder.step('pr-alone-and-unverified');
    const prOnly = await trial(ctx, 'pr-only', ['CHILD_HARNESS_END done PR #42100'], true);
    const unverified = await trial(ctx, 'unverified', ['CHILD_HARNESS_END done PR #42100'], null);
    ctx.recorder.step('cleanup-preserves-incomplete');
    const cleanupOk = missing.kept === 1 && missing.removed === 0 && missing.exists;
    const checks = [
      { ok: missing.starts === 2 && missing.resumed && missing.state !== 'done', reason: 'missing artifacts are blocked instead of continued in the same session' },
      { ok: prOnly.state !== 'done' && unverified.state !== 'done', reason: 'PR alone or unverified PR is accepted without pushed SHA and receipt' },
      { ok: cleanupOk && prOnly.kept === 1 && prOnly.removed === 0, reason: 'cleanup removes a capsule without all verified artifacts' },
    ];
    for (const check of checks) ctx.recorder.event('artifact.check', check);
    const failed = checks.find((check) => !check.ok);
    return failed ? { ok: false, diff: failed.reason, reason: failed.reason } : { ok: true };
  },
}];
