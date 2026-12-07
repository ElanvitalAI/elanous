import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { publishInternalDist } from '../../../../scripts/publish-internal-dist.js';
import { runUpdateForInstallation } from '../../../cli/self-update.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'INTERNAL-FEED-LATEST-FIX';
const VERSION = '0.4.7';
const PREVIOUS = '0.4.6';

export interface InternalFeedUpdateReceipt {
  readonly synthetic: true;
  readonly rc: 0;
  readonly from: string;
  readonly installed: string;
  readonly source: string;
}

export const simWorldScenarios = [{
  id: CELL,
  title: 'Update an existing installation from a static internal latest feed',
  async run(ctx) {
    const root = ctx.universeRoot;
    const checkout = join(root, 'checkout');
    const feed = join(root, 'feed');
    const prefix = join(root, 'install');
    const cliRoot = join(prefix, 'versions', PREVIOUS, 'node_modules/elanous');
    const bin = join(root, 'bin');
    const home = join(root, 'home');
    const base = `https://${ctx.scenarioId.toLowerCase()}.invalid/feed`;
    const latest = `${base}/latest/download`;
    const asset = `${latest}/elanous.tgz`;
    for (const dir of ['scripts/botlab', 'bin', 'apps/pwa/out']) mkdirSync(join(checkout, dir), { recursive: true });
    for (const dir of [cliRoot, bin, home]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(checkout, 'package.json'), JSON.stringify({ name: 'elanous', version: VERSION, files: ['scripts/', 'bin/'] }));
    writeFileSync(join(checkout, 'scripts/botlab/bot-canary.ts'), 'export {};\n');
    writeFileSync(join(checkout, 'apps/pwa/out/index.html'), '<html>SimKit</html>');
    writeFileSync(join(checkout, '.gitignore'), 'apps/pwa/out/\n');
    // The fixture has no dependencies and supplies a no-op bootstrap only.
    writeFileSync(join(checkout, 'bin/elanous.mjs'), 'if (process.argv[2] !== "bootstrap") process.exitCode = 1;\n');
    copyFileSync(resolve(import.meta.dir, '../../../../scripts/install.sh'), join(checkout, 'scripts/install.sh'));
    const git = (...args: string[]) => execFileSync('git', args, {
      cwd: checkout, env: { PATH: process.env.PATH, HOME: home, NODE_ENV: 'test', GIT_CONFIG_NOSYSTEM: '1' },
    });
    git('init', '-q');
    git('add', '.');
    git('-c', 'user.name=SimKit', '-c', 'user.email=simkit@example.invalid', 'commit', '-qm', 'Fixture');
    const publication = publishInternalDist(checkout, feed);
    ctx.recorder.event('release.internal-feed-published', { synthetic: true, version: publication.version });

    const metadata = join(prefix, 'install.json');
    symlinkSync(`versions/${PREVIOUS}`, join(prefix, 'current'), 'dir');
    writeFileSync(metadata, JSON.stringify({ version: PREVIOUS, versionDir: `versions/${PREVIOUS}`, source: asset }));
    const requests = join(root, 'requests');
    writeFileSync(join(bin, 'curl'), `#!/bin/sh
set -eu
while [ "$#" -gt 0 ]; do
  case "$1" in
    -D) printf 'HTTP/2 200\\r\\n\\r\\n' > "$2"; shift ;;
    -o) output="$2"; shift ;;
    -w) shift ;;
    -*) ;;
    *) url="$1" ;;
  esac
  shift
done
printf '%s\\n' "$url" >> "$SIM_REQUESTS"
case "$url" in
  "$SIM_LATEST/elanous.tgz"|"$SIM_LATEST/SHA256SUMS")
    cp "$SIM_FEED/latest/download/${'${url##*/}'}" "$output"
    printf '%s' "$url"
    ;;
  *) exit 22 ;;
esac
`, { mode: 0o755 });
    writeFileSync(join(bin, 'gh'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    // Route fake HTTP requests to the real published files, including the latest symlink.
    const update = async () => runUpdateForInstallation({ json: true }, {
      cliRoot,
      release: {
        releaseBase: base,
        fetchInstaller: async (url) => {
          ctx.recorder.event('release.internal-feed-installer-request', { synthetic: true, url });
          if (url !== `${latest}/install.sh`) throw new Error(`Unexpected installer URL: ${url}`);
          return readFileSync(join(feed, 'latest/download/install.sh'), 'utf8');
        },
        run: (command, args, cwd, input, env) => {
          const result = spawnSync(command, args, {
            cwd, input, encoding: 'utf8',
            env: {
              ...env, HOME: home, TMPDIR: root, NODE_ENV: 'test',
              PATH: `${bin}:${dirname(process.execPath)}:${process.env.PATH ?? ''}`,
              SIM_FEED: feed, SIM_LATEST: latest, SIM_REQUESTS: requests,
            },
          });
          return { status: result.status, stderr: result.error?.message ?? result.stderr };
        },
        wait: async () => {},
        kickDocsIndex: async () => {},
        listRailSafeProcesses: () => ({ status: 1, stdout: '', stderr: '' }),
        isReleaseRunActive: () => false,
        out: { log: () => {}, error: () => {} },
      },
    });
    const result = await update();
    if (result.exitCode !== 0 || result.installedVersion !== VERSION) return { ok: false, diff: result.reason };
    const installed = readFileSync(metadata, 'utf8');
    const current = readlinkSync(join(prefix, 'current'));
    const observedSource: unknown = JSON.parse(installed).source;
    if (observedSource !== asset || current !== `versions/${VERSION}` ||
        readFileSync(requests, 'utf8') !== `${asset}\n${latest}/SHA256SUMS\n`) {
      return { ok: false, diff: 'The installer did not verify and activate the latest package from the internal feed' };
    }

    const sums = join(feed, 'latest/download/SHA256SUMS');
    writeFileSync(sums, `${'0'.repeat(64)}  elanous.tgz\n`);
    const mismatched = await update();
    if (mismatched.exitCode !== 1 || !mismatched.reason.includes('checksum mismatch') ||
        readFileSync(metadata, 'utf8') !== installed || readlinkSync(join(prefix, 'current')) !== current) {
      return { ok: false, diff: 'Mismatched latest assets must leave the active installation intact' };
    }

    const receipt: InternalFeedUpdateReceipt = { synthetic: true, rc: 0, from: PREVIOUS, installed: VERSION, source: observedSource };
    ctx.recorder.event('release.internal-feed-updated', { ...receipt });
    return { ok: true };
  },
}] satisfies readonly SimWorldScenario[];
