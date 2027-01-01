// The builder script is real. Package downloads, installation and cloud are synthetic devices.
import { cpSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { builderSetup } from '../../../../scripts/dr/golden-worker.js';
import { serverBunPolicy } from '../../../kit/server-bun/index.js';
import { loadSpotPolicy, runDrill, type SpotDeps } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'IMAGE-HAS-SCENE-TOOLS',
  title: 'A spot from the new image finds ffmpeg and electron-updater',
  async run(ctx) {
    const root = ctx.universeRoot, image = join(root, 'image'), home = join(image, 'home'), bin = join(image, 'bin');
    const source = join(home, 'source'), tmp = join(root, 'tmp');
    for (const d of [bin, tmp, join(source, 'apps/pwa'), join(source, 'apps/desktop'), join(home, '.bun/bin'), join(home, '.local/share/elanous/versions/v1/node_modules/elanous')]) mkdirSync(d, { recursive: true });
    cpSync(join(import.meta.dir, '../../../../apps/desktop/package.json'), join(source, 'apps/desktop/package.json'));
    symlinkSync('versions/v1', join(home, '.local/share/elanous/current'));
    const command = (name: string, body: string) => writeFileSync(join(bin, name), `#!/bin/bash\nset -e\n${body}\n`, { mode: 0o755 });
    command('curl', 'while [ "$1" != -o ]; do shift; done; touch "$2"');
    command('sha256sum', 'exit 0');
    command('tar', 'exit 0');
    command('npx', 'mkdir -p "$HOME/.cache/ms-playwright/chromium-1"; touch "$HOME/.cache/ms-playwright/chromium-1/chrome"; chmod +x "$HOME/.cache/ms-playwright/chromium-1/chrome"');
    command('sudo', `case " $* " in *' apt-get install '*ffmpeg*) printf '#!/bin/sh\\nexit 0\\n' > "$FAKE_BIN/ffmpeg"; cp "$FAKE_BIN/ffmpeg" "$FAKE_BIN/ffprobe"; chmod +x "$FAKE_BIN/ffmpeg" "$FAKE_BIN/ffprobe";; esac`);
    for (const name of ['pwsh', 'typst', 'chromium', 'eln']) command(name, 'exit 0');
    command('git', 'exit 0');
    command('bun', `if [ "$1" = --version ]; then echo '${serverBunPolicy().version}'; elif [ "$1" = install ] && [ -f package.json ]; then /usr/bin/node -e 'const f=require("fs");const p=require("./package.json");if(p.dependencies?.["electron-updater"]){f.mkdirSync("node_modules/electron-updater",{recursive:true});f.writeFileSync("node_modules/electron-updater/index.js","module.exports = {};")}' ; fi`);
    symlinkSync(join(bin, 'bun'), join(home, '.bun/bin/bun'));
    const env = { ...process.env, HOME: home, PATH: `${bin}:/usr/bin:/bin`, FAKE_BIN: bin, TMPDIR: tmp };
    const build = spawnSync('/bin/bash', ['-ec', `S="$HOME/source"\n${builderSetup()}`], { env, cwd: home, encoding: 'utf8' });
    if (build.status !== 0) return simWorldFailure('synthetic image build failed', build.stderr || build.stdout);
    const policy = loadSpotPolicy();
    const offer = policy.replaceOffers.find(o => o.market === 'spot' && o.imageFamily === 'elanous-worker-golden');
    if (!offer) return simWorldFailure('new image spot offer missing');
    const world = spotWorld(join(root, 'cloud'), { rates: `vm-spot\t${offer.type}\t${offer.region}\tlinux\t0.31\n` });
    const spot = join(root, 'spot');
    let imageFamily = '';
    try {
      const base = world.deps();
      const launch: SpotDeps['spot'] = (step, host, selected) => {
        const result = base.spot(step, host, selected);
        if (step === 'launch' && result.status === 0) { imageFamily = String(selected?.imageFamily ?? ''); cpSync(image, spot, { recursive: true }); }
        return result;
      };
      const deps: SpotDeps = { ...base, policy: { ...base.policy, replaceOffers: policy.replaceOffers }, spot: launch,
        spotAsync: async (step, host, selected) => launch(step, host, selected) };
      const result = await runDrill('drill-launch', deps, offer.id);
      if (result.outcome !== 'ok') return simWorldFailure('spot launch or onboarding failed', JSON.stringify(result));
    } finally { world.restoreEnv(); }
    if (!imageFamily || imageFamily !== offer.imageFamily) return simWorldFailure('new image was not launched', imageFamily);
    const spotBin = join(spot, 'bin'), desktop = join(spot, 'home/source/apps/desktop');
    const probe = spawnSync('/bin/bash', ['-ec', `command -v ffmpeg; /usr/bin/node -p 'require.resolve("electron-updater")'`], {
      cwd: desktop, env: { ...process.env, HOME: join(spot, 'home'), PATH: `${spotBin}:/usr/bin:/bin` }, encoding: 'utf8',
    });
    const actual = { status: probe.status, lines: probe.stdout.trim().split('\n').map(line => line.replace(spot, '<spot>')) };
    const expected = { status: 0, lines: ['<spot>/bin/ffmpeg', '<spot>/home/source/apps/desktop/node_modules/electron-updater/index.js'] };
    ctx.recorder.event('spot-scene-tools', { imageFamily, actual });
    return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true } : simWorldFailure('spot cannot find both scene tools', JSON.stringify({ actual, expected, stderr: probe.stderr }));
  },
}];
