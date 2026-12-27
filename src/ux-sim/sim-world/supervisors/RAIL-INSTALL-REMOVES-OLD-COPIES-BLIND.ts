import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readlinkSync, readdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { work } from '../../../cli/dev-cleanup-worker.js';
import { defaultPruneVersions, pruneDevVersions, runUpdateThroughRailLedger } from '../../../cli/self-update.js';
import { directoryLease } from '../../../version/directory-lease.js';
import type { SimWorldScenario } from '../types.js';

const sha = (c: string) => c.repeat(40);
const name = (c: string) => `0.4.25-dev.0-${c.repeat(12)}`;
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RAIL-INSTALL-REMOVES-OLD-COPIES-BLIND',
  title: 'Install cleanup keeps needed versions and refuses a blind scan or rolled-back install',
  async run(ctx) {
    // #57322: an unknown daemon cannot authorize recovery of an interrupted deletion.
    const unknown = join(ctx.universeRoot, 'unknown');
    mkdirSync(join(unknown, '.deleting-old-copy'), { recursive: true });
    const unknownResult = defaultPruneVersions({ current: 'missing', daemonSha: '', keep: 1 }, unknown);
    assert.deepEqual(unknownResult.removed, []);
    assert.deepEqual(readdirSync(unknown), ['.deleting-old-copy']);

    for (const mode of ['regular', 'blind', 'rollback'] as const) {
      const root = join(ctx.universeRoot, mode), versions = join(root, 'versions'), checkout = join(root, 'checkout');
      // The first old candidate is oldest; the live lease holds the second one.
      for (const c of '1234a') {
        mkdirSync(join(versions, name(c), 'node_modules/elanous/bin'), { recursive: true });
        writeFileSync(join(versions, name(c), 'node_modules/elanous/bin/elanous.mjs'), '// fixture');
        await wait(20);
      }
      await wait(250);
      mkdirSync(join(versions, name('5'), 'node_modules/elanous/bin'), { recursive: true });
      writeFileSync(join(versions, name('5'), 'node_modules/elanous/bin/elanous.mjs'), '// young');
      const clock = Date.now(), keepHours = 0.00004;
      mkdirSync(join(checkout, 'scripts'), { recursive: true });
      writeFileSync(join(checkout, 'scripts/install.sh'), '# fixture\n');
      mkdirSync(join(checkout, 'apps/pwa/out'), { recursive: true });
      mkdirSync(join(versions, name('a'), 'node_modules/elanous/apps/pwa/out'), { recursive: true });
      writeFileSync(join(versions, name('a'), 'node_modules/elanous/apps/pwa/out/index.html'), '<html>');
      const point = (c: string) => {
        if (existsSync(join(root, 'current'))) unlinkSync(join(root, 'current'));
        symlinkSync(`versions/${name(c)}`, join(root, 'current'), 'dir');
        writeFileSync(join(root, 'install.json'), JSON.stringify({ version: '0.4.25-dev.0', versionDir: `versions/${name(c)}`, source: checkout, installedAt: new Date(clock).toISOString(), commit: sha(c), channel: 'dev' }));
      };
      point('a');
      const release = directoryLease(join(versions, name('3')), false);
      assert.ok(release);
      let cleanupCalls = 0;
      try {
        const result = await runUpdateThroughRailLedger({ dev: true, restart: true, from: checkout, skipPwaBuild: true }, {
          cliRoot: checkout,
          checkout: {
            cliRoot: checkout, installRoot: root, readinessHosts: [], packageVersion: () => '0.4.25-dev.0', os: 'linux', allowLiveRestart: true,
            railNexusHosted: () => false, telegramRunnerInstalled: () => false,
            serverBun: () => ({ outcome: 'kept', said: 'sim', undo: () => true }), compileCli() {}, suppressTriggerRegistration: true,
            kickDocsIndex() {}, notice() {}, alert() {}, out: { log() {}, error() {} },
            git: (_cwd, args) => ({ status: 0, stdout: args.includes('--show-toplevel') ? `${checkout}\n` : args.includes('--verify') ? `${sha('b')}\n` : '', stderr: '' }),
            run: cmd => {
              if (cmd === 'bash') {
                mkdirSync(join(versions, name('b'), 'node_modules/elanous/bin'), { recursive: true });
                writeFileSync(join(versions, name('b'), 'node_modules/elanous/bin/elanous.mjs'), '// installed');
                point('b');
                if (mode === 'rollback') return { status: 1, stderr: 'synthetic installer failure' };
              }
              return { status: 0, stderr: '' };
            },
            devCleanup: (installRoot, current, previous) => {
              cleanupCalls++;
              // Run the actual worker and cleanup; fake only process listing and time.
              const through = () => mode === 'blind' ? { status: 1, stdout: '', stderr: 'process list unavailable' } : { status: 0, stdout: '00:01 unrelated\n', stderr: '' };
              const list = () => ({ status: 0, stdout: `${process.pid} ${process.getuid?.() ?? 0} bun\n`, stderr: '' });
              const scan = (pid: string) => ({ status: 0, stdout: `p${pid}\nfcwd\nn${root}\nftxt\nn${process.execPath}\n`, stderr: '' });
              const state = () => ({ status: 0, stdout: 'S\n', stderr: '' });
              work({ root: installRoot, current, previous, proven: [sha('2')], keepHours, most: 1, maxMs: 60000 },
                (plan, dir) => pruneDevVersions({ ...plan, now: clock }, dir, list, scan, through, state, true));
            },
          },
          ledger: { stateRoot: root, host: 'host-a', env: { ELANOUS_ACTOR: 'OP' }, terminal: { tty: false, user: null }, incident: () => {} },
        });
        const left = readdirSync(versions).filter(n => !n.startsWith('.')).sort();
        ctx.recorder.event('rail.cleanup', { mode, exit: result.exitCode, cleanupCalls, left, current: readlinkSync(join(root, 'current')) });
        if (mode === 'regular') {
          assert.equal(result.exitCode, 0, result.reason);
          assert.equal(cleanupCalls, 1);
          assert.deepEqual(left, ['0.4.25-dev.0-222222222222', '0.4.25-dev.0-333333333333', '0.4.25-dev.0-444444444444', '0.4.25-dev.0-555555555555', '0.4.25-dev.0-aaaaaaaaaaaa', '0.4.25-dev.0-bbbbbbbbbbbb']);
        } else {
          assert.equal(cleanupCalls, mode === 'blind' ? 1 : 0);
          assert.equal(result.exitCode, mode === 'blind' ? 0 : 1, result.reason);
          assert.deepEqual(left, ['0.4.25-dev.0-111111111111', '0.4.25-dev.0-222222222222', '0.4.25-dev.0-333333333333', '0.4.25-dev.0-444444444444', '0.4.25-dev.0-555555555555', '0.4.25-dev.0-aaaaaaaaaaaa', '0.4.25-dev.0-bbbbbbbbbbbb']);
          if (mode === 'rollback') assert.equal(readlinkSync(join(root, 'current')), 'versions/0.4.25-dev.0-aaaaaaaaaaaa');
        }
      } finally { release(); }
    }
    return { ok: true };
  },
}];
