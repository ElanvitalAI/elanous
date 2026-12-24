import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { fetchRemoteGateArtifacts, newRemoteArtifactDir } from '../../../self-implement/gate-artifacts.js';
import { join } from 'node:path';
import { dispatchHeavyCheck, GATE_REMOTE_DEFAULTS, SLOT_DIR, type GateRemoteRunner } from '../../../self-implement/gate-remote.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-GATE-MSB1-REMOTE-FETCH-UNMEASURED-PROOF',
  title: 'Remote gate recovers the stale msb1 slot and retries failed hosts',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'msb1-fetch');
    mkdirSync(root, { recursive: true });
    const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
    const git = (...args: string[]) => {
      const r = spawnSync('git', args, { cwd: root, env, encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
      return r.stdout.trim();
    };
    const artifactDir = newRemoteArtifactDir();
    try {
      const mirror = join(root, 'mirror.git'); const src = join(root, 'src');
      git('init', '-q', '--bare', mirror); git('init', '-q', src);
      git('-C', src, '-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'base');
      const base = git('-C', src, 'rev-parse', 'HEAD');
      mkdirSync(join(src, 'test'), { recursive: true });
      writeFileSync(join(src, 'test', 'sample.test.ts'), "import { test, expect } from 'bun:test';\ntest('real measurement', () => expect(2 + 2).toBe(4));\n");
      git('-C', src, 'add', '.');
      git('-C', src, '-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-q', '-m', 'test');
      const live = git('-C', src, 'rev-parse', 'HEAD');
      git('-C', src, 'push', '-q', mirror, `HEAD:refs/heads/main`, `HEAD:refs/elanous/gate/${live}`, `${base}:refs/elanous/gate/${base}`);
      const home = join(root, 'home'); const slot = join(home, '.cache/elanous/gate-remote/slot1/checkout');
      mkdirSync(join(home, '.cache/elanous/gate-remote/slot1'), { recursive: true });
      git('clone', '-q', '--shared', mirror, slot); git('-C', slot, 'checkout', '-q', '--detach', live);
      git('-C', src, '-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'pruned');
      const dead = git('-C', src, 'rev-parse', 'HEAD');
      git('-C', src, 'push', '-q', mirror, 'HEAD:refs/heads/temp');
      const worktree = join(root, 'stale-worktree');
      git('-C', slot, 'worktree', 'add', '-q', '--detach', worktree, dead);
      rmSync(worktree, { recursive: true, force: true });
      git('--git-dir', mirror, 'update-ref', '-d', 'refs/heads/temp');
      git('--git-dir', mirror, 'reflog', 'expire', '--expire=now', '--all');
      git('--git-dir', mirror, 'prune', '--expire=now');
      const bin = join(home, '.bun/bin'); mkdirSync(bin, { recursive: true });
      writeFileSync(join(bin, 'bun'), `#!/bin/sh\nif [ "$1" = install ]; then exit 0; fi\nexec ${JSON.stringify(process.execPath)} "$@"\n`, { mode: 0o755 });
      const gateModule = fileURLToPath(new URL('../../../self-implement/gate-cli.ts', import.meta.url));
      const realBun = process.execPath;
      const driver = join(root, 'run-gate.ts');
      writeFileSync(driver, `import { runSelfGateCliAsync } from ${JSON.stringify(gateModule)};\nconst result = await runSelfGateCliAsync(process.cwd(), { base: ${JSON.stringify(base)}, shards: 1, fixedShardDistribution: true, artifactDir: ${JSON.stringify(artifactDir)}, noInherit: true }, { runIsolationGate: () => 0, runMockModuleRestoreGate: () => 0, runModelHardcodeGate: () => 0, runDaemonPortGate: () => 0, runAndroidGate: () => 0, runIosGate: () => 0, runPwaGate: () => 0 });\nconsole.log(result.lines.join('\\n')); process.exitCode = result.exitCode;\n`);
      const measuredHosts: string[] = []; const measuredOutput: string[] = []; const measuredErrors: string[] = [];
      const transport: GateRemoteRunner = {
        local(_cmd, args, cwd) {
          if (args[0] === 'push') return { rc: 0, stdout: '', stderr: '' }; // refs already delivered to the fake mirror
          if (args[0] === 'rev-parse' && args.includes('origin/main^{commit}')) return { rc: 0, stdout: `${base}\n`, stderr: '' };
          const r = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
          return { rc: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
        },
        ssh(host, script, timeoutMs) {
          measuredHosts.push(host);
          // The ssh boundary maps the remote host's lock filesystem into this fake device.
          const isolatedScript = script.replace(SLOT_DIR, join(root, 'locks'));
          const r = spawnSync('sh', ['-s'], { input: isolatedScript, env: { ...env, HOME: home, PATH: `${bin}:${process.env.PATH}` }, timeout: timeoutMs });
          return { rc: r.status, stdout: r.stdout ?? Buffer.alloc(0), stderr: r.stderr ?? Buffer.alloc(0) };
        },
      };
      const measuredRc = await dispatchHeavyCheck({ tool: 'self-gate', repo: src, commit: live, flags: { local: false },
        remoteArgv: [realBun, driver], stableCheckout: true, candidates: () => ['msb1', 'minih'], noLocalFallback: true,
        runLocal: () => 9,
      }, { runner: transport, settings: { ...GATE_REMOTE_DEFAULTS, mirror, hostCap: 1, slotWaitSeconds: 0 }, env: { NODE_ENV: 'production' }, load1: 1,
        write: { out: d => measuredOutput.push(String(d)), err: d => measuredErrors.push(String(d)) } });
      const hosts: string[] = []; const errors: string[] = []; let local = 0;
      const runner: GateRemoteRunner = {
        local(_cmd, args) {
          if (args[0] === 'status') return { rc: 0, stdout: '', stderr: '' };
          if (args[0] === 'cat-file') return { rc: 0, stdout: 'commit\n', stderr: '' };
          if (args[0] === 'rev-parse') return { rc: 0, stdout: `${live}\n`, stderr: '' };
          if (args[0] === 'config') return { rc: 1, stdout: '', stderr: '' };
          return { rc: 0, stdout: '', stderr: '' };
        },
        ssh(host) {
          hosts.push(host);
          return host === 'msb1' ? { rc: 97, stdout: '', stderr: '\n__GATE_REMOTE_INFRA=fetch\n' }
            : { rc: 0, stdout: 'checked\n', stderr: '\n__GATE_REMOTE_RC=0\n' };
        },
      };
      const rc = await dispatchHeavyCheck({ tool: 'ci-typecheck-changed', repo: '/r', flags: { local: false, remote: 'msb1' }, remoteArgv: ['check'],
        candidates: () => ['msb1', 'minih'], noLocalFallback: true, runLocal: () => { local++; return 9; },
      }, { runner, settings: { ...GATE_REMOTE_DEFAULTS, slotWaitSeconds: 0 }, env: { NODE_ENV: 'production' }, load1: 1,
        write: { out: () => undefined, err: (d) => errors.push(typeof d === 'string' ? d : Buffer.from(d).toString()) } });
      const other = { rc, local, hosts, error: errors.join('') };
      const fetched = fetchRemoteGateArtifacts({ host: 'msb1', remoteDir: artifactDir, localDir: join(root, 'received'), ssh: (_host, command, timeoutMs) => {
        const r = spawnSync('sh', ['-s'], { input: command, timeout: timeoutMs });
        return { rc: r.status, stdout: r.stdout ?? Buffer.alloc(0), stderr: r.stderr ?? Buffer.alloc(0) };
      } });
      const summary = fetched.ok ? JSON.parse(readFileSync(fetched.summaryPath, 'utf8')) : null;
      const checks: [string, boolean][] = [
        [`C1 msb1 measured: rc=${measuredRc} hosts=${measuredHosts} stdout=${measuredOutput} stderr=${measuredErrors} fetch=${JSON.stringify(fetched)} summary=${JSON.stringify(summary)}`, measuredRc === 0 && measuredHosts.join(',') === 'msb1' && fetched.ok && summary?.remoteHost === 'msb1' && summary?.verdict === 'passed' && summary?.introduced === 0 && summary?.unknown === 0 && fetched.junitFiles.length === 1 && summary?.shardsDetail?.[0]?.current?.rc === 0 && summary?.shardsDetail?.[0]?.current?.junitPath === fetched.junitFiles[0]],
        [`E1 retry reports failed host: ${JSON.stringify(other)}`, other.rc === 0 && other.local === 0 && other.hosts.join(',') === 'msb1,minih' && other.error.includes('msb1') && other.error.includes('next candidate minih')],
        [`U1 stale slot object absent before gate`, spawnSync('git', ['-C', slot, 'cat-file', '-e', dead], { env }).status !== 0],
      ];
      ctx.recorder.event('msb1.remote-fetch', { rc: measuredRc, hosts: measuredHosts, stdout: measuredOutput, stderr: measuredErrors, retry: other });
      const failed = checks.filter(([, ok]) => !ok).map(([message]) => message);
      return failed.length ? simWorldFailure(failed.join('\n'), failed[0]) : { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); rmSync(artifactDir, { recursive: true, force: true }); }
  },
}];
