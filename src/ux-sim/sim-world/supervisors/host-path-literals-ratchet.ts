import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runHostPathLiteralsGate } from '../../../../scripts/ratchets/host-path-literals.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOST-PATH-LITERALS-RATCHET',
  title: 'Reject new home path literals',
  async run({ recorder, universeRoot }) {
    // A disposable repository models a worktree, including unrelated PR changes.
    const root = join(universeRoot, 'host-path-worktree');
    mkdirSync(join(root, 'graphs/policies'), { recursive: true });
    mkdirSync(join(root, 'src'), { recursive: true });
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
    git('init', '-q');
    git('config', 'user.name', 'Sim');
    git('config', 'user.email', 'sim@example.invalid');
    writeFileSync(join(root, 'graphs/policies/elan-workdir.yaml'), "host_layout:\n  root: ~/elanous\n  tool_dotdirs: []\n");
    writeFileSync(join(root, 'src/unrelated.ts'), 'export const value = 1;\n');
    git('add', '.');
    git('commit', '-qm', 'baseline');
    const unrelated = 'export const value = 2;\n';
    writeFileSync(join(root, 'src/unrelated.ts'), unrelated);
    const worktree = runHostPathLiteralsGate({ cwd: root, base: 'HEAD', log: () => {} });
    const preserved = readFileSync(join(root, 'src/unrelated.ts'), 'utf8') === unrelated;
    const diff = (line: string) => `+++ b/src/example.ts\n@@ -0,0 +1 @@\n+${line}\n`;
    const quiet = () => {};
    const baseline = runHostPathLiteralsGate({ diff: '', log: quiet });
    const rejected = runHostPathLiteralsGate({ diff: diff("join(homedir(),'new-bench')"), log: quiet });
    const routed = runHostPathLiteralsGate({ diff: diff("hostPath('evidence')"), log: quiet });
    recorder.event('host-path-literals.checked', { baseline, rejected, routed });
    return baseline === 0 && rejected === 1 && routed === 0 && worktree === 0 && preserved
      ? { ok: true }
      : { ok: false, diff: `baseline=${baseline} rejected=${rejected} routed=${routed} worktree=${worktree} preserved=${preserved}` };
  },
}];
