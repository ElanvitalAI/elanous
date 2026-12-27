import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { healServers } from '../../../guardian/heal-servers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Synthetic commands synchronize through a barrier; this does not measure a reachable server.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-52273-REST-REMAINING-REST-REMAINING-REST-REMAINING',
  title: 'Server steps start together through healServers',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'heal-servers');
    mkdirSync(dir, { recursive: true });
    const script = join(dir, 'step.sh');
    writeFileSync(script, `cd "$1"\ntouch "$2"\nuntil [ -f host-room ] && [ -f guardian-host-sanity ] && [ -f host-room-list ]; do sleep 0.1; done\necho '{"outcome":"ok"}'\n`);
    const names = ['host-room', 'guardian-host-sanity', 'host-room-list'];
    const recipes = Object.fromEntries(names.map(name => [name, { command: `sh "$SCENE_SCRIPT" "$SCENE_DIR" ${name}`, timeout_ms: 10000 }]));
    writeFileSync(join(dir, 'recipes.yaml'), JSON.stringify(recipes));
    const start = performance.now();
    const result = await healServers(['host-room', 'guardian-host-sanity', 'host-room-list?'], dir, { ...process.env, SCENE_SCRIPT: script, SCENE_DIR: dir });
    const elapsed = performance.now() - start;
    ctx.recorder.event('heal.synthetic-cycle', { outcome: result.outcome, elapsedMs: elapsed, steps: result.steps });
    if (result.outcome !== 'ok' || names.some(name => result.steps[name]?.outcome !== 'ok') || elapsed >= 180000)
      return simWorldFailure('Synthetic cycle failed or exceeded three minutes');
    return { ok: true };
  },
}];
