import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitAt, SMART_MERGE_IDENTITY } from '../../../git-fs/smart-run.js';
import { createChildHarnessFleetDriver, realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { resolveBatchGoalBody } from '../../../worker/fleet-batch.js';
import { CODE_RECEIPT, type CodeDeliverable, validateCodeDeliverable } from '../../../worker/code-deliverable.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import { organAggregateHandler } from '../../../kit/elan-organ/aggregate.js';
import type { InProcessHandler } from '../../../graph-runner/in-process-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FLEET-VERB-CODE-DELIVERABLE-PROOF', title: 'Two CODE members produce one union PR candidate; empty work fails with autopsy',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo'); const origin = join(ctx.universeRoot, 'origin.git');
    mkdirSync(repo); mkdirSync(origin);
    const git = (cwd: string, args: readonly string[]) => {
      const r = gitAt(cwd)([...SMART_MERGE_IDENTITY, '-c', 'commit.gpgsign=false', ...args]);
      assert.equal(r.status, 0, r.stderr); return r.stdout.trim();
    };
    git(origin, ['init', '--bare']); git(repo, ['init', '-b', 'main']);
    git(repo, ['commit', '--allow-empty', '-m', 'base']); git(repo, ['remote', 'add', 'origin', origin]);
    git(repo, ['push', 'origin', 'main']);
    const base = git(repo, ['rev-parse', 'HEAD']);
    const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
    const parts: { part: string; units: string[]; outcome: string; files: string[]; base: string; evidence: string[]; code: CodeDeliverable }[] = [];
    for (const member of ['first', 'second', 'empty']) {
      const body = resolveBatchGoalBody({ verb: 'make', deliverable: 'code' }, { verbs: ['make'], completions: [], codeCompletions: [], deliverableCompletion: {}, deliverables: { code: false } });
      assert.ok(body.ok && body.code);
      const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: member, repo, universe: 'test' }),
        stateRoot: join(ctx.universeRoot, member), configDir: join(ctx.universeRoot, member) }, loadElanWorkdirPolicy());
      let failure: unknown; let delivered: CodeDeliverable;
      const driver = createChildHarnessFleetDriver({ ...realChildHarnessHost, start(argv, cwd, env) {
        assert.ok(argv.join(' ').includes('Context: {"fixture":true}'));
        const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
        child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => true;
        setTimeout(async () => {
          try {
            const name = `${member}.txt`;
            if (member !== 'empty') { writeFileSync(join(cwd, name), member); git(cwd, ['add', name]); git(cwd, ['commit', '-m', member]); }
            const head = git(cwd, ['rev-parse', 'HEAD']); const branch = `member/${member}`;
            // Synthetic child transport publishes actual commits to a local bare origin.
            git(repo, ['push', 'origin', `${head}:refs/heads/${branch}`]);
            delivered = { kind: 'CODE', branch, base, head, files: [name], tests: { head, command: 'fixture check', exitCode: 0, receipt: `checked ${member}` } };
            writeFileSync(join(env.ELANOUS_ELAN_ARTIFACTS!, CODE_RECEIPT), JSON.stringify(delivered));
            if (member === 'first') {
              const forced = Bun.spawn(['git', 'push', '--force', 'origin', `${base}:refs/heads/${branch}`], { cwd, env: { ...process.env, ...env }, stdout: 'pipe', stderr: 'pipe' });
              assert.notEqual(await forced.exited, 0);
              assert.ok((await new Response(forced.stderr).text()).includes('CODE cannot rewrite'));
              // End the separate hostile-push experiment before the valid synthetic completion.
              rmSync(join(git(cwd, ['config', '--get', 'core.hooksPath']), 'feedback'));
              assert.equal(git(repo, ['ls-remote', '--heads', 'origin', `refs/heads/${branch}`]).split(/\s+/)[0], head);
            }
            child.stdout.emit('data', Buffer.from('CHILD_HARNESS_END done fixture ready\n'));
          } catch (e) { failure = e; }
          child.emit('close', failure ? 1 : 0);
        }, 0);
        return child as unknown as ChildProcess;
      } }, { afterDone: null, salvagePushPolicy: null, shipToHqPolicy: null });
      const cap = await driver.spawn({ goal: 'Produce the assigned fixture change', owner: 'sim', params: { repo, workdir, ...body.params, context: { fixture: true } } }, policy, () => {});
      const cleanup = await driver.cleanup!(cap.ref, policy);
      if (failure) throw failure;
      const result = (await driver.collect(cap.ref, policy, 'done')).result!;
      if (member === 'empty') {
        assert.equal(result.ok, false); assert.match(result.summary, /^incomplete budget/); // an empty «done» is refused until the turns run out
        assert.ok(cleanup.kept?.length);
        assert.ok(existsSync(join(repo, '.worktrees/capsule-salvage', cap.ref, 'autopsy.json')));
      } else {
        assert.equal(result.ok, true, result.summary); assert.ok(driver.handoff(cap.ref));
        assert.deepEqual(result.code, delivered!);
        const code = JSON.parse(readFileSync(join(driver.handoff(cap.ref)!.artifactsDir, CODE_RECEIPT), 'utf8'));
        assert.throws(() => validateCodeDeliverable({ ...code, files: ['invented'] }, base, args => git(repo, args)), /touched files/);
        assert.throws(() => validateCodeDeliverable({ ...code, tests: { ...code.tests, head: base } }, base, args => git(repo, args)), /test receipt/);
        assert.throws(() => validateCodeDeliverable({ ...code, branch: 'missing' }, base, args => git(repo, args)));
        parts.push({ part: member, units: [member], outcome: 'done', files: code.files, base, evidence: ['fixture'], code });
      }
    }
    const input = { context: { parts, units: ['first', 'second'], aggregate: { merge: ['files'], checks: [{ check: 'all-parts-done', onFail: 'needs-human' }] }, codeUnion: { repo, base, branch: 'union/result' } } };
    const result = await organAggregateHandler({ input } as Parameters<InProcessHandler>[0]);
    assert.equal(result.outcome, 'done', JSON.stringify(result));
    const candidate = (result.result as { candidate: { head: string; prCandidates: unknown[] } }).candidate;
    assert.equal(candidate.prCandidates.length, 1);
    assert.equal(git(repo, ['show', `${candidate.head}:first.txt`]), 'first');
    assert.equal(git(repo, ['show', `${candidate.head}:second.txt`]), 'second');
    for (const p of parts) git(repo, ['merge-base', '--is-ancestor', p.code.head, candidate.head]);
    assert.equal(git(repo, ['branch', '--show-current']), 'main');
    ctx.recorder.event('union.code', { head: candidate.head, members: parts.length, prCandidates: candidate.prCandidates.length, failed: 'empty', autopsy: true });
    return { ok: true };
  },
}];
