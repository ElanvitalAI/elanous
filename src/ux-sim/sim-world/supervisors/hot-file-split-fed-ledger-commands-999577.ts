import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-FED-LEDGER-COMMANDS-999577',
  title: 'Fed health rejects invalid posts and keeps the isolated ledger empty',
  async run({ universeRoot, recorder }) {
    const entry = await Bun.file(new URL('../../../fed-state/fed-ledger-commands.ts', import.meta.url)).text();
    const edges = new Bun.Transpiler({ loader: 'ts' }).scanImports(entry);
    const delegates = edges.filter(e => e.kind === 'import-statement').map(e => e.path);
    const split = ['./fed-health-commands.js', './fed-terrain-commands.js', './world-phase-commands.js']
      .every(path => delegates.includes(path))
      && edges.filter(e => e.kind === 'dynamic-import').every(e => e.path === './fed-cli.js');
    if (!split) return { ok: false, diff: JSON.stringify(edges) };

    const health = (...args: string[]) => simCli(['--config-dir', universeRoot, 'fed', 'health', ...args], {
      mode: 'spawn',
      stateRoot: universeRoot,
      configRoot: universeRoot,
      allowPaths: [['fed', 'health', 'post'], ['fed', 'health', 'tail']],
    });
    const post = await health('post', 'invalid-kind');
    const tail = await health('tail', '--json');
    const rejected = post.exitCode === 2 && post.stderr.includes('fed health post: kind =');
    const empty = tail.exitCode === 0 && tail.stdout.trim() === '[]';
    recorder.event('fed.health.invalid-post', { delegates, rejected, empty });
    return rejected && empty ? { ok: true } : { ok: false, diff: JSON.stringify({ post, tail }) };
  },
}];
