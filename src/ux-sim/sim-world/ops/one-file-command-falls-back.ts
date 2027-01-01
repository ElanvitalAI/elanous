// The real CLI runs in an isolated installation. Only volatile host memory is faked.
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runServiceFile, serviceFile } from '../../../version/service-file.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ONE-FILE-COMMAND-FALLS-BACK',
  title: 'Loading failures fall back before CLI startup (partial)',
  async run(ctx) {
    const own = globalThis as { __elnService?: string; __elnServiceStarted?: boolean };
    const root = join(ctx.universeRoot, 'package'), bin = join(root, 'bin'), service = join(root, 'service');
    mkdirSync(service, { recursive: true });
    try {
      for (const command of ['doctor', 'onboarding', 'ai']) {
        const body = `throw new Error('loading failed: ${command}');`;
        const file = join(service, 'elanous.js');
        writeFileSync(file, body);
        writeFileSync(join(service, 'ready.json'), JSON.stringify({ bytes: Buffer.byteLength(body), sha256: createHash('sha256').update(body).digest('hex') }));
        const argv = ['bun', 'elanous.mjs', command, '--json'];
        if (serviceFile(bin, argv, {}) !== file) return simWorldFailure('valid bundle was not selected', 'valid bundle not selected');
        const result = await runServiceFile(bin, `${file}?${command}`, argv);
        ctx.recorder.event('loading-failure', { command, fallback: result === false });
        if (result !== false) return simWorldFailure(`${command} did not request fallback`, 'loading failure not handled');
      }
      const started = join(service, 'started.js');
      writeFileSync(started, `globalThis.__elnServiceStarted = true; throw new Error('work failed');`);
      let threw = false;
      try { await runServiceFile(bin, started, ['bun', 'elanous.mjs', 'doctor']); } catch { threw = true; }
      if (!threw) return simWorldFailure('started command requested a retry', 'started command retried');
      delete own.__elnService;
      delete own.__elnServiceStarted;

      // A package copy uses the actual entry and source, while the bundle and home are fake devices.
      const checkout = resolve(import.meta.dir, '../../../..'), installed = join(ctx.universeRoot, 'installed');
      const home = join(ctx.universeRoot, 'home'), executable = join(installed, 'bin', 'elanous.mjs');
      mkdirSync(join(installed, 'bin'), { recursive: true });
      mkdirSync(join(installed, 'service'), { recursive: true });
      mkdirSync(home, { recursive: true });
      for (const name of readdirSync(checkout)) {
        if (name !== 'bin' && name !== 'service' && name !== '.git')
          symlinkSync(join(checkout, name), join(installed, name));
      }
      copyFileSync(join(checkout, 'bin', 'elanous.mjs'), executable);
      const broken = `throw new Error('load failed');\n`;
      writeFileSync(join(installed, 'service', 'elanous.js'), broken);
      writeFileSync(join(installed, 'service', 'ready.json'), JSON.stringify({ bytes: Buffer.byteLength(broken), sha256: createHash('sha256').update(broken).digest('hex') }));
      const preload = join(ctx.universeRoot, 'host.mjs');
      // Fix only the external memory observation: actual free memory changes between the two runs.
      writeFileSync(preload, `import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module'; const read = fs.readFileSync; fs.readFileSync = function(path, ...args) { if (String(path) === '/proc/meminfo') return 'MemTotal: 8000000 kB\\nMemAvailable: 6000000 kB\\n'; return read.call(this, path, ...args); }; syncBuiltinESMExports();`);
      const env = { HOME: home, PATH: process.env.PATH ?? '', LANG: 'C.UTF-8', ELANOUS_STATE_DIR: join(home, 'state'), ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_FAST_ROUTER: '0' };
      const run = async (source: boolean, ...args: string[]) => {
        const child = Bun.spawn([process.execPath, '--preload', preload, executable, ...(args.length ? args : ['doctor', '--json'])], {
          cwd: checkout, env: { ...env, ...(source ? { ELANOUS_SERVICE_FILE: '0' } : {}) }, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
        });
        const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
        return { code, stdout, stderr };
      };
      const source = await run(true), fallback = await run(false);
      ctx.recorder.event('doctor-json', { sourceExit: source.code, fallbackExit: fallback.code });
      if (source.code !== 0 || fallback.code !== 0) return simWorldFailure(`doctor exit: source ${source.code}, fallback ${fallback.code}; ${source.stderr}; ${fallback.stderr}`, 'doctor failed');
      if (!existsSync(join(installed, 'service', 'failure.json')) || JSON.parse(readFileSync(join(installed, 'service', 'failure.json'), 'utf8')).message !== 'Service file ended early; error details unavailable or withheld for privacy.')
        return simWorldFailure('the broken bundle was not observed', 'bundle not selected');
      try {
        if (JSON.stringify(JSON.parse(source.stdout)) !== JSON.stringify(JSON.parse(fallback.stdout)))
          return simWorldFailure('doctor JSON differs from source', 'doctor JSON differs');
      } catch { return simWorldFailure('doctor did not emit JSON', 'invalid doctor JSON'); }

      // Drive the shipped entry a second time, injecting a failure only at its registry import.
      const entry = readFileSync(executable, 'utf8');
      const lateEntry = entry.replace("import('../src/index.ts')", "import('./fails-on-load.mjs')");
      if (lateEntry === entry) return simWorldFailure('registry import not found in entry', 'late failure not injected');
      writeFileSync(join(installed, 'bin', 'late.mjs'), lateEntry);
      writeFileSync(join(installed, 'bin', 'fails-on-load.mjs'), "throw new Error('registry loading failed');\n");
      const late = "await import('../bin/late.mjs');\n";
      writeFileSync(join(installed, 'service', 'elanous.js'), late);
      writeFileSync(join(installed, 'service', 'ready.json'), JSON.stringify({ bytes: Buffer.byteLength(late), sha256: createHash('sha256').update(late).digest('hex') }));
      const lateFallback = await run(false);
      ctx.recorder.event('doctor-late-load', { exit: lateFallback.code });
      if (lateFallback.code !== 0) return simWorldFailure(`late-loading doctor exit ${lateFallback.code}: ${lateFallback.stderr}`, 'late loading did not fall back');
      try {
        if (JSON.stringify(JSON.parse(source.stdout)) !== JSON.stringify(JSON.parse(lateFallback.stdout)))
          return simWorldFailure('late-loading doctor JSON differs from source', 'late doctor JSON differs');
      } catch { return simWorldFailure('late-loading doctor did not emit JSON', 'invalid late doctor JSON'); }
      for (const command of ['onboarding', 'ai']) {
        const fromSource = await run(true, command, '--help');
        const fromLate = await run(false, command, '--help');
        if (fromSource.code !== fromLate.code || fromSource.stdout !== fromLate.stdout)
          return simWorldFailure(`${command} late-load output or exit differs from source`, 'late command differs');
      }
      // Compare actual read-only calls, including a rejected invocation, through the installed entry.
      for (const args of [['doctor', '--onboarding', '--json'], ['ai', '--json'], ['onboarding'], ['ai', 'login', 'not-a-provider']]) {
        const fromSource = await run(true, ...args);
        const fromLate = await run(false, ...args);
        ctx.recorder.event('command-equivalence', { args, sourceExit: fromSource.code, fallbackExit: fromLate.code });
        if (fromSource.code !== fromLate.code || fromSource.stdout !== fromLate.stdout || fromSource.stderr !== fromLate.stderr)
          return simWorldFailure(`${args.join(' ')} late-load output or exit differs from source`, 'command differs');
      }
      // The real entry reaches this fake command, which records one side effect and fails.
      const calls = join(ctx.universeRoot, 'work-count');
      writeFileSync(join(installed, 'bin', 'fails-on-load.mjs'), `import { appendFileSync } from 'node:fs'; export async function runCli() { appendFileSync(${JSON.stringify(calls)}, 'x'); throw new Error('work failed'); }\n`);
      const worked = await run(false);
      if (worked.code === 0 || !existsSync(calls) || readFileSync(calls, 'utf8') !== 'x')
        return simWorldFailure('started command did not fail exactly once', 'started command retried');
      return { ok: true };
    } finally { delete own.__elnService; delete own.__elnServiceStarted; }
  },
}];
