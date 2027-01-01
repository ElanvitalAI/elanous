import { spawn } from 'node:child_process';
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { EXTRA_OPS_ROOTS_ENV } from '../../../instance/test-write-guard.js';
import type { SimWorldScenario } from '../types.js';

function runCli(bin: string, args: readonly string[], env: Readonly<Record<string, string | undefined>>): Promise<{ code: number | null; output: string }> {
  return new Promise((ok, fail) => {
    const cleanEnv = Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) as unknown as NodeJS.ProcessEnv;
    const child = spawn(process.execPath, [bin, ...args], { env: cleanEnv, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    const timer = setTimeout(() => { child.kill(); fail(new Error('CLI timed out')); }, 30000);
    child.stdout.on('data', b => { output += b; });
    child.stderr.on('data', b => { output += b; });
    child.on('error', fail);
    child.on('close', code => { clearTimeout(timer); ok({ code, output }); });
  });
}

function listenSocket(sockPath: string, onConnect: () => void): Promise<() => Promise<void>> {
  const server = createServer(socket => { onConnect(); socket.destroy(); });
  return new Promise((ok, fail) => {
    server.listen(sockPath, () => ok(() => new Promise<void>(done => server.close(() => done())))).once('error', fail);
  });
}

const NEED_MSG = 'a separate test settings folder is required';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TEST-WITHOUT-ITS-MARK',
  title: 'A test that lost its mark does not reach the installed app',
  async run(ctx) {
    const tree = resolve(import.meta.dir, '../../../..');
    const sourceBin = join(tree, 'bin/elanous.mjs');
    const sourceTs = join(tree, 'src/index.ts');

    // Fake installed entry outside the checkout resolving real product modules.
    const installed = join(ctx.universeRoot, 'installed', 'node_modules', 'elanous');
    mkdirSync(join(installed, 'bin'), { recursive: true });
    for (const dir of ['src', 'node_modules', 'graphs', 'plugins']) symlinkSync(realpathSync(join(tree, dir)), join(installed, dir), 'dir');
    const installedEntry = join(installed, 'bin', 'elanous.mjs');
    writeFileSync(installedEntry, ctx.readProduct('bin/elanous.mjs'));

    // 1. C1: Test child with a cleaned environment (no NODE_ENV, no BUN_TEST, no ELANOUS_* markers).
    const personHome = join(ctx.universeRoot, 'person-home');
    const personOps = join(personHome, '.elanous');
    mkdirSync(join(personOps, 'els'), { recursive: true });
    mkdirSync(join(personHome, '.elanous-hq'), { recursive: true });
    writeFileSync(join(personHome, '.elanous-hq', 'host'), 'sim-person-box\n');

    let personConnections = 0;
    const closePerson = await listenSocket(join(personOps, 'els', 'els.sock'), () => { personConnections++; });
    try {
      const cleanedEnv: Record<string, string | undefined> = {
        PATH: process.env.PATH,
        HOME: personHome,
        [EXTRA_OPS_ROOTS_ENV]: personOps,
      };
      for (const bin of [sourceBin, sourceTs, installedEntry]) {
        const res = await runCli(bin, ['where', '--json'], cleanedEnv);
        if (res.code !== 1 || personConnections !== 0) {
          return { ok: false, reason: 'cleaned-env test child did not stop before reaching installed app', diff: `bin=${bin} code=${res.code} connections=${personConnections} out=${res.output}` };
        }
        if (!res.output.includes(NEED_MSG)) {
          return { ok: false, reason: 'cleaned-env test child did not name missing settings folder', diff: res.output };
        }
      }

      // E1: Command typed in a source tree on a non-test computer works as before.
      const personEnv: Record<string, string | undefined> = { PATH: process.env.PATH, HOME: personHome, NODE_ENV: 'production' };
      const personWhere = await runCli(sourceBin, ['where', '--json'], personEnv);
      if (personWhere.code !== 0 || !personWhere.output.includes('"kind": "prod"')) {
        return { ok: false, reason: 'source-tree command on non-test computer failed', diff: `code=${personWhere.code} out=${personWhere.output}` };
      }
    } finally {
      await closePerson();
    }

    // 2. A server that runs our tests also runs our fleet: an ordinary command works there as anywhere.
    const testHome = join(ctx.universeRoot, 'test-computer-home');
    const testOps = join(testHome, '.elanous');
    mkdirSync(join(testOps, 'els'), { recursive: true });
    mkdirSync(join(testOps, 'resource-ledger'), { recursive: true });
    mkdirSync(join(testHome, '.elanous-hq'), { recursive: true });
    writeFileSync(join(testHome, '.elanous-hq', 'host'), 'sim-test-box\n');
    const ledgerEvent = {
      event: 'world-actor',
      at: '2026-12-25T00:00:00.000Z',
      by: 'GUARDIAN',
      actor: {
        id: 'host:sim-test-box',
        kind: 'host',
        host: 'sim-test-box',
        mode: 'owner',
        registered: true,
        declaredState: 'on',
        present: true,
        meta: {
          tags: ['role:test'],
          roles: ['test'],
          registryState: 'active',
          registryHealth: 'ready',
        },
      },
    };
    writeFileSync(join(testOps, 'resource-ledger', 'events.jsonl'), `${JSON.stringify(ledgerEvent)}\n`);

    const there = await runCli(sourceBin, ['where', '--json'], { PATH: process.env.PATH, HOME: testHome, NODE_ENV: 'production' });
    if (there.code !== 0 || !there.output.includes('"kind": "prod"')) {
      return { ok: false, reason: 'an ordinary command on a test computer was refused', diff: `code=${there.code} out=${there.output}` };
    }

    return { ok: true };
  },
}];
