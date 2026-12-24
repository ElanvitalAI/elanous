import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { railLedgerRun } from '../../../cli/rail-ledger-cli.js';
import { PROVEN_VERSIONS_ENV, runUpdateThroughRailLedger } from '../../../cli/self-update.js';
import { worldHostClasses } from '../../../els/update-all-graph.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { createRailInstallDevice } from '../../../kit/stage-ledger/rail-world-install.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

/** The registry rows as they stood on 12-24. The hold for a disk itself is RAIL-HOSTS-FROM-WORLD-FACTS-1's; here is a check that failed on the disk. */
const row = (diskFreeMb: number, ...failed: string[]) => ({ health: 'healthy', registryHealth: 'degraded', diskFreeMb, readiness: { verdict: 'not-ready', at: '2026-12-24T04:00:00Z', failed, passed: ['ssh'] } });
const HOSTS: Record<string, { build: boolean; meta: Record<string, unknown> }> = {
  'sim-well': { build: true, meta: { health: 'healthy' } },
  'sim-disk': { build: true, meta: row(27_000, 'disk') },
  'sim-disk-too-full': { build: false, meta: row(1_000, 'disk') },
  'sim-disk-and-network': { build: false, meta: row(27_000, 'disk', 'tailnet') },
  'sim-old-source': { build: false, meta: row(90_000, 'repo_fresh') },
  'sim-no-reason': { build: false, meta: row(90_000) },
  'sim-window': { build: false, meta: { ...row(27_000, 'disk'), health: 'reserved', healthNote: 'maintenance window', maintenance: { phase: 'maintenance', by: 'OP', note: 'a person works here' } } },
  'sim-unpaid': { build: false, meta: { ...row(27_000, 'disk'), paidApproved: false } },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'INSTALL-REACHES-SHORT-DISK',
  title: 'A server held only for its short disk still gets the new build, and every other hold keeps it away',
  async run(ctx) {
    try {
      const policyFile = join(ctx.universeRoot, 'resource-facts.json'), ledgerPath = join(ctx.universeRoot, 'world.jsonl');
      const at = new Date('2026-12-24T04:00:00Z'), installed: string[] = [], errors: string[] = [];
      writeFileSync(policyFile, '{}'); writeFileSync(ledgerPath, '');
      recordWorldEvents(Object.entries(HOSTS).map(([host, { meta }]) => ({
        event: 'world-actor', at: at.toISOString(), by: 'sim-guardian',
        actor: { id: `vm:${host}`, host, kind: 'vm', mode: 'owner', registered: true, meta: { roles: ['gate', 'test'], paid: true, paidApproved: true, ...meta } },
      })), ledgerPath);
      const facts = () => resourceFacts({ policyFile, ledgerPath, now: at });
      ctx.recorder.event('install-short-disk.facts', { hosts: facts().hosts.filter(h => HOSTS[h.host]).map(h => [h.host, h.health, h.note]) });
      const rc = await railLedgerRun([], {
        stateRoot: ctx.universeRoot, host: 'sim-controller', env: { ELANOUS_ACTOR: 'graph:rail' }, out: () => {}, err: line => { errors.push(line); },
        railAllowed: () => true, readWorldFacts: facts, spawn() { throw new Error('a shell wrapper was called'); },
        async installHost(call) { installed.push(call.host); return { ok: true, installedSha: call.sha }; },
      }, { worldHosts: true, railDir: join(ctx.universeRoot, 'rail'), pin: 'd'.repeat(40) });
      assert.equal(rc, 0, errors.join('\n'));
      const want = Object.keys(HOSTS).filter(host => HOSTS[host]!.build).sort();
      assert.deepEqual(installed.sort(), want);
      const tabs = worldHostClasses(facts())!;
      assert.deepEqual(Object.keys(HOSTS).filter(host => tabs.get(host) === 'eligible').sort(), want, 'the terminal tabs follow the same rule');

      // On the server: 3 GB free, five needed. Old versions may go first. The oldest («0») is one no rule keeps. When there is still too little, or HQ proved none, it steps back before anything begins.
      const sha = (c: string) => c.repeat(40), name = (c: string) => `0.4.25-dev.0-${c.repeat(12)}`, before = process.env[PROVEN_VERSIONS_ENV];
      const said: Array<[number, string]> = [];
      try {
        for (const [at, proof, gb, installs, left] of [['no-proof', '', [3, 3], 0, '012a'], ['still-short', sha('1'), [3, 4], 0, '12a'], ['room-made', sha('1'), [3, 6], 1, '12ab'], ['room-unknown', '', [null], 1, '012ab']] as const) {
          const root = join(ctx.universeRoot, at), versions = join(root, 'versions'), checkout = join(root, 'checkout'), reads = [...gb] as Array<number | null>;
          for (const c of '012a') { mkdirSync(join(versions, name(c), 'node_modules/elanous/bin'), { recursive: true }); writeFileSync(join(versions, name(c), 'node_modules/elanous/bin/elanous.mjs'), ''); }
          mkdirSync(join(versions, name('a'), 'node_modules/elanous/apps/pwa/out'), { recursive: true }); writeFileSync(join(versions, name('a'), 'node_modules/elanous/apps/pwa/out/index.html'), '<html>');
          mkdirSync(join(checkout, 'scripts'), { recursive: true }); writeFileSync(join(checkout, 'scripts/install.sh'), '# fixture\n'); mkdirSync(join(checkout, 'apps/pwa/out'), { recursive: true });
          const point = (c: string, previous: string) => writeFileSync(join(root, 'install.json'), JSON.stringify({ version: '0.4.25-dev.0', versionDir: `versions/${name(c)}`, previous: `versions/${name(previous)}`, source: checkout, installedAt: at, commit: sha(c), channel: 'dev' }));
          point('a', '2'); symlinkSync(`versions/${name('a')}`, join(root, 'current'), 'dir');
          const record = readFileSync(join(root, 'install.json'), 'utf8');
          process.env[PROVEN_VERSIONS_ENV] = proof;
          let begun = 0;
          const result = await runUpdateThroughRailLedger({ dev: true, restart: true, from: checkout, skipPwaBuild: true }, { cliRoot: checkout,
            checkout: {
              cliRoot: checkout, installRoot: root, readinessHosts: [], packageVersion: () => '0.4.25-dev.0', os: 'linux', allowLiveRestart: true, railNexusHosted: () => false, telegramRunnerInstalled: () => false,
              now: () => new Date(Date.now() + 86_400_000),   // folders made now cannot be given an old age
              freeGb: dir => { assert.equal(dir, root); return reads.length > 1 ? reads.shift()! : reads[0]!; },
              serverBun: () => ({ outcome: 'kept', said: 'sim', undo: () => true }), compileCli() {}, devCleanup() {}, suppressTriggerRegistration: true, kickDocsIndex() {}, notice() {}, alert() {}, out: { log() {}, error() {} },
              git: (_cwd, args) => ({ status: 0, stdout: args.includes('--show-toplevel') ? `${checkout}\n` : args.includes('--verify') ? `${sha('b')}\n` : '', stderr: '' }),
              run: cmd => {
                begun++;
                if (cmd === 'bash') { mkdirSync(join(versions, name('b'), 'node_modules/elanous/bin'), { recursive: true }); writeFileSync(join(versions, name('b'), 'node_modules/elanous/bin/elanous.mjs'), '// new'); point('b', 'a'); }
                return { status: 0, stderr: '' };
              },
            },
            ledger: { stateRoot: root, host: 'host-a', env: { ELANOUS_ACTOR: 'OP' }, terminal: { tty: false, user: null }, incident: () => {} } });
          said.push([result.exitCode, result.reason ?? '']);
          assert.equal(result.exitCode, installs ? 0 : 1, `${at}: ${result.reason}`);
          assert.equal(existsSync(join(versions, name('b'))), installs === 1, at);
          assert.equal(result.prune === undefined, installs === 1, at); // after an install the clean-up is a worker of its own
          assert.equal(readdirSync(versions).filter(n => !n.startsWith('.')).map(n => n.at(-1)).sort().join(''), left, at);
          if (installs) continue;
          assert.match(result.reason ?? '', /not enough disk for a build: .* 5 GB needed.*unchanged/u);
          assert.equal(begun, 0, 'nothing was started');
          assert.equal(readFileSync(join(root, 'install.json'), 'utf8'), record);
          assert.equal(readlinkSync(join(root, 'current')), `versions/${name('a')}`);
        }
      } finally { if (before === undefined) delete process.env[PROVEN_VERSIONS_ENV]; else process.env[PROVEN_VERSIONS_ENV] = before; }
      // The rail says why: the words the server printed come back through its ssh.
      const pinRepo = join(ctx.universeRoot, 'pin'), sshCommand = join(ctx.universeRoot, 'ssh');
      execFileSync('git', ['init', '-q', pinRepo]); execFileSync('git', ['-C', pinRepo, 'remote', 'add', 'origin', '/nowhere']);
      writeFileSync(sshCommand, `#!/bin/sh\ncase "$*" in *self-update*) echo '{"reason":"${said[0]![1]}"}'; exit 1;; *rev-parse*) echo ${sha('b')};; esac\n`, { mode: 0o755 });
      const told = await createRailInstallDevice('sim-controller', pinRepo, undefined, { sshCommand })({ host: 'sim-disk', sha: sha('b'), env: {} });
      assert.equal(told.ok, false); assert.match(told.detail ?? '', /not enough disk for a build: 3\.0 GB free, 5 GB needed/u);
      // The disk fills before the updater runs: the step that failed cannot say so, and the rail names the disk. With room it adds nothing.
      for (const [kb, says] of [[2_097_152, /^bun failed \(.*\) · not enough disk for a build: 2\.0 GB free, 5 GB needed/u], [90_000_000, /^bun failed \([^·]*\)$/u]] as const) {
        const early = await createRailInstallDevice('sim-controller', undefined, { origin: async () => '/nowhere', run: async (_host, argv) => {
          if (argv[0] === 'bun') throw new Error('bun failed (1)');
          if (argv[0] === 'df') return `Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/root 100000000 1 ${kb} 90% /\n`;
          return argv.includes('rev-parse') ? sha('b') : '';
        } })({ host: 'sim-disk', sha: sha('b'), env: {} });
        assert.equal(early.ok, false); assert.match(early.detail ?? '', says);
      }
      ctx.recorder.event('install-short-disk.end', { installed, want, said, told: told.detail });
      return { ok: true };
    } catch (error) { return { ok: false, diff: error instanceof Error ? error.message : String(error) }; }
  },
}];
