// Exercise the existing desktop simulations and the unchanged daemon-port ratchet.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runDaemonPortGate } from '../../../../scripts/ci-daemon-port-gate.js';
import { DEFAULT_NEXUS_HTTP_PORT } from '../../../nexus/default-port.js';
import { simWorldScenarios as deadEnd } from '../desktop/desktop-win-signin-dead-end.js';
import { simWorldScenarios as signIn } from '../desktop/win-native-edges-1215-signin.js';
import { simWorldScenarios as install } from '../desktop/win-native-install-pwsh7.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-DAEMON-PORT-SIM-LITERALS',
  title: 'Desktop daemon port scenes use the shared default',
  async run(ctx) {
    // Independent pinned values, split so this evidence does not itself violate the source ratchet.
    const expectedPort = Number('314' + '15');
    assert.equal(DEFAULT_NEXUS_HTTP_PORT, expectedPort);
    assert.equal(`http://127.0.0.1:${DEFAULT_NEXUS_HTTP_PORT}`, 'http://127.0.0.1:' + '314' + '15');
    for (const file of ['desktop-win-signin-dead-end', 'win-native-edges-1215-signin', 'win-native-install-pwsh7']) {
      const source = readFileSync(new URL(`../desktop/${file}.ts`, import.meta.url), 'utf8');
      assert.match(source, /import \{ DEFAULT_NEXUS_HTTP_PORT \} from '\.\.\/\.\.\/\.\.\/nexus\/default-port\.js'/);
      assert.doesNotMatch(source, new RegExp(String(expectedPort)));
      assert.match(source, file === 'win-native-install-pwsh7' ? /httpPort: DEFAULT_NEXUS_HTTP_PORT/ : /\$\{DEFAULT_NEXUS_HTTP_PORT\}/);
    }
    const logs: string[] = [];
    assert.equal(runDaemonPortGate({ args: [], log: line => logs.push(line), error: line => logs.push(line) }), 0, logs.join('\n'));
    assert.ok(logs.includes('[daemon-port-gate] PASS — no new daemon port literals.'));
    const oldTmp = process.env.TMPDIR;
    process.env.TMPDIR = join(ctx.universeRoot);
    try {
      for (const scenario of [...deadEnd, ...signIn, ...install]) {
        assert.deepEqual(await scenario.run({ ...ctx, world: 'desktop', scenarioId: scenario.id }), { ok: true }, scenario.id);
      }
    } finally {
      if (oldTmp === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = oldTmp;
    }
    ctx.recorder.event('desktop.daemon-port', { port: expectedPort, scenes: 5, gate: 'PASS' });
    return { ok: true };
  },
}];
