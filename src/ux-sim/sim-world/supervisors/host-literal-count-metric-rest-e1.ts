import { scanHostPathSource } from '../../../../scripts/ci-host-path-literal-gate.js';
import { findHostPathLiterals } from '../../../../scripts/ratchets/host-path-literals.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOST-LITERAL-COUNT-METRIC-REST-E1',
  title: 'Documentation and comments do not inflate host literal counts',
  async run(ctx) {
    const home = ['', 'home', 'example', 'work'].join('/');
    const src = `const a = '${home}'; // ${home}\n/* ${home}\n${home}\n*/ const b = '${home}';`;
    const hits = scanHostPathSource(src, 'src/a.ts');
    if (hits.length !== 2) return simWorldFailure(`absolute code hits: ${hits.length}, expected 2`);
    const files = {
      'docs/example.md': { before: '', after: 'Example ~/sample' },
      'scripts/example.sh': { before: '', after: 'echo ok # ~/sample\necho "$HOME/real" # ~/other' },
    };
    const relative = findHostPathLiterals('', [], files);
    if (relative.length !== 1 || relative[0]?.text !== '$HOME/real') return simWorldFailure(JSON.stringify(relative));
    ctx.recorder.event('host-literal-count', { absolute: hits.length, relative: relative.length });
    return { ok: true };
  },
}];
