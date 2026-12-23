import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { prewarmSeed } from './spot-prewarm-fixture.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, 'prewarm-scene');
  mkdirSync(root, { recursive: true });
  // The image builder and its installed verifier are the real entry points. The repository is synthetic and offline.
  const result = spawnSync('bash', ['-euo', 'pipefail'], {
    cwd: root, encoding: 'utf8', timeout: 30000,
    env: { NODE_ENV: 'test', PATH: process.env.PATH, HOME: root, TMPDIR: root, BAKE: resolve('scripts/dr/spot-gateway-image.sh'), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    input: `
      git init -q -b main seed
      ${prewarmSeed}
      commit() {
        git -C seed -c user.name=sim -c user.email=sim@example.invalid commit -qam "$1"
        git -C seed update-ref refs/remotes/origin/main HEAD
      }
      echo base > seed/file
      git -C seed add file
      commit base
      git -C seed bundle create "$PWD/base" refs/remotes/origin/main
      echo 'exec eln grant spot-cell' > boot
      echo 'LANG=C' > env
      bash "$BAKE" bake image "$PWD/base" boot env
      verify() { bash image/.local/share/elanous/prewarm.sh verify image; }
      test -d image/source/node_modules
      verify
      mv image/source/node_modules image/source/modules.saved
      if verify; then exit 21; fi
      mv image/source/modules.saved image/source/node_modules
      cp image/.local/share/elanous/bin/elanous original-cli
      printf '#!/bin/bash\\nexit 9\\n' > image/.local/share/elanous/bin/elanous
      if verify; then exit 22; fi
      cp original-cli image/.local/share/elanous/bin/elanous
      echo ' ' >> image/source/package.json
      if verify; then exit 23; fi
      git -C image/source restore package.json
      verify
      echo 'next main' >> seed/file
      commit next
      git -C seed bundle create "$PWD/inc" refs/remotes/origin/main ^HEAD~
      bash "$BAKE" refresh image/source "$PWD/inc" "$(git -C seed rev-parse HEAD)" "$(sha256sum inc | cut -d' ' -f1)"
      verify
      echo '{"dependencies":{"missing-fixture":"file:./missing"}}' > image/source/package.json
      if bash image/.local/share/elanous/prewarm.sh prepare image; then exit 24; fi
      test ! -e image/source/.git/spot-prewarm
      if verify; then exit 25; fi
    `,
  });
  if (result.status !== 0 || !result.stdout.includes('SPOT-PREWARM prepared') || !result.stdout.includes('SPOT-PREWARM verified')) {
    return { ok: false, reason: 'image bake, refresh, or fail-closed verification failed', diff: JSON.stringify({ status: result.status, stdout: result.stdout, stderr: result.stderr, error: result.error?.message }) };
  }
  ctx.recorder.event('spot-prewarm', { baked: true, refreshed: true, incompleteRejected: true });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [{ id: 'SPOT-GOLDEN-PREWARM-REPO-MODULES', title: 'Golden image prewarms repository and modules, and rejects incomplete images', run }];
