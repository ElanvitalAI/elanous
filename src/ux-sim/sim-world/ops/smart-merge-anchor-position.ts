// Real git conflicts and a fake LLM: an unprovable own-change position must never reach the remote branch.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitAt } from '../../../git-fs/smart-run.js';
import { smartRefresh } from '../../../kit/smart-merge/smart-refresh.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SMART-MERGE-ANCHOR-POSITION',
  title: 'LLM merge anchor positions and ambiguous combinations fail closed',
  async run(ctx) {
    const filler = Array.from({ length: 30 }, (_, i) => `f${i}();\n`).join('');
    const base = `${filler}setup();\nrun();\ntail();\n`;
    const headFile = `${filler}setup();\nregister(x);\nrun();\ntail();\n`;
    const mainFile = `${filler}setup();\ngo();\ntail();\n`;
    const unique = `${filler}setup();\nregister(x);\ngo();\ntail();\n`;
    const cases = [
      { name: 'distant replacement', answer: `setup();\nregister(x);\n${mainFile}`, result: 'conflict', pushed: false },
      { name: 'two merged combinations', answer: `setup();\nregister(x);\n${unique}`, result: 'conflict', pushed: false },
      { name: 'two nearby anchor and PR combinations', answer: `${filler}setup();\nregister(x);\nsetup();\nregister(x);\ngo();\ntail();\n`, result: 'conflict', pushed: false },
      { name: 'unique near mapped position', answer: unique, result: 'merged', pushed: true },
      { name: 'two PR blocks dropped first', answer: 'setup();\ngo();\ntail();\nsetup();\nregister(x);\nend();\n', result: 'conflict', pushed: false, double: true },
      { name: 'two PR blocks both kept', answer: 'setup();\nregister(x);\ngo();\ntail();\nsetup();\nregister(x);\nend();\n', result: 'conflict', pushed: false, double: true },
    ];
    const checks: Array<{ reason: string; got: unknown; want: unknown }> = [];
    for (const [i, c] of cases.entries()) {
      const root = join(ctx.universeRoot, `git-${i}`); mkdirSync(root);
      const run = (dir: string, args: string[]) => {
        const r = gitAt(dir)(args);
        if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
        return r.stdout.trim();
      };
      const origin = join(root, 'origin.git'); const author = join(root, 'author'); const land = join(root, 'land');
      mkdirSync(origin); run(origin, ['init', '-q', '--bare', '-b', 'main']);
      run(root, ['clone', '-q', origin, author]);
      for (const [key, value] of [['user.name', 'Sim'], ['user.email', 'sim@example.invalid'], ['commit.gpgsign', 'false']]) run(author, ['config', key!, value!]);
      const commit = (content: string, message: string) => { writeFileSync(join(author, 'code.ts'), content); run(author, ['add', 'code.ts']); run(author, ['commit', '-q', '-m', message]); };
      run(author, ['checkout', '-q', '-b', 'main']); commit(c.double ? 'setup();\nrun();\ntail();\nsetup();\nend();\n' : base, 'base'); run(author, ['push', '-q', 'origin', 'main']);
      run(author, ['checkout', '-q', '-b', 'pr']); commit(c.double ? 'setup();\nregister(x);\nrun();\ntail();\nsetup();\nregister(x);\nend();\n' : headFile, 'PR'); const head = run(author, ['rev-parse', 'HEAD']); run(author, ['push', '-q', 'origin', 'pr']);
      run(author, ['checkout', '-q', 'main']); commit(c.double ? 'setup();\ngo();\ntail();\nsetup();\nend();\n' : mainFile, 'main'); run(author, ['push', '-q', 'origin', 'main']);
      run(root, ['clone', '-q', origin, land]);
      for (const [key, value] of [['user.name', 'Sim'], ['user.email', 'sim@example.invalid'], ['commit.gpgsign', 'false']]) run(land, ['config', key!, value!]);
      let calls = 0;
      const outcome = await smartRefresh({ repo: land, pr: 46943, head, branch: 'pr', lockDir: join(root, 'locks'), llm: async () => { calls++; return c.answer; } });
      const remoteHead = run(origin, ['rev-parse', 'refs/heads/pr']);
      checks.push({ reason: c.name, got: [outcome.result, remoteHead !== head, calls, 'card' in outcome && !!outcome.card], want: [c.result, c.pushed, 1, !c.pushed] });
    }
    for (const c of checks) ctx.recorder.event('done-when', { ...c, pass: JSON.stringify(c.got) === JSON.stringify(c.want) });
    const failed = checks.find(c => JSON.stringify(c.got) !== JSON.stringify(c.want));
    return failed ? { ok: false, reason: failed.reason, diff: JSON.stringify(checks) } : { ok: true };
  },
}];
