// OLD-INSTALLS-GO · test universe: the real dev install on a server without a Nexus, and the real clean-up on real folders and a real process.
// S: a server keeps every dev version it ever installed. C: on 12-24 minim5 held 204 of them, 370 GB; the install path without a Nexus had no clean-up.
// Q: do the old ones go, and does every version that something can still need stay?
// A: this version, the one before, the newest proven one, the young ones and the ones in use stay; without HQ's word on proof nothing goes.
import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, readdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pruneDevVersions, PROVEN_VERSIONS_ENV, runUpdateThroughRailLedger } from '../../../cli/self-update.js';
import { createRailInstallDevice } from '../../../kit/stage-ledger/rail-world-install.js';
import { spawnElanousBun } from '../../../instance/spawn-elanous.js';
import type { SimWorldScenario } from '../types.js';

const HOUR = 3_600_000;
const sha = (c: string) => c.repeat(40), name = (c: string) => `0.4.25-dev.0-${c.repeat(12)}`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OLD-INSTALLS-GO', title: 'A server deletes its old versions after an install, and none that is still needed',
  async run(ctx) {
    const now = Date.now(), before = process.env[PROVEN_VERSIONS_ENV];
    const house = (at: string, names = '12345a') => {
      const root = join(ctx.universeRoot, at), versions = join(root, 'versions');
      for (const c of names) {
        mkdirSync(join(versions, name(c), 'node_modules/elanous/bin'), { recursive: true });
        writeFileSync(join(versions, name(c), 'node_modules/elanous/bin/elanous.mjs'), 'setInterval(() => {}, 1000);');
      }
      return { root, versions, left: () => readdirSync(versions).filter(n => !n.startsWith('.')).map(n => n.at(-1)).sort().join('') };
    };
    // The folders are made now, so «later» is a day on: their real ages cannot be written.
    const later = now + 24 * HOUR, rule = { current: name('a'), previous: name('5'), keepHours: 12, most: 10 };

    // C1 «3» runs from its folder, «2» is the newest proven one here («9» was never installed): 1 and 4 go.
    const one = house('one'), running = spawnElanousBun([], { bin: join(one.versions, name('3'), 'node_modules/elanous/bin/elanous.mjs'), cwd: ctx.universeRoot, stateDir: ctx.universeRoot });
    try {
      // Nothing is deleted while HQ has not said what is proven, while the one before is unknown, or while all are young.
      for (const [plan, why] of [[{ ...rule, proven: [] }, 'HQ did not say'], [{ ...rule, proven: [sha('9')] }, 'no version here is proven'], [{ ...rule, previous: name('8'), proven: [sha('2')] }, 'one before it']] as const) {
        const said = pruneDevVersions({ ...plan, now: later }, one.versions);
        assert.deepEqual(said.removed, []); assert.ok(said.skipped?.includes(why), said.skipped);
      }
      assert.deepEqual(pruneDevVersions({ ...rule, proven: [sha('2')], now }, one.versions).removed, []);
      // The processes cannot be read: nothing goes.
      if (process.platform === 'darwin') assert.deepEqual(pruneDevVersions({ ...rule, proven: [sha('2')], now: later }, one.versions, () => ({ status: 1, stdout: '', stderr: 'no ps' })).removed, []);
      assert.equal(one.left(), '12345a');
      assert.equal(pruneDevVersions({ ...rule, most: 1, proven: [sha('9'), sha('2')], now: later }, one.versions).removed.length, 1);
      pruneDevVersions({ ...rule, proven: [sha('9'), sha('2'), sha('1')], now: later }, one.versions);
      assert.equal(one.left(), '235a');
    } finally { running.kill(); await running.exited; }

    // A process started through `current/` names no version. The two that were newest when it started stay (1 and 2); 4 came later and goes.
    const old = house('old', '12');
    symlinkSync(`versions/${name('2')}`, join(old.root, 'current'), 'dir');
    const long = spawnElanousBun([], { bin: join(old.root, 'current/node_modules/elanous/bin/elanous.mjs'), cwd: ctx.universeRoot, stateDir: ctx.universeRoot });
    try {
      await new Promise(done => setTimeout(done, 4500));   // ps tells the age in whole seconds
      house('old', '345a');
      assert.deepEqual(pruneDevVersions({ ...rule, proven: [sha('3')], now: later }, old.versions).removed, [name('4')]);
      assert.equal(old.left(), '1235a');
    } finally { long.kill(); await long.exited; }

    // C2 the install reports success before it starts the separate clean-up.
    const two = house('two'), checkout = join(ctx.universeRoot, 'checkout'), next = 'b';
    mkdirSync(join(checkout, 'scripts'), { recursive: true }); writeFileSync(join(checkout, 'scripts/install.sh'), '# fixture\n');
    mkdirSync(join(checkout, 'apps/pwa/out'), { recursive: true });
    mkdirSync(join(two.versions, name('a'), 'node_modules/elanous/apps/pwa/out'), { recursive: true });
    writeFileSync(join(two.versions, name('a'), 'node_modules/elanous/apps/pwa/out/index.html'), '<html>');
    const point = (c: string) => {
      if (existsSync(join(two.root, 'current'))) unlinkSync(join(two.root, 'current'));
      symlinkSync(`versions/${name(c)}`, join(two.root, 'current'), 'dir');
      writeFileSync(join(two.root, 'install.json'), JSON.stringify({ version: '0.4.25-dev.0', versionDir: `versions/${name(c)}`, source: checkout, installedAt: new Date(now).toISOString(), commit: sha(c), channel: 'dev' }));
    };
    point('a');
    process.env[PROVEN_VERSIONS_ENV] = sha('2');
    let started = false;
    try {
      const result = await runUpdateThroughRailLedger({ dev: true, restart: true, from: checkout, skipPwaBuild: true }, { cliRoot: checkout,
        checkout: {
          cliRoot: checkout, installRoot: two.root, readinessHosts: [], packageVersion: () => '0.4.25-dev.0', os: 'linux', allowLiveRestart: true, railNexusHosted: () => false, telegramRunnerInstalled: () => false,
          serverBun: () => ({ outcome: 'kept', said: 'sim', undo: () => true }), compileCli() {}, devCleanup() { started = true; }, suppressTriggerRegistration: true, kickDocsIndex() {}, notice() {}, alert() {}, out: { log() {}, error() {} },
          git: (_cwd, args) => ({ status: 0, stdout: args.includes('--show-toplevel') ? `${checkout}\n` : args.includes('--verify') ? `${sha(next)}\n` : '', stderr: '' }),
          run: cmd => {
            if (cmd === 'bash') { mkdirSync(join(two.versions, name(next), 'node_modules/elanous/bin'), { recursive: true }); writeFileSync(join(two.versions, name(next), 'node_modules/elanous/bin/elanous.mjs'), '// new'); point(next); }
            return { status: 0, stderr: '' };
          },
        },
        ledger: { stateRoot: two.root, host: 'host-a', env: { ELANOUS_ACTOR: 'OP' }, terminal: { tty: false, user: null }, incident: () => {} } });
      assert.equal(result.exitCode, 0, result.reason);
      assert.equal(result.prune, undefined);
      assert.equal(started, true);
    } finally { if (before === undefined) delete process.env[PROVEN_VERSIONS_ENV]; else process.env[PROVEN_VERSIONS_ENV] = before; }

    // C3 HQ tells the other servers which versions are proven, and not itself.
    const told: Record<string, string | undefined> = {};
    const device = createRailInstallDevice('hq', undefined, { origin: async () => '/src', run: async (host, argv) => {
      if (argv[0] === 'env') told[host] = argv.find(a => a.startsWith(`${PROVEN_VERSIONS_ENV}=`)) ?? 'not told';
      return argv[0] === 'eln' || argv.includes('rev-parse') ? sha(next) : '';
    } }, { proven: () => [sha('2'), sha('1')] });
    for (const host of ['hq', 'server']) assert.ok((await device({ host, sha: sha(next), env: {} })).ok, host);
    assert.deepEqual(told, { hq: 'not told', server: `${PROVEN_VERSIONS_ENV}=${sha('2')},${sha('1')}` });
    ctx.recorder.event('old.installs', { left: one.left(), told });
    return { ok: true };
  },
}];
