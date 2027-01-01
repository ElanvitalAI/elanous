import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runDaemonPortGate } from '../../../../scripts/ci-daemon-port-gate.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-5B711C4E4D-REST-U1',
  title: 'Simulation assertions are scanned as source',
  async run(ctx) {
    const root = ctx.universeRoot;
    const dir = join(root, 'src/ux-sim/sim-world/fleet');
    mkdirSync(dir, { recursive: true });
    mkdirSync(join(root, 'scripts'), { recursive: true });
    writeFileSync(join(root, 'scripts/daemon-port-baseline.txt'), '# empty baseline\n');
    const literal = '314' + '15';
    writeFileSync(join(dir, 'assertions.test.ts'), `assert.equal(port, ${literal});\n`);
    writeFileSync(join(dir, 'comments.ts'), `// assert.equal(port, ${literal});\n`);
    const run = () => {
      const messages: string[] = [];
      const status = runDaemonPortGate({ cwd: root, args: [], log: s => messages.push(s), error: s => messages.push(s) });
      return { status, messages: messages.join('\n') };
    };
    const clean = run();
    if (clean.status !== 0) return { ok: false, diff: `test and comment exclusions failed: ${clean.messages}` };
    writeFileSync(join(dir, 'assertions.ts'), `assert.equal(port, ${literal});\n`);
    for (const observed of [run(), run()]) {
      if (observed.status !== 1 || !observed.messages.includes('src/ux-sim/sim-world/fleet/assertions.ts:1:') || !observed.messages.includes('[daemon-port-gate] FAIL')) {
        return { ok: false, diff: `simulation assertion was not rejected: ${JSON.stringify(observed)}` };
      }
    }
    ctx.recorder.event('daemon-port.sim-assertion', { clean: clean.status, rejection: 1 });
    return { ok: true };
  },
}];
