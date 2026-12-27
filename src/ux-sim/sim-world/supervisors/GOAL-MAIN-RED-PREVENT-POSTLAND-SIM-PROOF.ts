import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const worker = join(root, 'seat-state/OP/tools/enqueue-ratchet-remote.sh');
const policy = 'graphs/policies/land-train-suites.yaml';
const resolver = 'scripts/ratchets/always-ratchets.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-RED-PREVENT-POSTLAND-SIM-PROOF',
  title: 'Two individually green changes fail together in the remote train checkout',
  run: trainScene(false),
}];

export function trainScene(checkPatterns: boolean): SimWorldScenario['run'] {
  return async ctx => {
    const home = mkdtempSync(join(ctx.universeRoot, 'combined-'));
    try {
      const cwd = join(home, 'source/elanous-agent');
      // Keep the fixture isolated even when Next declares NODE_ENV mandatory.
      const env = { HOME: home, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1' } as unknown as NodeJS.ProcessEnv;
      const put = (file: string, body: string) => {
        mkdirSync(dirname(join(cwd, file)), { recursive: true });
        writeFileSync(join(cwd, file), body);
      };
      const git = (...args: string[]) => execFileSync('git', args, { cwd, env, timeout: 5000, encoding: 'utf8' }).trim();
      const commit = () => {
        git('add', '.');
        git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture');
        return git('rev-parse', 'HEAD');
      };
      mkdirSync(join(home, '.bun/bin'), { recursive: true });
      symlinkSync(process.execPath, join(home, '.bun/bin/bun'));
      symlinkSync(join(root, 'node_modules'), join(home, 'node_modules'));
      put('package.json', '{"scripts":{"test:deterministic":"bun test"}}');
      put('graphs/policies/always-ratchets.yaml', 'schema: 1\ntests:\n  - base.test.ts\n');
      put('graphs/policies/path-required-scenes.yaml', 'schema: 1\nrules:\n  - id: dummy\n    paths: [unused/]\n    scenes: [base.test.ts]\n');
      put('base.test.ts', "import { test } from 'bun:test'; test('base', () => {});");
      for (const file of [policy, resolver, 'scripts/ratchets/path-required-scenes.ts', 'graphs/policies/pregate-light.yaml']) put(file, readFileSync(join(root, file), 'utf8'));
      const left = 'graphs/policies/liaison-map.yaml', right = 'graphs/policies/review-mix.yaml';
      const suites = ['src/kit/liaison/liaison.test.ts', 'src/kit/liaison/rnr.test.ts',
        'src/ux-sim/sim-world/supervisors/review-loop.test.ts', 'src/ux-sim/sim-world/supervisors/liaison-map.test.ts',
        'src/ux-sim/sim-world/supervisors/rnr-map.test.ts', 'graphs/loop-agents/guardian/rnr-lint.test.ts'];
      for (const file of suites) put(file, `import { test, expect } from 'bun:test';
        test('combined conflict', () => {
          require('node:fs').appendFileSync(process.env.HOME + '/seen', '${file}\\n');
          expect(require('node:fs').existsSync('${left}') && require('node:fs').existsSync('${right}')).toBe(false);
        });`);
      const pipeline = 'graphs/contracts/pipeline.yaml';
      const accounts = 'graphs/policies/llm/accounts.yaml';
      const review = suites[2]!;
      // Real tracked witnesses for every input, independent of the policy under test.
      for (const path of [pipeline, accounts, 'graphs/policies/liaison-support.yaml', 'graphs/policies/review.yaml',
        'graphs/loop-agents/review-loop/agent.yaml', 'src/org/map.ts', 'src/kit/review-mix/live.ts',
        'src/kit/resource-facts/llm-pack.ts', 'src/loop-agent/live.ts']) put(path, '');
      if (checkPatterns) {
        put(review, "import {test} from 'bun:test'; test('baseline review failure', () => { throw Error('existing'); });");
        put(suites[0]!, `import {test,expect} from 'bun:test';
          test('pipeline contract', () => expect(require('node:fs').readFileSync('${pipeline}','utf8')).not.toBe('broken'));`);
      }
      git('init', '-q', '-b', 'main');
      git('remote', 'add', 'origin', '.');
      const main = commit();
      git('switch', '-q', '--detach');
      const measure = (head: string) => {
        const bundle = join(home, 'train.bundle');
        git('update-ref', 'refs/op-ratchet-preflight/train', head);
        git('bundle', 'create', bundle, 'refs/op-ratchet-preflight/train');
        writeFileSync(join(home, 'seen'), '');
        const run = spawnSync('bash', [worker, '7', head, main, bundle, '90', '1', '60', '180'],
          { cwd, env, encoding: 'utf8', timeout: 15000 });
        const seen = readFileSync(join(home, 'seen'), 'utf8').trim().split('\n');
        ctx.recorder.event('train.ratchet', { head, rc: run.status, seen, row: run.stdout.trim() });
        return { rc: run.status, row: run.stdout, seen, err: run.stderr };
      };
      if (checkPatterns) {
        const baseline = spawnSync(process.execPath, ['test', review], { cwd, env, encoding: 'utf8', timeout: 5000 });
        put(pipeline, 'healthy');
        const clean = measure(commit());
        put(pipeline, 'broken');
        const regression = measure(commit());
        git('switch', '-q', '--detach', main);
        put(accounts, 'changed');
        const related = measure(commit());
        const yaml = readFileSync(join(cwd, policy), 'utf8');
        put(policy, yaml.replace('src/loop-agent/**', 'src/typo/**'));
        const typo = measure(commit());
        put(policy, yaml.replace('src/org/**', '../src/org/**'));
        const unsafe = measure(commit());
        put(policy, yaml.replace('rnr-map.test.ts', 'missing.test.ts'));
        const dormant = measure(commit());
        if (baseline.status !== 1 || !baseline.stderr.includes('(fail) baseline review failure') ||
            clean.rc !== 0 || !clean.seen.includes(suites[1]!) ||
            regression.rc !== 1 || !regression.row.includes('pipeline contract') ||
            related.rc !== 1 || !related.row.includes('baseline review failure') ||
            typo.rc !== 2 || !typo.err.includes('unmatched train input') ||
            unsafe.rc !== 2 || !unsafe.err.includes('invalid train input') ||
            dormant.rc !== 2 || !dormant.err.includes('missing.test.ts'))
          return simWorldFailure(JSON.stringify({ clean, regression, related, typo, unsafe, dormant }), 'incorrect train coverage');
        return { ok: true };
      }
      put(left, 'a');
      const a = measure(commit());
      git('switch', '-q', '--detach', main);
      put(right, 'b');
      const b = measure(commit());
      put(left, 'a');
      const both = measure(commit());
      put(policy, '[]');
      const missing = measure(commit());
      if (a.rc !== 0 || b.rc !== 0 || both.rc !== 1 || !both.row.includes('result=failed')
        || !suites.every(file => both.seen.includes(file)) || missing.rc !== 2
        || !missing.row.includes('result=unmeasured reason=always-ratchets-resolve-failed'))
        return simWorldFailure(JSON.stringify({ a, b, both, missing }), 'unexpected train verdict');
      return { ok: true };
    } finally { rmSync(home, { recursive: true, force: true }); }
  };
}
