// FLEET-CAPSULE-DROPS-NEW-POLICY-YAML — a test-read policy must reach the capsule commit.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { commitWorktree } from '../../../self-implement/seams.js';
import type { SimWorldScenario } from '../types.js';

function git(cwd: string, args: string[]): string {
  return execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false',
    '-c', 'user.name=SimKit', '-c', 'user.email=simkit@example.invalid', ...args],
  { cwd, encoding: 'utf8' }).trim();
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-CAPSULE-DROPS-NEW-POLICY-YAML',
  title: 'Fleet capsule commits new policy YAML used by tests',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'capsule');
    mkdirSync(join(repo, 'graphs', 'policies'), { recursive: true });
    git(repo, ['init', '-q', '-b', 'main']);
    git(repo, ['config', 'user.name', 'SimKit']);
    git(repo, ['config', 'user.email', 'simkit@example.invalid']);
    writeFileSync(join(repo, 'README.md'), 'base\n');
    git(repo, ['add', 'README.md']);
    git(repo, ['commit', '-qm', 'base']);

    // The fixture test consumes the new YAML before the capsule is committed.
    const policy = 'graphs/policies/fleet-fresh.yaml';
    writeFileSync(join(repo, policy), 'capsule: present\n');
    writeFileSync(join(repo, 'policy.test.ts'), "import { readFileSync } from 'node:fs';\nreadFileSync('graphs/policies/fleet-fresh.yaml', 'utf8');\n");
    const testRead = readFileSync(join(repo, policy), 'utf8');
    const included = commitWorktree(repo, 'fix: include new policy');
    const committedNames = git(repo, ['show', '--format=', '--name-only', 'HEAD']).split('\n');
    const committedYaml = git(repo, ['show', 'HEAD:graphs/policies/fleet-fresh.yaml']);

    // A local ignore rule makes add -A omit the test-read policy. The capsule must refuse it.
    writeFileSync(join(repo, '.gitignore'), 'graphs/policies/fleet-omitted.yaml\n');
    writeFileSync(join(repo, 'graphs/policies/fleet-omitted.yaml'), 'capsule: omitted\n');
    writeFileSync(join(repo, 'omitted.test.ts'), "import { readFileSync } from 'node:fs';\nreadFileSync('graphs/policies/fleet-omitted.yaml', 'utf8');\n");
    const omittedRead = readFileSync(join(repo, 'graphs/policies/fleet-omitted.yaml'), 'utf8');
    const refused = commitWorktree(repo, 'fix: refuse missing policy');
    const omittedFromHead = git(repo, ['ls-tree', '-r', '--name-only', 'HEAD']).split('\n').includes('graphs/policies/fleet-omitted.yaml');

    ctx.recorder.event('capsule.policy-commit', { included: included.ok, refused: !refused.ok });
    const checks = [
      [testRead === 'capsule: present\n', 'fixture test did not read the new policy'],
      [included.ok, `capsule commit failed: ${included.out}`],
      [committedNames.includes('graphs/policies/fleet-fresh.yaml'), 'new YAML absent from capsule commit'],
      [committedNames.includes('policy.test.ts'), 'policy-consuming test absent from capsule commit'],
      [committedYaml === 'capsule: present', 'committed YAML has unexpected content'],
      [omittedRead === 'capsule: omitted\n', 'negative fixture did not read its policy'],
      [!refused.ok && refused.out.includes('graphs/policies/fleet-omitted.yaml'), 'capsule did not fail for omitted YAML'],
      [!omittedFromHead, 'negative fixture unexpectedly committed the omitted YAML'],
    ] as const;
    const failure = checks.find(([ok]) => !ok);
    return failure ? { ok: false, diff: failure[1], reason: failure[1] }
      : { ok: true, reason: 'Test-read new YAML is in the capsule commit; an omitted policy fails the capsule.' };
  },
}];
