import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyConfigDirFlagFromArgv } from '../../../cli/config-dir-flag.js';
import { syncTestConfig } from '../../../cli/config-test-sync.js';
import { mountShareIfEnabled } from '../../../cli/share-auto-mount.js';
import { setElanousConfigDir } from '../../../elanous-config-dir.js';
import { prodInstanceRoot } from '../../../instance/resolve.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';
import type { SimWorldScenario } from '../types.js';

const slug = 'test-universe-config-copy-share-off';
const world = 'supervisors';
const { fixture } = Bun.YAML.parse(
  readFileSync(join(DEFAULT_SIM_WORLD_PACK_ROOT, 'packs', world, slug + '.yaml'), 'utf8'),
) as { fixture: { config: string; testRoot: string; executable: string; calls: string; port: number; host: string } };

if (import.meta.main) {
  if (process.env.ELANOUS_STATE_DIR) {
    setElanousConfigDir(prodInstanceRoot());
  } else if (!applyConfigDirFlagFromArgv()) {
    throw new Error('Expected a fixture --config-dir');
  }
  const binary = join(process.cwd(), fixture.executable);
  const result = await mountShareIfEnabled({
    httpPort: fixture.port,
    https: process.argv.includes('--https'),
    shareProbeFn: async () => ({ installed: true, alive: true, hostname: fixture.host, binary }),
  });
  console.log(JSON.stringify(result));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: slug.toUpperCase(),
  title: 'Copied config keeps test daemon sharing off while an opted-in operational daemon can serve',
  async run(ctx) {
    const home = ctx.universeRoot;
    const operational = prodInstanceRoot(home);
    const copied = join(home, fixture.testRoot);
    const calls = join(home, fixture.calls);
    const config = join(operational, fixture.config);
    const source = { global: { nexus: { pwa: { shareTailnet: 'enabled' } }, theme: 'dark' } };
    const before = JSON.stringify(source);
    mkdirSync(operational, { recursive: true });
    writeFileSync(config, before);
    syncTestConfig(copied, operational);
    const persisted = JSON.parse(readFileSync(join(copied, fixture.config), 'utf8'));
    const copyDisabled = persisted.global.nexus.pwa.shareTailnet === 'disabled';
    const unrelatedPreserved = persisted.global.theme === source.global.theme && readFileSync(config, 'utf8') === before;
    // Reintroduce the stale on-disk setting to exercise the independent boot guard.
    writeFileSync(join(copied, fixture.config), before);
    writeFileSync(join(home, fixture.executable), '#!/bin/sh\nprintf "%s\\n" "$1" >> "$SHARE_FIXTURE_CALLS"\n', { mode: 0o700 });

    const boot = async (root: string, force: boolean, stateRoot?: string) => {
      rmSync(calls, { force: true });
      const child = Bun.spawn([process.execPath, import.meta.path, '--config-dir', root, ...(force ? ['--https'] : [])], {
        cwd: home,
        env: { HOME: home, PATH: process.env.PATH, SHARE_FIXTURE_CALLS: calls, ...(stateRoot ? { ELANOUS_STATE_DIR: stateRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' } : {}) },
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const [stdout, stderr, code] = await Promise.all([
        new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
      ]);
      if (code !== 0) throw new Error(stderr || stdout);
      const { outcome, reason } = JSON.parse(stdout);
      return {
        outcome,
        reason,
        serves: existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').filter((line) => line === 'serve').length : 0,
      };
    };
    const test = await boot(copied, false);
    const forced = await boot(copied, true);
    const prod = await boot(operational, false);
    const split = await boot(operational, true, copied);
    const observed = { copyDisabled, unrelatedPreserved, test, forced, prod, split };
    ctx.recorder.event('nexus.share-universe', observed);
    if (copyDisabled && unrelatedPreserved && test.outcome === 'skipped' && test.reason === 'switch-disabled' && test.serves === 0
        && forced.outcome === 'failed' && forced.reason === 'serve-error' && forced.serves === 0
        && split.outcome === 'failed' && split.reason === 'serve-error' && split.serves === 0
        && prod.outcome === 'serving' && prod.serves === 1) {
      return { ok: true };
    }
    return { ok: false, reason: 'share-universe-mismatch', diff: JSON.stringify(observed) };
  },
}];
