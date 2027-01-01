import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runHostPathLiteralsGate } from '../../../../scripts/ratchets/host-path-literals.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-A3CE090934F0D2A8FA6A47CE-PROOF',
  title: 'Worktree host path ratchet proof',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'worktree');
    mkdirSync(join(root, 'graphs/policies'), { recursive: true });
    mkdirSync(join(root, 'src'), { recursive: true });
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
    git('init', '-q');
    git('config', 'user.name', 'Sim');
    git('config', 'user.email', 'sim@example.invalid');
    writeFileSync(join(root, 'graphs/policies/elan-workdir.yaml'), 'host_layout:\n  root: ~/elanous\n  tool_dotdirs: []\n');
    writeFileSync(join(root, 'src/unrelated.ts'), 'export const value = 1;\n');
    git('add', '.');
    git('commit', '-qm', 'baseline');
    writeFileSync(join(root, 'src/unrelated.ts'), 'export const value = 2;\n');
    const pathFile = join(root, 'src/path.ts');
    writeFileSync(pathFile, "const p = join(homedir(), 'new-bench');\n");
    const messages: string[] = [];
    const check = () => runHostPathLiteralsGate({ cwd: root, base: 'HEAD', log: line => messages.push(line) });
    const before = check();
    writeFileSync(pathFile, "const p = hostPath('evidence');\n");
    const after = check();
    const unrelated = readFileSync(join(root, 'src/unrelated.ts'), 'utf8');
    ctx.recorder.event('host-path-worktree.checked', { before, after, messages, unrelated });
    return before === 1 && after === 0 && messages.some(line => line.includes('src/path.ts:1:')) &&
      messages.includes('host-path-literals: ok') && unrelated === 'export const value = 2;\n'
      ? { ok: true }
      : { ok: false, diff: `before=${before} after=${after} messages=${JSON.stringify(messages)} unrelated=${JSON.stringify(unrelated)}` };
  },
}];
