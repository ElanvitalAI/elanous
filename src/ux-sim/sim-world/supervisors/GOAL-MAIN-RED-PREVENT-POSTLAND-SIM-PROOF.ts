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
  async run(ctx) {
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
      put('base.test.ts', "import { test } from 'bun:test'; test('base', () => {});");
      for (const file of [policy, resolver, 'scripts/ratchets/path-required-scenes.ts', 'graphs/policies/pregate-light.yaml']) put(file, readFileSync(join(root, file), 'utf8'));
      put('graphs/policies/path-required-scenes.yaml', 'schema: 1\nrules:\n  - id: dummy\n    paths: [never-matches/]\n    scenes: [base.test.ts]\n');
      const left = 'graphs/policies/liaison-map.yaml', right = 'graphs/policies/review-mix.yaml';
      const suites = ['src/kit/liaison/liaison.test.ts', 'src/kit/liaison/rnr.test.ts',
        'src/ux-sim/sim-world/supervisors/review-loop.test.ts', 'src/ux-sim/sim-world/supervisors/liaison-map.test.ts',
        'src/ux-sim/sim-world/supervisors/rnr-map.test.ts', 'graphs/loop-agents/guardian/rnr-lint.test.ts'];
      for (const file of suites) put(file, `import { test, expect } from 'bun:test';
        test('combined conflict', () => {
          require('node:fs').appendFileSync(process.env.HOME + '/seen', '${file}\\n');
          expect(require('node:fs').existsSync('${left}') && require('node:fs').existsSync('${right}')).toBe(false);
        });`);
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
  },
}];
