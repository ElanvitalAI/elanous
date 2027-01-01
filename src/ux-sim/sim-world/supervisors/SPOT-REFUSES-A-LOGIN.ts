// SPOT-REFUSES-A-LOGIN — the real auth step of spot-actuator.sh, over folders that stand for the spots, inside the real preparation. No network, no cloud.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { emptyFleet, nodeOnboard, saveFleet } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ROOT = resolve(import.meta.dir, '../../../..');
/** What stands in every made-up login. It must never be in an answer. */
const VALUE = 'made-up-value';
const REPO = 'elanous-hq/repo.git';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-REFUSES-A-LOGIN', title: 'A spot with a login on it is never registered and gets no work; HQ is told where the login is, never its value',
  async run(ctx) {
    try {
      // Check this real scene under the same required Next ProcessEnv declaration as the changed-file gate.
      const config = join(ctx.universeRoot, 'tsconfig.json');
      symlinkSync(join(ROOT, 'node_modules'), join(ctx.universeRoot, 'node_modules'));
      writeFileSync(config, JSON.stringify({ extends: join(ROOT, 'tsconfig.gate.json'), include: [], files: [join(ROOT, 'types/next-process-env-mirror.d.ts'), join(ROOT, 'src/ux-sim/sim-world/supervisors/SPOT-REFUSES-A-LOGIN.ts')] }));
      const check = spawnSync(join(ROOT, 'node_modules/.bin/tsgo'), ['--noEmit', '-p', config], { cwd: ctx.universeRoot, encoding: 'utf8', timeout: 120_000 });
      assert.equal(check.status, 0, `PWA environment typecheck failed: ${check.error ?? ''} ${check.stdout} ${check.stderr}`);
      const bin = join(ctx.universeRoot, 'bin'), hq = join(ctx.universeRoot, 'hq'); mkdirSync(bin, { recursive: true }); mkdirSync(hq, { recursive: true });
      const tool = (name: string, body: string) => writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
      // A login on that spot has its own home. The repository itself is no part of this scene, so its remote always answers.
      tool('ssh', `while [[ $1 == -* ]]; do [[ $1 == -o ]] && shift; shift; done; shift; [[ -d $SPOT_HOME ]] || exit 255; [[ $* != *ls-remote* ]] || exit 0; cd "$SPOT_HOME" && HOME=$SPOT_HOME exec bash -c "$*"`);
      const env = { PATH: `${bin}:${process.env.PATH}`, HOME: hq, TMPDIR: ctx.universeRoot, ELANOUS_CLOUD_CLI_DIR: bin, GIT_CONFIG_NOSYSTEM: '1', LANG: 'C', NODE_ENV: 'test' as const };
      let n = 0;
      /** One round: the guardian launches a spot whose home holds `files`, and prepares it. */
      const round = async (files: Record<string, string>, more: { gone?: boolean; link?: string; byTheHour?: boolean; fixed?: boolean; noRepo?: boolean } = {}) => {
        const dir = join(ctx.universeRoot, `round-${++n}`), home = join(dir, 'spot'); if (!more.gone) mkdirSync(more.noRepo ? home : join(home, REPO, '.git'), { recursive: true });
        for (const [file, text] of Object.entries(files)) { mkdirSync(dirname(join(home, file)), { recursive: true }); writeFileSync(join(home, file), text); }
        if (more.link) symlinkSync(join(home, 'nowhere'), join(home, more.link));
        const w = spotWorld(dir, { gateMinutes: 9 }), base = w.deps(); let said = '';
        const spot: typeof base.spot = (step, host, offer) => {
          if (step !== 'auth') return base.spot(step, host, offer);
          const r = spawnSync('bash', ['scripts/res/spot-actuator.sh', step, host, JSON.stringify(offer)], { cwd: ROOT, encoding: 'utf8', env: { ...env, SPOT_HOME: home } });
          said = r.stdout + r.stderr; return { status: r.status, stdout: r.stdout, stderr: r.stderr };
        };
        const deps = { ...base, spot, spotAsync: async (step: Parameters<typeof spot>[0], host: string, offer: Parameters<typeof spot>[2]) => spot(step, host, offer) };
        try {
          if (!more.byTheHour) { w.setPressure(true); await w.walk('guardian-spot-workers', deps); }
          else {
            // Machines by the hour are not bought in a round. Their rows are in the fleet, with and without the mark of a fixed server.
            const { id, market, provider, region, zone, type } = base.policy.offers.find(o => o.provider === 'aws' && o.market === 'on-demand')!, at = base.now.toISOString();
            saveFleet(base, { ...emptyFleet(), workers: [{ host: 'by-the-hour', offerId: id, market, provider, region: region!, zone: zone!, type, instanceId: 'i-1', publicIp: null, tailnetIp: '100.64.0.9', hourlyUsd: 0.5, state: 'onboarding', launchedAt: at, stateAt: at, ...(more.fixed ? { fixed: true } : {}) }] });
            await nodeOnboard(deps, 'by-the-hour');
          }
        } finally { w.restoreEnv(); }
        const row = w.fleet().workers[0]!;
        ctx.recorder.event('round', { state: row.state, said: said.trim().slice(-160) });
        assert.ok(!(said + JSON.stringify([row, w.events()])).includes(VALUE), 'the value of a login is in an answer');
        return { state: row.state, takesWork: w.ready(row.host) === 'ready', why: row.why ?? '' };
      };
      const mirror = '[url "/home/x/mirror/repo.git"]\n\tinsteadOf = https://github.com/x/repo.git\n';
      const asksGh = '[credential "https://github.com"]\n\thelper = \n\thelper = !/usr/bin/gh auth git-credential\n';
      // A clean spot is ready. The settings of our images stay allowed: a mirror address, the user name of ssh, asking gh, which has no login
      // here, and the note on what HQ leased.
      assert.deepEqual([(await round({})).state, await round({ '.gitconfig': `${mirror}[remote "x"]\n\turl = ssh://git@github.com/x/repo\n${asksGh}`, '.elanous/secrets-lease/meta/relay.json': '{}' }).then(r => [r.state, r.takesWork])], ['ready', ['ready', true]]);
      // 12-24: the x86 image says there where npm puts its files, and no more. That is no login.
      assert.equal((await round({ '.npmrc': '# where the tools go\nprefix=/home/x/.npm-global\n' })).state, 'ready');
      const refused: Array<[string, Record<string, string>, RegExp]> = [
        // 12-23: the file of the old image, and the setting that made git use it. Each is enough by itself.
        ['old image', { '.elanous-secrets/git-credentials': VALUE, '.gitconfig': '[credential]\n\thelper = store --file=/home/x/.elanous-secrets/git-credentials\n' }, /[.]elanous-secrets\/git-credentials.*credential[.]helper|credential[.]helper.*[.]elanous-secrets\/git-credentials/],
        ['its file', { '.elanous-secrets/git-credentials': VALUE }, /~\/[.]elanous-secrets\/git-credentials/],
        ['its setting', { '.gitconfig': '[credential]\n\thelper = store\n' }, /git setting credential[.]helper/],
        ['one address', { '.gitconfig': '[credential "https://github.com"]\n\thelper = cache\n' }, /credential[.]<address>[.]helper/],
        ['gh', { '.config/gh/hosts.yml': VALUE, '.gitconfig': asksGh }, /~\/[.]config\/gh\/hosts[.]yml/],
        ['header', { '.gitconfig': `[http "https://github.com/"]\n\textraHeader = AUTHORIZATION: ${VALUE}\n` }, /http[.]extraheader/],
        ['address', { '.gitconfig': `[url "https://x:${VALUE}@github.com/"]\n\tinsteadOf = https://github.com/\n` }, /address with a login/],
        ['token alone', { '.gitconfig': `[url "https://${VALUE}@github.com/"]\n\tinsteadOf = https://github.com/\n` }, /address with a login/],
        ['checkout', { 'source/repo/.git/HEAD': 'ref: refs/heads/main\n', 'source/repo/.git/objects/x': '', 'source/repo/.git/refs/x': '', 'source/repo/.git/config': `[remote "origin"]\n\turl = https://x:${VALUE}@github.com/x/repo\n` }, /address with a login/],
        ['work repository', { [`${REPO}/.git/config`]: `[http "https://github.com/"]\n\textraHeader = AUTHORIZATION: ${VALUE}\n`, [`${REPO}/.git/HEAD`]: 'ref: refs/heads/main\n', [`${REPO}/.git/objects/x`]: '', [`${REPO}/.git/refs/x`]: '' }, /http[.]extraheader/],
        ['npm', { '.npmrc': `prefix=/home/x/.npm-global\n//registry.npmjs.org/:_authToken=${VALUE}\n` }, /~\/[.]npmrc/],
        ['npm address without a login', { '.npmrc': 'cache=https://registry.example/\n' }, /~\/[.]npmrc/],
        ['npm address', { '.npmrc': `cache=https://x:${VALUE}@registry.example/\n` }, /~\/[.]npmrc/],
        ['our own', { '.elanous/auth.json': VALUE }, /~\/[.]elanous\/auth[.]json/],
        ['our secrets', { '.elanous/secrets/app/key.pem': VALUE }, /~\/[.]elanous\/secrets\/app\/key[.]pem/],
        ['leased copy', { '.elanous/secrets-lease/copies/x': VALUE }, /secrets-lease\/copies\/x/],
        ['subscription', { '.codex/auth.json': VALUE }, /~\/[.]codex\/auth[.]json/],
        ['broken settings', { '.gitconfig': '[credential\n' }, /cannot be read/],
        ['broken work repository', { [`${REPO}/.git/config`]: '[remote\n', [`${REPO}/.git/HEAD`]: 'ref: refs/heads/main\n', [`${REPO}/.git/objects/x`]: '', [`${REPO}/.git/refs/x`]: '' }, /cannot be read/],
      ];
      for (const [name, files, why] of refused) {
        const r = await round(files);
        assert.deepEqual([name, r.state, r.takesWork], [name, 'failed', false]); assert.match(r.why, why);
      }
      for (const [link, why] of [['.netrc', /~\/[.]netrc/], ['.npmrc', /~\/[.]npmrc/]] as const) assert.match((await round({}, { link })).why, why);
      // Not measured is not clean.
      for (const more of [{ gone: true }, { noRepo: true }]) { const r = await round({}, more); assert.deepEqual([r.state, r.takesWork], ['failed', false]); assert.match(r.why, /could not be checked/); }
      // A machine by the hour is of the same image as a spot: it is asked too. A fixed server is ours and keeps its login.
      const login = { '.config/gh/hosts.yml': VALUE };
      assert.deepEqual([(await round({}, { byTheHour: true })).state, (await round(login, { byTheHour: true })).state, (await round(login, { byTheHour: true, fixed: true })).state], ['ready', 'failed', 'ready']);
      return { ok: true };
    } catch (error) { return simWorldFailure((error instanceof Error ? error.stack ?? error.message : String(error)).replace(/\s+/g, ' ')); }
  },
}];
