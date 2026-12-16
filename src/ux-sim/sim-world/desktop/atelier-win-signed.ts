import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { isDeepStrictEqual } from 'node:util';
import type { SimWorldScenario } from '../types.js';

const desktop = createRequire(new URL('../../../../apps/desktop/package.json', import.meta.url));

export function signingFixture(seed: number) {
  const { regionalSuffix } = desktop('./build/windows-signing.cjs');
  const fake = (key: string) => createHash('sha256').update(key + seed).digest('hex');
  return {
    ELANOUS_WINDOWS_SIGNING_ENDPOINT: `https://region${seed}${regionalSuffix}`,
    ELANOUS_WINDOWS_SIGNING_ACCOUNT: fake('account'),
    ELANOUS_WINDOWS_SIGNING_PROFILE: fake('profile'),
    ELANOUS_WINDOWS_SIGNING_PUBLISHER: fake('publisher'),
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ATELIER-WIN-SIGNED',
  title: 'Windows signed package and installer evidence',
  async run(ctx) {
    const entry = './electron-builder.atelier.win-signed.cjs';
    if (!existsSync(new URL('../../../../apps/desktop/' + entry, import.meta.url))) {
      return { ok: false, diff: 'Missing electron-builder.atelier.win-signed.cjs' };
    }
    const build = desktop(entry);
    const base = desktop('./electron-builder.atelier.cjs')();
    const env = signingFixture(ctx.seed);
    const failures: string[] = [];
    function check(name: string, ok: boolean) {
      ctx.recorder.event('desktop.check', { name, ok });
      if (!ok) failures.push(name);
    }
    const scripts = desktop('./package.json').scripts;
    check('signed command', scripts['dist:atelier:win:signed'] === scripts['dist:atelier:win']
      .replace('electron-builder.atelier.cjs', entry.slice(2)));
    const installer = base.win.artifactName.replace('${version}', base.extraMetadata.version)
      .replace('${arch}', 'x64').replace('${ext}', 'exe');
    const valid = { signature: 'valid', timestamped: true, sha256: createHash('sha256').update(installer).digest('hex') };
    const calls: string[][] = [];
    // Fixed logon probe: the scene checks config wiring, not this session's DPAPI (a key-logon Windows host has none).
    const probe = () => JSON.stringify({ dpapi: true, next: 'continue', logonType: 'fixture' });
    const verify = (file: string, publisher: string) => {
      calls.push([file, publisher]);
      return valid;
    };
    const signed = build({ env, platform: 'win32', verify, probe });
    const standard = desktop('./build/windows-signing.cjs')(env, 'win32', verify, probe);
    check('default product', standard.appId === desktop('./electron-builder.config.cjs').appId);
    check('unsigned package', !base.win.azureSignOptions && !base.afterAllArtifactBuild);
    for (const key of ['appId', 'productName', 'extraResources']) {
      check(key, base[key] != null && isDeepStrictEqual(signed[key], base[key]));
    }
    check('Windows settings', isDeepStrictEqual(signed.win, { ...base.win,
      azureSignOptions: standard.win.azureSignOptions, forceCodeSigning: true, signAndEditExecutable: true }));
    signed.afterAllArtifactBuild({ artifactPaths: [installer, installer + '.blockmap'] });
    check('verified installer and publisher', isDeepStrictEqual(calls, [[installer, env.ELANOUS_WINDOWS_SIGNING_PUBLISHER]]));
    function refuses(name: string, run: () => void) {
      try { run(); } catch (error) {
        check(name, error instanceof Error && !Object.values(env).some(value => error.message.includes(value)));
        return;
      }
      check(name, false);
    }
    for (const artifactPaths of [[], [installer, installer]]) {
      refuses('installer count', () => signed.afterAllArtifactBuild({ artifactPaths }));
    }
    check('no ambiguous verification', calls.length === 1);
    for (const invalid of [{ signature: 'invalid' }, { timestamped: false }, { sha256: '' }]) {
      const config = build({ env, platform: 'win32', verify: () => ({ ...valid, ...invalid }), probe });
      refuses(Object.keys(invalid).join(), () => config.afterAllArtifactBuild({ artifactPaths: [installer] }));
    }
    for (const key of Object.keys(env)) {
      refuses(key, () => build({ env: { ...env, [key]: undefined }, platform: 'win32', verify, probe }));
    }
    const endpoint = env.ELANOUS_WINDOWS_SIGNING_ENDPOINT;
    for (const value of [endpoint.replace('https:', 'http:'), endpoint.replace(/^https:\/\/[^.]+\./, 'https://')]) {
      refuses('endpoint', () => build({ env: { ...env, ELANOUS_WINDOWS_SIGNING_ENDPOINT: value }, platform: 'win32', verify, probe }));
    }
    refuses('Windows only', () => build({ env, platform: 'darwin', verify, probe }));
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}];
