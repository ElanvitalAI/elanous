import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runHostPathLiteralsGate } from '../../../../scripts/ratchets/host-path-literals.js';
import { hostPath, hostPathAbsolute } from '../../../worker/host-layout.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOST-PATH-LITERALS-RATCHET-GIT',
  title: 'Reject new home literals and accept hostPath on the existing baseline',
  async run({ universeRoot, recorder }) {
    const cwd = join(universeRoot, 'repo');
    const home = join(universeRoot, 'home');
    for (const dir of [home, join(cwd, 'src'), join(cwd, 'graphs/policies')]) mkdirSync(dir, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', args, { cwd, env: { ...process.env, HOME: home } });
    git('init', '-q');
    writeFileSync(join(cwd, 'graphs/policies/elan-workdir.yaml'), 'host_layout:\n  root: ~/elanous\n  tool_dotdirs: [.claude]\n');
    const file = join(cwd, 'src/cache.ts');
    const legacy = "const old = join(homedir(),'legacy');\n";
    writeFileSync(file, legacy);
    git('add', '.');
    git('-c', 'user.name=SimKit', '-c', 'user.email=sim@localhost', 'commit', '-qm', 'baseline');
    const logs: string[] = [];
    const gate = () => runHostPathLiteralsGate({ cwd, base: 'HEAD', log: line => logs.push(line) });
    const baseline = gate();
    writeFileSync(file, legacy + "const path = join(homedir(),'new-bench');\n");
    const rejected = gate();
    writeFileSync(file, legacy + "const path = hostPath('cache',{id:'new-bench'});\n");
    const routed = gate();
    const path = hostPathAbsolute(hostPath('cache', { id: 'new-bench' }), home);
    writeFileSync(join(cwd, 'graphs/cache.yaml'), 'path: $HOME/new-bench\n');
    const graph = gate();
    recorder.event('host-path-literals.checked', { baseline, rejected, routed, graph, path, logs });
    return baseline === 0 && rejected === 1 && routed === 0 && graph === 1 &&
      logs.some(line => line.includes('src/cache.ts:2:')) && logs.some(line => line.includes('graphs/cache.yaml:1:')) &&
      path === join(home, 'elanous/cache/new-bench')
      ? { ok: true }
      : { ok: false, diff: JSON.stringify({ baseline, rejected, routed, graph, path, logs }) };
  },
}];
