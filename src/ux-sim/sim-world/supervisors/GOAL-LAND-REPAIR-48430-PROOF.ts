import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultLandDeps } from '../../../cli/land-graph-cli.js';
import { gitAt } from '../../../git-fs/smart-run.js';
import { fileDeskStore, submit } from '../../../kit/gate-desk/index.js';
import { loadJobKinds, runPregateLightJob } from '../../../kit/gate-desk/live.js';
import { findSameHeadPregateReceipt } from '../../../kit/receipt/index.js';
import { boardingEnvelope, livePaths } from '../../../land-graph/train/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-48430-PROOF',
  title: 'Only the repaired head receives an actual pregate receipt that can board',
  async run(ctx) {
    const root = ctx.universeRoot;
    const now = Date.now();
    const git = gitAt(root);
    const run = (...args: string[]) => {
      const result = git(args);
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim();
    };
    run('init', '-qb', 'main');
    run('config', 'user.name', 'Train fixture');
    run('config', 'user.email', 'train@example.test');
    writeFileSync(join(root, 'README.md'), 'isolated pregate fixture\n');
    writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { 'test:deterministic': 'bun test' } }));
    mkdirSync(join(root, 'scripts/ratchets'), { recursive: true });
    writeFileSync(join(root, 'scripts/ratchets/fixture.test.ts'), "import { test, expect } from 'bun:test'; test('fixture repository exists', () => expect(Bun.file('README.md').size).toBeGreaterThan(0));\n");
    run('add', 'README.md', 'package.json', 'scripts/ratchets/fixture.test.ts');
    run('commit', '-qm', 'Fixture base');
    const base = run('rev-parse', 'HEAD');
    run('update-ref', 'refs/remotes/origin/main', base);
    mkdirSync(join(root, 'src'), { recursive: true });
    const desk = fileDeskStore(join(root, 'desk'));
    const kinds = loadJobKinds();
    const paths = { ...livePaths({ ...process.env, LAND_TRAIN_REPO: root }), stateRoot: root, seatState: root };
    const deps = defaultLandDeps({ stateRoot: root,
      receipt: (pr, head) => findSameHeadPregateReceipt(root, pr, head),
      reviewHold: () => ({ admit: true, via: 'clear', why: 'Fixture review passed' }),
    });
    const runHeadPregate = (head: string) => {
      const queued = submit(desk, kinds, { kind: 'pregate-light', by: 'SIM', params: { pr: '48430', head } }, now).job;
      const job = { ...queued, status: 'running' as const, host: 'fixture' };
      let executions = 0;
      const outcome = runPregateLightJob(job, {
        stateRoot: root, seatState: root, timeoutMs: 30_000, now: () => now,
        ensureCommit: (_pr, candidate) => ({ ok: candidate === run('rev-parse', 'HEAD') }),
        ratchet: { tests: ['scripts/ratchets/fixture.test.ts'], timeoutSec: 30, onMissing: 'fail' },
        runRemote: (_candidate, script, timeoutMs) => {
          executions++;
          const started = Date.now();
          const child = spawnSync(process.execPath, ['-e', script], {
            cwd: root, encoding: 'utf8', timeout: timeoutMs, env: { ...process.env, HOME: root },
          });
          return { kind: 'done', rc: child.status ?? 1, stdout: child.stdout ?? '', stderr: child.stderr ?? '', ms: Date.now() - started };
        },
      });
      assert.equal(executions, 1, 'the generated pregate script must execute once in the isolated repository');
      if (!('rc' in outcome)) throw new Error(`isolated pregate did not finish: ${JSON.stringify(outcome)}`);
      return outcome;
    };
    const commit = (content: string) => {
      writeFileSync(join(root, 'src', 'Verify.cs'), content);
      run('add', 'src/Verify.cs');
      run('commit', '-qm', 'Update placement');
      return run('rev-parse', 'HEAD');
    };
    const brokenHead = commit('<<<<<<< HEAD\npublic static class Verify { }\n=======\npublic static class Verify { }\n>>>>>>> branch\n');
    const broken = runHeadPregate(brokenHead);
    assert.equal(broken.rc, 1, `broken head pregate result: ${JSON.stringify(broken)}`);
    const red = findSameHeadPregateReceipt(root, 48430, brokenHead, { lane: 'PREGATE-RED' });
    assert.ok(red, 'the pregate path must persist its RED receipt for the broken head');
    const redBody = JSON.parse(readFileSync(join(red.dir, 'receipt.json'), 'utf8')) as { head: string; steps: { name: string; exit: number }[] };
    assert.equal(redBody.head, brokenHead, `red receipt head: ${JSON.stringify({ actual: redBody.head, expected: brokenHead })}`);
    assert.deepEqual(redBody.steps.map(step => step.name), ['diff-check', 'public-imports', 'ratchet']);
    assert.equal(redBody.steps[0]?.exit, 2, `red diff-check: ${JSON.stringify(redBody.steps)}`);
    const blocked = boardingEnvelope(deps, paths, { number: 48430, head: brokenHead, base: 'main', draft: false,
      state: 'OPEN', title: 'Gate placement', author: 'fixture', files: ['src/Verify.cs'] });
    assert.equal(blocked.lane, 'receipt', `broken head must not board: ${JSON.stringify(blocked)}`);
    ctx.recorder.event('train.boarding', { head: brokenHead, lane: blocked.lane, pregate: redBody.steps });

    const fixedHead = commit('public static class Verify { }\n');
    const fixed = runHeadPregate(fixedHead);
    assert.equal(fixed.rc, 0, `fixed head pregate result: ${JSON.stringify(fixed)}`);
    const green = findSameHeadPregateReceipt(root, 48430, fixedHead);
    assert.ok(green, 'the pregate path must persist a GREEN receipt for the repaired head');
    const greenBody = JSON.parse(readFileSync(join(green.dir, 'receipt.json'), 'utf8')) as { head: string; status: string; steps: { name: string; exit: number }[] };
    assert.equal(greenBody.head, fixedHead, `green receipt head: ${JSON.stringify({ actual: greenBody.head, expected: fixedHead })}`);
    assert.equal(greenBody.status, 'LIGHT_PASS_NOT_FULL_GATE', `green receipt status: ${JSON.stringify(greenBody)}`);
    assert.deepEqual(greenBody.steps.map(step => step.name), ['diff-check', 'public-imports', 'ratchet']);
    assert.equal(greenBody.steps[0]?.exit, 0, `green diff-check: ${JSON.stringify(greenBody.steps)}`);
    const admitted = boardingEnvelope(deps, paths, { number: 48430, head: fixedHead, base: 'main', draft: false,
      state: 'OPEN', title: 'Gate placement', author: 'fixture', files: ['src/Verify.cs'] });
    assert.equal(admitted.lane, 'board', `fixed head boarding result: ${JSON.stringify(admitted)}`);
    assert.equal(admitted.receipt, green.dir, `boarded receipt path: ${JSON.stringify({ actual: admitted.receipt, expected: green.dir })}`);
    ctx.recorder.event('train.boarding', { head: fixedHead, lane: admitted.lane, pregate: greenBody.steps, receipt: green.dir });
    return { ok: true };
  },
}];
