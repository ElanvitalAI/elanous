import { mkdirSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { EXTRA_OPS_ROOTS_ENV } from '../../../instance/test-write-guard.js';
import { spawnElanous } from '../../../instance/spawn-elanous.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TEST-NEVER-REACHES-THE-INSTALLED-APP',
  title: 'A test command cannot reach the installed app without separate settings',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'home');
    const ops = join(home, '.elanous');
    mkdirSync(join(ops, 'els'), { recursive: true });
    // The fake installed entry is outside the checkout but resolves its real product modules.
    const installed = join(home, 'node_modules', 'elanous');
    mkdirSync(join(installed, 'bin'), { recursive: true });
    const tree = resolve(import.meta.dir, '../../../..');
    for (const dir of ['src', 'node_modules', 'graphs', 'plugins']) symlinkSync(realpathSync(join(tree, dir)), join(installed, dir), 'dir');
    const entry = join(installed, 'bin', 'elanous.mjs');
    writeFileSync(entry, ctx.readProduct('bin/elanous.mjs'));
    const run = (bin: string, nodeEnv: 'test' | 'production', stateDir: string, args = ['where', '--json']) => new Promise<{ code: number | null; output: string }>((ok, fail) => {
      const child = spawnElanous(args, { bin, stateDir, env: { PATH: process.env.PATH, HOME: home, NODE_ENV: nodeEnv, [EXTRA_OPS_ROOTS_ENV]: ops } });
      let output = '';
      const timer = setTimeout(() => { child.kill(); fail(new Error('CLI timed out')); }, 30000);
      child.stdout!.on('data', b => { output += b; });
      child.stderr!.on('data', b => { output += b; });
      child.on('error', fail);
      child.on('close', code => { clearTimeout(timer); ok({ code, output }); });
    });
    let connections = 0;
    const server = createServer(socket => { connections++; socket.destroy(); });
    await new Promise<void>((ok, fail) => server.listen(join(ops, 'els', 'els.sock'), ok).once('error', fail));
    try {
      for (const bin of [join(tree, 'bin/elanous.mjs'), join(tree, 'src/index.ts')]) {
        const result = await run(bin, 'test', ops);
        if (result.code !== 1 || connections !== 0) return { ok: false, reason: 'test command from the source did not stop before sending', diff: `exit=${result.code} connections=${connections} ${result.output}` };
        if (!result.output.includes('a separate test settings folder is required')) return { ok: false, reason: 'missing settings folder was not named', diff: result.output };
      }
      const test = await run(entry, 'test', ops);
      if (test.code !== 1 || connections !== 0 || !test.output.includes('a separate test settings folder is required'))
        return { ok: false, reason: 'test command reached installed app', diff: test.output };
    } finally { await new Promise<void>(ok => server.close(() => ok())); }
    const stopped = await run(entry, 'test', ops);
    if (stopped.code !== 1 || !stopped.output.includes('a separate test settings folder is required'))
      return { ok: false, reason: 'test did not stop when app was offline', diff: stopped.output };
    const written = readdirSync(ops, { recursive: true }).filter(name => !String(name).startsWith('els'));
    if (written.length) return { ok: false, reason: 'a refused test wrote into the installed settings', diff: written.join(' ') };
    const person = await run(entry, 'production', ops);
    if (person.code !== 0 || !person.output.includes('"kind": "prod"'))
      return { ok: false, reason: 'installed command did not work', diff: person.output };
    // --test makes its own folder beside the source, so it starts although the state folder it inherits is the installed one.
    const own = await run(join(tree, 'bin/elanous.mjs'), 'test', ops, ['--test', 'where', '--json']);
    if (own.code !== 0 || !own.output.includes('"kind": "test"') || own.output.includes(`"root": "${ops}"`))
      return { ok: false, reason: '--test no longer starts on its own settings', diff: own.output };
    // The three official commands of a source tree, on the installed settings as before.
    const official = [[['git', '--help'], 'git'], [['harness', 'say', '--help'], 'harness say'], [['--test', 'git', '--help'], 'git']] as const;
    const typed = await Promise.all(official.map(async ([args, says]) => ({ args, says, ...await run(join(tree, 'bin/elanous.mjs'), 'production', ops, [...args]) })));
    const stoppedOne = typed.find(t => t.code !== 0 || !t.output.includes(t.says) || t.output.includes('a separate test settings folder'));
    if (stoppedOne) return { ok: false, reason: `an official command of the source tree stopped: ${stoppedOne.args.join(' ')}`, diff: stoppedOne.output };
    return { ok: true };
  },
}];
