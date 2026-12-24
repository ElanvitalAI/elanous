import { strict as assert } from 'node:assert';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { PROVEN_VERSIONS_ENV, runUpdateThroughRailLedger } from '../../../cli/self-update.js';
import { createRailInstallDevice } from '../../../kit/stage-ledger/rail-world-install.js';
import { projectRail, readRailRows } from '../../../kit/stage-ledger/rail.js';
import { railLedgerRun } from '../../../cli/rail-ledger-cli.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import type { SimWorldScenario } from '../types.js';

const sha = (c: string) => c.repeat(40), name = (c: string) => `0.4.25-dev.0-${c.repeat(12)}`;
const worker = resolve(import.meta.dir, '../../../cli/dev-cleanup-worker.ts');
const updater = resolve(import.meta.dir, '../../../cli/self-update.ts');
const waitFor = async (condition: () => boolean) => {
  for (let n = 0; n < 1000; n++) { if (condition()) return; await new Promise(r => setTimeout(r, 10)); }
  throw Error('worker did not reach its marker');
};
const ended = (child: ChildProcess) => new Promise<void>((done, fail) => {
  child.once('error', fail); child.once('close', () => done());
});

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLEAN-UP-DOES-NOT-FAIL-THE-INSTALL', title: 'A slow or killed cleanup cannot change an installed result',
  async run(ctx) {
    const savedProof = process.env[PROVEN_VERSIONS_ENV];
    try {
      for (const [label, cutoff, expected] of [['two', 2, 2], ['enough', 99, 4], ['none', 0, 0]] as const) {
        const now = Date.now(), root = join(ctx.universeRoot, label), versions = join(root, 'versions'), checkout = join(root, 'checkout');
        const marker = join(root, 'started'), gate = join(root, 'go'), script = join(root, 'worker.ts');
        for (const c of '12346a') mkdirSync(join(versions, name(c), 'node_modules/elanous/bin'), { recursive: true });
        mkdirSync(join(checkout, 'scripts'), { recursive: true }); writeFileSync(join(checkout, 'scripts/install.sh'), '# fixture\n');
        mkdirSync(join(checkout, 'apps/pwa/out'), { recursive: true });
        mkdirSync(join(versions, name('a'), 'node_modules/elanous/apps/pwa/out'), { recursive: true });
        writeFileSync(join(versions, name('a'), 'node_modules/elanous/apps/pwa/out/index.html'), '<html>');
        const point = (c: string) => {
          if (existsSync(join(root, 'current'))) unlinkSync(join(root, 'current'));
          symlinkSync(`versions/${name(c)}`, join(root, 'current'), 'dir');
          writeFileSync(join(root, 'install.json'), JSON.stringify({ version: '0.4.25-dev.0', versionDir: `versions/${name(c)}`, source: checkout, installedAt: new Date(now).toISOString(), commit: sha(c), channel: 'dev' }));
        };
        point('a'); process.env[PROVEN_VERSIONS_ENV] = sha('2');
        // The child uses the real worker and folders, with a fake clock and process list for reproducibility.
        writeFileSync(script, `import { work } from ${JSON.stringify(worker)};\nimport { pruneDevVersions } from ${JSON.stringify(updater)};\nimport { existsSync, writeFileSync } from 'node:fs';\nimport { join } from 'node:path';\nconst [root, marker, gate, cutoff, now] = process.argv.slice(2);\nconst base = Number(now); let calls = 0;\nDate.now = () => base + ((++calls > 1 && ['1','3','4','6'].filter(c => !existsSync(join(root, 'versions', '0.4.25-dev.0-' + c.repeat(12)))).length >= Number(cutoff)) ? 120001 : 0);\nconst yes = () => ({ status: 0, stdout: '00:01 bun\\n', stderr: '' });\nconst list = () => ({ status: 0, stdout: process.pid + ' ' + process.getuid() + ' bun\\n', stderr: '' });\nconst scan = p => ({ status: 0, stdout: 'p' + p + '\\nfcwd\\nn' + root + '\\nftxt\\nn' + process.execPath + '\\n', stderr: '' });\nconst state = () => ({ status: 0, stdout: 'S\\n', stderr: '' });\nwork({ root, current: '${name('b')}', previous: '${name('a')}', proven: ['${sha('2')}'], keepHours: 12, most: 10, maxMs: 120_000, now: base + 48 * 3600000 }, (p, d) => { writeFileSync(marker, 'started'); while (!existsSync(gate)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10); return pruneDevVersions(p, d, list, scan, yes, state, true); });\n`);
        const children: ChildProcess[] = [], outputs = new Map<ChildProcess, string>();
        const start = () => {
          const child = spawn(process.execPath, [script, root, marker, gate, String(cutoff), String(now)], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
          children.push(child); outputs.set(child, '');
          child.stdout!.on('data', data => outputs.set(child, outputs.get(child) + String(data)));
          return child;
        };
        let first: ChildProcess | undefined;
        const lines: string[] = [];
        const device = createRailInstallDevice('hq', undefined, { origin: async () => '/src', run: async (_host, argv) => {
          if (argv[0] !== 'env') return argv[0] === 'eln' || argv.includes('rev-parse') ? sha('b') : '';
          const result = await runUpdateThroughRailLedger({ dev: true, restart: true, from: checkout, skipPwaBuild: true }, { cliRoot: checkout,
            checkout: { cliRoot: checkout, installRoot: root, readinessHosts: [], packageVersion: () => '0.4.25-dev.0', os: 'linux', allowLiveRestart: true,
              railNexusHosted: () => false, telegramRunnerInstalled: () => false, serverBun: () => ({ outcome: 'kept', said: 'sim', undo: () => true }),
              compileCli() {}, suppressTriggerRegistration: true, kickDocsIndex() {}, notice() {}, alert() {}, out: { log: s => lines.push(s), error() {} },
              devCleanup: () => { assert.equal(projectRail(readRailRows(root)).lastByKind.install?.rc, 0); first = start(); },
              git: (_cwd, args) => ({ status: 0, stdout: args.includes('--show-toplevel') ? `${checkout}\n` : args.includes('--verify') ? `${sha('b')}\n` : '', stderr: '' }),
              run: cmd => { if (cmd === 'bash') { mkdirSync(join(versions, name('b'), 'node_modules/elanous/bin'), { recursive: true }); writeFileSync(join(versions, name('b'), 'node_modules/elanous/bin/elanous.mjs'), '// new'); point('b'); } return { status: 0, stderr: '' }; },
            }, ledger: { stateRoot: root, host: 'host-a', env: { ELANOUS_ACTOR: 'OP' }, terminal: { tty: false, user: null }, incident: () => {} } });
          assert.equal(result.exitCode, 0, result.reason); assert.equal(result.installedVersion, name('b')); assert.equal(result.prune, undefined);
          return lines.join('\n');
        } }, { proven: () => [sha('2')] });
        const facts = resolveFacts({ policy: null, actors: ['host-a', 'server'].map(host => ({ id: `host:${host}`, kind: 'host', host, declaredState: 'on', state: 'on', reason: null,
          meta: { tags: ['os:linux', 'role:hand'], registryHealth: 'ready', health: 'healthy' } })) });
        const errors: string[] = [];
        const rc = await railLedgerRun([], { stateRoot: root, host: 'host-a', railAllowed: () => true, readWorldFacts: () => facts,
          installHost: device, installProbe: () => undefined, out() {}, err: s => errors.push(s), env: { ELANOUS_ACTOR: 'OP' }, incident() {} },
        { worldHosts: true, pin: sha('b'), hosts: 'server', railDir: join(root, 'rail') });
        assert.equal(rc, 0, errors.join(' · ')); assert.ok(first);
        assert.deepEqual(projectRail(readRailRows(root)).lastByKind.rail?.installedHosts, ['server']);
        const receipt = readFileSync(join(root, 'install.json'), 'utf8');
        if (cutoff !== 0) {
          await waitFor(() => existsSync(marker));
          assert.equal(first.exitCode, null, 'install returned while cleanup is still running');
          const second = start(), secondDone = ended(second); await secondDone;
          assert.match(outputs.get(second) ?? '', /another clean-up is running/);
          if (label === 'two') {
            const stopped = ended(first); first.kill('SIGKILL'); await stopped;
            assert.equal(readFileSync(join(root, 'install.json'), 'utf8'), receipt);
            assert.ok(existsSync(join(versions, name('b'))));
            first = start(); await waitFor(() => first!.exitCode !== null || existsSync(marker));
          }
        }
        const finished = ended(first); writeFileSync(gate, 'go'); await finished;
        assert.equal(readdirSync(versions).filter(n => '1346'.split('').some(c => n === name(c))).length, 4 - expected, outputs.get(first));
        for (const c of '2ab') assert.ok(existsSync(join(versions, name(c))), `${c} must stay`);
        assert.equal(readFileSync(join(root, 'install.json'), 'utf8'), receipt);
        if (cutoff !== 99) assert.match(outputs.get(first) ?? '', /time ended/);
      }
      ctx.recorder.event('install.detached-cleanup', { cases: 3 });
      return { ok: true };
    } finally { if (savedProof === undefined) delete process.env[PROVEN_VERSIONS_ENV]; else process.env[PROVEN_VERSIONS_ENV] = savedProof; }
  },
}];
