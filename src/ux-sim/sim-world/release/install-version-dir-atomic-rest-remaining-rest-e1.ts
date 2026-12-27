// INSTALL-VERSION-DIR-ATOMIC-REST-REMAINING-REST-E1 — Previously delivered atomic version-dir swap remains intact when E1 is added
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { packageFixture } from '../../../../scripts/lib/install-test-package.js';
import { simWorldScenarios as deliveredScenarios } from './install-version-dir-atomic-rest-remaining-rest-u1.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function packWithMarker(root: string, name: string, version: string, markerContent: string): string {
  const pkgRoot = join(root, name);
  mkdirSync(pkgRoot, { recursive: true });
  packageFixture(pkgRoot, version);
  writeFileSync(join(pkgRoot, 'package', 'e1-marker.txt'), markerContent);
  const archive = join(root, `${name}.tgz`);
  const packed = spawnSync('tar', ['-czf', archive, '-C', pkgRoot, 'package'], { encoding: 'utf8' });
  if (packed.status !== 0) {
    throw new Error(`failed to pack ${name}: ${packed.stderr}`);
  }
  return archive;
}

const atomicProof: SimWorldScenario = {
  id: 'INSTALL-VERSION-DIR-ATOMIC-REST-REMAINING-REST-E1',
  title: 'Previously delivered atomic version-dir swap remains intact when E1 is added',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'atomic-e1');
    const home = join(root, 'home');
    const prefix = join(root, 'prefix');
    const bin = join(root, 'bin');
    mkdirSync(home, { recursive: true });
    mkdirSync(bin, { recursive: true });

    const archiveV1 = packWithMarker(root, 'pkg-v1', '1.2.3', 'v1-initial\n');
    const archiveV2 = packWithMarker(root, 'pkg-v2', '1.2.3', 'v2-swapped\n');
    const archiveV3 = packWithMarker(root, 'pkg-v3', '1.2.3', 'v3-blocked\n');

    const bunShim = join(bin, 'bun');
    writeFileSync(
      bunShim,
      `#!/bin/bash
if [ "$1" = "-e" ] && [ "$2" = 'process.stdout.write(process.execPath)' ]; then printf '%s' "$0"; exit 0; fi
if [ "$1" = add ]; then
  case "$PWD" in */.stage-*)
    printf '%s' "$PWD" > "${root}/last-stage-dir"
    "${process.execPath}" -e 'process.stdout.write(String(require("node:fs").statSync(".").ino))' > "${root}/last-stage-ino"
  ;; esac
  tarball=""
  for a in "$@"; do tarball="$a"; done
  mkdir -p node_modules
  tar -xzf "$tarball" -C node_modules || exit 1
  mv node_modules/package node_modules/elanous
  exit $?
fi
if [ "$1" = -e ] && [[ "$2" == *'renameat2'* ]]; then
  if [ "\${SIM_UNSUPPORTED_EXCHANGE:-0}" != 1 ]; then exec "${process.execPath}" "$@"; fi
  code=$(printf '%s' "$2" | sed 's/require("bun:ffi")/null/')
  shift 2
  exec "${process.execPath}" -e "$code" "$@"
fi
exec "${process.execPath}" "$@"
`,
      { mode: 0o755 },
    );

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: home,
      BUN_INSTALL: join(home, '.bun'),
      ELANOUS_OWN_BUN: '0',
      ELANOUS_INSTALL_LANG: 'en',
      PATH: `${bin}:${process.env.PATH ?? ''}`,
      ELANOUS_INSTALL_PREFIX: prefix,
    };
    const installer = resolve('scripts/install.sh');
    const runInstall = (archive: string, extraEnv?: Partial<NodeJS.ProcessEnv>) =>
      spawnSync('bash', [installer, '--yes', '--no-setup', '--no-modify-path', '--source', archive], {
        env: extraEnv ? { ...env, ...extraEnv } : env,
        encoding: 'utf8',
      });

    // U1 + C1 step 1: initial install via real scripts/install.sh entry point
    const r1 = runInstall(archiveV1);
    const versionDir = join(prefix, 'versions', '1.2.3');
    const markerPath = join(versionDir, 'node_modules', 'elanous', 'e1-marker.txt');
    if (r1.status !== 0 || !existsSync(markerPath) || readFileSync(markerPath, 'utf8') !== 'v1-initial\n') {
      return simWorldFailure('initial install failed', `rc=${r1.status} stderr=${r1.stderr}`);
    }
    const inoV1 = statSync(versionDir).ino;

    // C1 step 2: same-version reinstall must atomically swap stage into live, retire v1, and keep current pinned
    const r2 = runInstall(archiveV2);
    const inoV2 = existsSync(versionDir) ? statSync(versionDir).ino : -1;
    const stageDir = existsSync(join(root, 'last-stage-dir')) ? readFileSync(join(root, 'last-stage-dir'), 'utf8') : '';
    const stageIno = existsSync(join(root, 'last-stage-ino')) ? readFileSync(join(root, 'last-stage-ino'), 'utf8') : '';
    const markerV2 = existsSync(markerPath) ? readFileSync(markerPath, 'utf8') : '';
    const versionsEntries = existsSync(join(prefix, 'versions')) ? readdirSync(join(prefix, 'versions')) : [];
    const retiredDirs = versionsEntries.filter((e) => e.startsWith('.retired-1.2.3-'));
    const leftoverStages = versionsEntries.filter((e) => e.startsWith('.stage-'));
    const retiredMarker =
      retiredDirs.length === 1
        ? readFileSync(join(prefix, 'versions', retiredDirs[0], 'node_modules', 'elanous', 'e1-marker.txt'), 'utf8')
        : '';
    const currentLink = existsSync(join(prefix, 'current')) ? readlinkSync(join(prefix, 'current')) : '';
    const currentReal = existsSync(join(prefix, 'current')) ? realpathSync(join(prefix, 'current')) : '';
    const versionReal = existsSync(versionDir) ? realpathSync(versionDir) : '';

    ctx.recorder.event('c1-atomic-swap', {
      status: r2.status,
      inoV1,
      inoV2,
      stageIno,
      retiredCount: retiredDirs.length,
      leftoverStages: leftoverStages.length,
      currentLink,
    });

    if (
      r2.status !== 0 ||
      markerV2 !== 'v2-swapped\n' ||
      String(inoV2) !== stageIno ||
      inoV2 === inoV1 ||
      !stageDir.includes('/.stage-1.2.3-') ||
      leftoverStages.length !== 0 ||
      retiredDirs.length !== 1 ||
      retiredMarker !== 'v1-initial\n' ||
      currentLink !== 'versions/1.2.3' ||
      currentReal !== versionReal
    ) {
      return simWorldFailure(
        'C1: previously delivered atomic version-dir swap did not preserve swap/retire/current semantics',
        `rc=${r2.status} marker=${JSON.stringify(markerV2)} inoV1=${inoV1} inoV2=${inoV2} stageIno=${stageIno} retired=${retiredDirs.length} retiredMarker=${JSON.stringify(retiredMarker)} leftoverStages=${leftoverStages.length} current=${currentLink}`,
      );
    }

    // E1: REMAINING piece (refusing unsupported exchange) leaves delivered v2 intact and exits 1
    const r3 = runInstall(archiveV3, { SIM_UNSUPPORTED_EXCHANGE: '1' });
    const inoAfterBlocked = existsSync(versionDir) ? statSync(versionDir).ino : -1;
    const markerAfterBlocked = existsSync(markerPath) ? readFileSync(markerPath, 'utf8') : '';
    const stagesAfterBlocked = readdirSync(join(prefix, 'versions')).filter((e) => e.startsWith('.stage-'));
    const currentAfterBlocked = existsSync(join(prefix, 'current')) ? readlinkSync(join(prefix, 'current')) : '';

    ctx.recorder.event('e1-unsupported-exchange', {
      status: r3.status,
      inoV2,
      inoAfterBlocked,
      markerIntact: markerAfterBlocked === 'v2-swapped\n',
      stagesAfterBlocked: stagesAfterBlocked.length,
      currentAfterBlocked,
    });

    if (
      r3.status !== 1 ||
      inoAfterBlocked !== inoV2 ||
      markerAfterBlocked !== 'v2-swapped\n' ||
      stagesAfterBlocked.length !== 0 ||
      currentAfterBlocked !== 'versions/1.2.3'
    ) {
      return simWorldFailure(
        'E1: unsupported atomic exchange must fail with exit 1 and leave v2 live installation untouched',
        `rc=${r3.status} inoV2=${inoV2} inoAfterBlocked=${inoAfterBlocked} marker=${JSON.stringify(markerAfterBlocked)} stages=${stagesAfterBlocked.length} current=${currentAfterBlocked}`,
      );
    }

    return { ok: true };
  },
};

// Re-run the delivered contract against the actual installer and trigger entry points.
// Its literal checks cover both the original atomic swap and the remaining behavior.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'INSTALL-VERSION-DIR-ATOMIC-REST-REMAINING-REST-E1',
  title: 'Atomic reinstall preserves the delivered behavior',
  async run(ctx) {
    const delivered = deliveredScenarios.find(s => s.id === 'INSTALL-VERSION-DIR-ATOMIC-REST-REMAINING-REST-U1');
    if (!delivered) return simWorldFailure('delivered scene missing', 'Cannot verify the existing installation contract');
    const proofResult = await atomicProof.run(ctx);
    if (!proofResult.ok) return proofResult;
    return delivered.run(ctx);
  },
}];
