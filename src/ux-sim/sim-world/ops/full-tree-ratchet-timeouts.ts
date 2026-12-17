import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runIsolationHardcodeGate } from '../../../../scripts/ci-isolation-hardcode-gate.js';
import { runHostPathLiteralsGate } from '../../../../scripts/ratchets/host-path-literals.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FULL-TREE-RATCHET-TIMEOUTS',
  title: 'Full-tree ratchets retain measured timeouts and reject violations',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const isolationTest = readFileSync(join(repo, 'scripts/ci-isolation-hardcode-gate.test.ts'), 'utf8');
    const hostTest = readFileSync(join(repo, 'scripts/ratchets/host-path-literals.test.ts'), 'utf8');
    const checks: Record<string, boolean> = {
      isolationTimeout: /const WHOLE_TREE_SCAN_TIMEOUT_MS = 60_000;[^\n]*#47147[^\n]*12\.6/.test(isolationTest) && /test\('the repository tree passes with no arguments, exactly as pr land runs it',[\s\S]*?args: \[\][\s\S]*?expect\(errors\)\.toEqual\(\[\]\);[\s\S]*?expect\(code\)\.toBe\(0\);\s*}, WHOLE_TREE_SCAN_TIMEOUT_MS\)/.test(isolationTest),
      hostTimeout: /const WHOLE_TREE_SCAN_TIMEOUT_MS = 60_000;[^\n]*#47147[^\n]*5\.0/.test(hostTest) && /test\('the current worktree obeys the host path ratchet', \(\) => \{\s*expect\(runHostPathLiteralsGate\(\)\)\.toBe\(0\);\s*}, WHOLE_TREE_SCAN_TIMEOUT_MS\)/.test(hostTest),
    };
    const root = join(ctx.universeRoot, 'fixture');
    mkdirSync(join(root, 'src'), { recursive: true });
    mkdirSync(join(root, 'graphs/policies'), { recursive: true });
    writeFileSync(join(root, 'graphs/policies/elan-workdir.yaml'), 'host_layout:\n  root: ~/.elanous\n');
    writeFileSync(join(root, 'src/example.ts'), 'export const safe = 1;\n');
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=SimKit', '-c', 'user.email=simkit@example.invalid', '-c', 'commit.gpgSign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: root, stdio: 'pipe' });
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('commit', '-qm', 'fixture');
    const quiet = () => {};
    const isolation = () => runIsolationHardcodeGate({ args: [], cwd: root, log: quiet, error: quiet });
    const host = () => runHostPathLiteralsGate({ cwd: root, base: 'HEAD', log: quiet });
    checks.cleanIsolation = isolation() === 0;
    checks.cleanHost = host() === 0;
    writeFileSync(join(root, 'src/example.ts'), `import { join } from 'node:path';\nimport { homedir } from 'node:os';\nexport const bad = join(homedir(), '${'.' + 'elanous'}', 'x');\nexport const badHost = join(homedir(), 'new-bench');\n`);
    checks.rejectIsolation = isolation() === 1;
    checks.rejectHost = host() === 1;
    ctx.recorder.event('ratchet.verdicts', checks);
    const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
    return failed.length ? { ok: false, reason: 'Ratchet checks failed', diff: failed.join(', ') } : { ok: true };
  },
}];
