import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { prewarmSeed } from './spot-prewarm-fixture.js';

// Real entry = credentialless image bake and its installed boot verifier. Synthetic events:
// initial bundle, stale checkout, missing modules, broken CLI, failed install, and repaired bake.
// proc-lifecycle/{setsid,double-fork,sync-busy,reaper,windows,inherited-fd}: n/a;
// synchronous, bounded fixture children only; no production process lifecycle change.
test('prewarmed golden is bootable offline; incomplete or stale images fail closed', () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-prewarm-'));
  try {
    const result = spawnSync('bash', ['-euo', 'pipefail'], { cwd: root, encoding: 'utf8', timeout: 30000, // Source: R-TST2 completion bound; this scene measured 1.2s, 30s cuts off a hung fixture child.
      env: { PATH: process.env.PATH, HOME: root, TMPDIR: root, BAKE: resolve('scripts/dr/spot-gateway-image.sh'),
        GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' }, input: `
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
      # Mutation: remove the bake's prepare call. These assertions then fail (no stamp/modules/CLI).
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
      # A new main invalidates the receipt and is rebuilt through the real refresh door.
      echo 'next main' >> seed/file
      commit next
      git -C seed bundle create "$PWD/inc" refs/remotes/origin/main ^HEAD~
      bash "$BAKE" refresh image/source "$PWD/inc" "$(git -C seed rev-parse HEAD)" "$(sha256sum inc | cut -d' ' -f1)"
      verify
      # Frozen lock failure cannot leave a ready receipt.
      echo '{"dependencies":{"missing-fixture":"file:./missing"}}' > image/source/package.json
      if bash image/.local/share/elanous/prewarm.sh prepare image; then exit 24; fi
      test ! -e image/source/.git/spot-prewarm
      if verify; then exit 25; fi
      ` });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(result.stdout).toContain('SPOT-PREWARM prepared');
    expect(result.stdout).toContain('SPOT-PREWARM verified');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 35000);
