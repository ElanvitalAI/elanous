import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { healServers } from '../../../guardian/heal-servers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Synthetic commands synchronize through a barrier; this does not measure a reachable server.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-52273-REST-REMAINING-REST-REMAINING-REST-REMAINING',
  title: 'Server steps start together through healServers',
  async run(ctx) {
    const dir = mkdtempSync(join(ctx.universeRoot, 'heal-servers-'));
    const script = join(dir, 'step.sh');
    writeFileSync(script, `set -eu\ncd "$1"\nif [ "$2" = host-room-list ]; then [ "\${ELANOUS_ROOM_WAIT_FOR_TICK:-}" = 1 ]; else [ -z "\${ELANOUS_ROOM_WAIT_FOR_TICK:-}" ]; fi\ntouch "$2"\nuntil [ -f host-room ] && [ -f guardian-host-sanity ] && [ -f host-room-list ]; do sleep 0.1; done\necho '{"outcome":"ok"}'\n`);
    const names = ['host-room', 'guardian-host-sanity', 'host-room-list'];
    const recipes = Object.fromEntries(names.map(name => [name, { command: `sh "$SCENE_SCRIPT" "$SCENE_DIR" ${name}`, timeout_ms: 10000 }]));
    writeFileSync(join(dir, 'recipes.yaml'), JSON.stringify(recipes));
    const start = performance.now();
    const result = await healServers(['host-room', 'guardian-host-sanity', 'host-room-list?'], dir, { ...process.env, ELANOUS_ROOM_WAIT_FOR_TICK: '', SCENE_SCRIPT: script, SCENE_DIR: dir });
    const elapsed = performance.now() - start;
    ctx.recorder.event('heal.synthetic-cycle', { outcome: result.outcome, elapsedMs: elapsed, steps: result.steps });
    const observed = names.map(name => `${name}=${result.steps[name]?.outcome ?? 'missing'}${result.steps[name]?.why ? ` (${result.steps[name].why})` : ''}`).join(', ');
    const missing = names.filter(name => !result.steps[name]);
    const unexpected = Object.keys(result.steps).filter(name => !names.includes(name));
    if (missing.length || unexpected.length)
      return simWorldFailure(`Expected exactly the three named server steps; missing=${missing.join(',') || 'none'}, unexpected=${unexpected.join(',') || 'none'}`);
    if (result.outcome !== 'ok' || names.some(name => result.steps[name]?.outcome !== 'ok') || elapsed >= 180000)
      return simWorldFailure(`Expected all three concurrent steps and cycle outcome ok in under 180000ms; observed cycle=${result.outcome}, ${observed}, elapsedMs=${elapsed.toFixed(1)}`);
    const absentMarkers = names.filter(name => !existsSync(join(dir, name)));
    if (absentMarkers.length)
      return simWorldFailure(`Server barrier markers missing: ${absentMarkers.join(', ')}`);
    return { ok: true };
  },
}];
