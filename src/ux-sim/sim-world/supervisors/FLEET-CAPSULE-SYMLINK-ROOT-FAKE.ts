// SIM-WORLD supervisors · FLEET-CAPSULE-SYMLINK-ROOT-FAKE (0.4.23 P0).
// Done-when: the real capsule entry (capsuleProvenance) treats a stamp and a
// config dir as the same universe when they are one folder through a symlink
// (macOS /var → /private/var). A string compare of path.resolve alone reports
// them as different and the live brain is dropped (fake). Repair off = RED.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { capsuleProvenance } from '../../../worker/fleet-capsule-brain.js';
import { normRoot } from '../../../instance/resolve.js';
import type { SimWorldScenario } from '../types.js';

const LIVE = {
  ELANOUS_HARNESS_ENTRANCE: 'fleet-child-harness',
  ELANOUS_LLM_MODEL: 'hq:synthetic',
  ELANOUS_LLM_PROVIDER: 'hq-relay',
  ELANOUS_BRAIN_RELAY_URL: 'https://synthetic.invalid/relay',
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-CAPSULE-SYMLINK-ROOT-FAKE',
  title: 'A symlinked capsule root stays the same universe as its stamp (repair off is fake)',
  async run(ctx) {
    const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'fleet-symlink-root-')));
    try {
      const realRoot = join(scratch, 'real', '.elanous-test');
      mkdirSync(realRoot, { recursive: true });
      writeFileSync(join(realRoot, 'stamp'), 'live', 'utf8');
      const aliasParent = join(scratch, 'alias');
      mkdirSync(aliasParent, { recursive: true });
      const aliasRoot = join(aliasParent, '.elanous-test');
      symlinkSync(realRoot, aliasRoot);
      const stamp = normRoot(realRoot);
      const configDir = normRoot(aliasRoot);
      if (stamp === configDir) return { ok: false, diff: `fixture is not a symlink alias: ${stamp}` };
      if (realpathSync(stamp) !== realpathSync(configDir)) return { ok: false, diff: 'alias does not resolve to the stamp' };

      const kept = capsuleProvenance({ stage: 'implement', env: { ...LIVE, ELANOUS_STATE_DIR: stamp, ELANOUS_STATE_DIR_SOURCE: 'explicit' }, configDir, stateDir: stamp });
      if (!kept) return { ok: false, diff: `symlink root dropped the live brain: expected provenance, observed undefined (stamp=${stamp}, config=${configDir})` };

      const { ELANOUS_HARNESS_ENTRANCE: _entrance, ...withoutEntrance } = LIVE;
      const rejected = capsuleProvenance({ stage: 'implement', env: { ...withoutEntrance, ELANOUS_STATE_DIR: stamp, ELANOUS_STATE_DIR_SOURCE: 'explicit' }, configDir, stateDir: stamp });
      if (rejected !== undefined) return { ok: false, diff: `missing fleet-child entrance was accepted: expected undefined, observed ${JSON.stringify(rejected)}` };

      const stringOnly = stamp === configDir;
      if (stringOnly) return { ok: false, diff: 'repair-off string compare would also pass — scene cannot show RED' };
      ctx.recorder.event('supervisors.fleet-capsule-symlink-root', { same: true, stringOnly: false });
      return { ok: true };
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  },
}];
