// POST-LAND-CORE-51762: the repaired union scene enters through the captain and executes the submitted Pod command.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as unionScenes } from '../supervisors/UNION-MEMBER-TA-POD.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-51762-PROOF',
  title: 'TA Pod execution and captain handoff survive the reported review regressions',
  async run(ctx) {
    const union = unionScenes.find(scene => scene.id === 'UNION-MEMBER-TA-POD');
    assert.ok(union);
    let result: unknown;
    const recorder = new Proxy(ctx.recorder, {
      get(target, property, receiver) {
        if (property === 'event') return (name: string, data: unknown) => {
          if (name === 'union.ta-pod') result = data;
          return target.event(name, data as Record<string, unknown>);
        };
        return Reflect.get(target, property, receiver);
      },
    });
    // The existing real-entry scene checks both the light refusal and a failed Pod,
    // as well as the heavy Pod's command, branch, brain and cleanup.
    assert.equal((await union.run({ ...ctx, recorder })).ok, true);
    const observed = result as { end: { verdict: string; code?: { branch: string; base: string; head: string; files: string[]; tests: { head: string; command: string; exitCode: number; receipt: string } }; selectedBrain: string }; launched: number; leftPods: number };
    assert.equal(observed.end.verdict, 'done');
    assert.equal(observed.end.selectedBrain, 'sim-model');
    assert.equal(observed.launched, 1);
    assert.equal(observed.leftPods, 0);
    const code = observed.end.code;
    assert.ok(code, 'captain must receive the Pod code receipt');
    assert.deepEqual(code.files, ['part']);
    assert.equal(code.tests.command, 'grep done part');
    assert.equal(code.tests.exitCode, 0);
    assert.equal(code.tests.receipt, '1');
    assert.equal(code.tests.head, code.head);
    assert.notEqual(code.head, code.base);
    const origin = join(ctx.universeRoot, 'ta-pod', 'origin.git');
    assert.equal(execFileSync('git', ['-C', origin, 'show', `${code.head}:part`], { encoding: 'utf8' }), 'done\n');
    assert.equal(execFileSync('git', ['-C', origin, 'rev-parse', `refs/heads/${code.branch}`], { encoding: 'utf8' }).trim(), code.head);

    // Reproduce the old echo-only command in an isolated clone: it cannot create
    // either a changed head or a code receipt, even though its exit status is zero.
    const probe = join(ctx.universeRoot, 'echo-probe');
    execFileSync('git', ['clone', '-q', origin, probe]);
    execFileSync('git', ['-C', probe, 'checkout', '-q', code.base]);
    const outbox = join(ctx.universeRoot, 'echo-outbox');
    mkdirSync(outbox);
    assert.equal(execFileSync('sh', ['-c', 'echo "ta-pod slice" && exit 0'], { cwd: probe, encoding: 'utf8', env: { ...process.env, HOME: outbox } }), 'ta-pod slice\n');
    assert.equal(execFileSync('git', ['-C', probe, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), code.base);
    assert.equal(execFileSync('git', ['-C', probe, 'status', '--porcelain'], { encoding: 'utf8' }), '');
    assert.equal(existsSync(join(outbox, 'outbox', 'code-deliverable.json')), false);
    assert.equal(readFileSync(join(probe, 'part'), 'utf8'), 'base\n');
    return { ok: true };
  },
}];
