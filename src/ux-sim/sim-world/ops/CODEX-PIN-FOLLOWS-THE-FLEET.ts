import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { runtimeRoot } from '../../../instance/cli-bin.js';
import { checkReadiness } from '../../../cli/doctor-readiness.js';
import { applyDoctorFixes } from '../../../cli/doctor-fix.js';
import { installStaticTool, linuxArch } from '../../../cli/doctor-static-tools.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CODEX-PIN-FOLLOWS-THE-FLEET',
  title: 'Doctor installs the fleet codex and rejects a corrupt release',
  async run(ctx) {
    const policy = parse(readFileSync(join(runtimeRoot(), 'graphs/policies/doctor-codex.yaml'), 'utf8')) as { version: string; sha256: Record<string, string>; host_sha256: Record<string, string> };
    const arch = linuxArch();
    if (process.platform !== 'linux' || !arch) return simWorldFailure('Server required', 'Linux x86_64 or aarch64 required');
    // SimKit sandboxes deliberately have no DNS. Use local archive fixtures, while the
    // separate live-release test exercises the actual published binaries and digests.
    const fixtureRoot = join(ctx.universeRoot, 'fixture-runtime');
    cpSync(join(runtimeRoot(), 'graphs/policies'), join(fixtureRoot, 'graphs/policies'), { recursive: true });
    const archives = join(ctx.universeRoot, 'archives');
    mkdirSync(archives, { recursive: true });
    const fixturePolicy = { ...policy, sha256: { ...policy.sha256 }, host_sha256: { ...policy.host_sha256 } };
    for (const name of ['codex', 'codex-code-mode-host'] as const) {
      const member = `${name}-${arch}-unknown-linux-musl`;
      writeFileSync(join(archives, member), `#!/bin/sh\necho codex-cli ${policy.version}\n`, { mode: 0o755 });
      execFileSync('tar', ['-czf', join(archives, `${member}.tar.gz`), '-C', archives, member]);
      const digest = createHash('sha256').update(readFileSync(join(archives, `${member}.tar.gz`))).digest('hex');
      (name === 'codex' ? fixturePolicy.sha256 : fixturePolicy.host_sha256)[arch] = digest;
    }
    writeFileSync(join(fixtureRoot, 'graphs/policies/doctor-codex.yaml'), stringify(fixturePolicy));
    const previousRoot = process.env.ELANOUS_RUNTIME_ROOT;
    process.env.ELANOUS_RUNTIME_ROOT = fixtureRoot;
    try {
      const downloadFixture = (command: string, args: readonly string[]) => {
        if (command === 'curl') {
          const url = args.at(-1)!;
          const file = url.split('/').at(-1)!;
          if (!url.includes(`/rust-v${policy.version}/`) || !existsSync(join(archives, file))) return { status: 1, stderr: `unexpected release URL ${url}` };
          copyFileSync(join(archives, file), args[args.indexOf('-o') + 1]!);
          return { status: 0, stderr: '' };
        }
        const result = spawnSync(command, [...args], { encoding: 'utf8' });
        return { status: result.status, stderr: result.stderr ?? '' };
      };
      const fixtureInstall = (name: Parameters<typeof installStaticTool>[0], dest: string) => installStaticTool(name, arch, dest, { run: downloadFixture });
      const fixtureSmoke = (_name: string, dest: string) => spawnSync(dest, ['--help']).status === 0;
      const prefix = join(ctx.universeRoot, 'doctor');
      const env = { ...process.env, ELANOUS_INSTALL_PREFIX: prefix };
      const base = { platform: 'linux' as const, distro: 'unknown' as const, rgOnPath: true, ghOnPath: true, nodeOnPath: true, codexNeedsNode: false, codexCodeModeHost: true };
      const only = new Set(['static-tools'] as const);
      const absent = { ...base, codexOnPath: false };
      const fresh = applyDoctorFixes({ env, home: ctx.universeRoot, readiness: absent, setupTools: true, installStaticTool: fixtureInstall, smokeCheck: fixtureSmoke }, true, only);
      const freshItem = fresh.items.find(x => x.id === 'static-tools');
      const binary = join(prefix, 'bin/codex');
      if (freshItem?.result !== 'fixed') return simWorldFailure('Fresh install failed', JSON.stringify(freshItem));
      const commandEnv = { ...env, PATH: `${join(prefix, 'bin')}:${process.env.PATH ?? ''}` };
      const version = execFileSync('codex', ['--version'], { encoding: 'utf8', env: commandEnv }).trim();
      if (!version.endsWith(` ${policy.version}`)) return simWorldFailure('Wrong version', version);
      if (!freshItem.reason?.includes('sha256 verified') || !/^[a-f0-9]{64}$/.test(policy.sha256[arch] ?? '')) return simWorldFailure('No checksum evidence', JSON.stringify(freshItem));
      const oldBinary = `${binary}.old-fixture`;
      writeFileSync(oldBinary, '#!/bin/sh\necho codex-cli 0.1.0\n', { mode: 0o755 });
      renameSync(oldBinary, binary);
      const oldVersion = execFileSync(binary, ['--version'], { encoding: 'utf8' }).trim().split(' ').at(-1)!;
      const old = { ...base, codexOnPath: true, codexVersion: oldVersion };
      const line = checkReadiness(old).items.find(x => x.id === 'harness-tools');
      if (!line?.evidence.includes(policy.version) || !line.evidence.includes('0.1.0')) return simWorldFailure('No skew line', JSON.stringify(line));
      const fixed = applyDoctorFixes({ env, home: ctx.universeRoot, readiness: old, installStaticTool: fixtureInstall, smokeCheck: fixtureSmoke }, true, only);
      if (fixed.items.find(x => x.id === 'static-tools')?.result !== 'fixed' || !execFileSync('codex', ['--version'], { encoding: 'utf8', env: commandEnv }).trim().endsWith(` ${policy.version}`)) return simWorldFailure('Skew fix failed', JSON.stringify(fixed));
      const badDest = join(ctx.universeRoot, 'bad/codex');
      const bad = installStaticTool('codex', arch, badDest, { run: () => ({ status: 0, stderr: '' }), readFile: () => Buffer.from('corrupt release') });
      if (bad.ok || !bad.detail.includes('sha256 mismatch') || existsSync(badDest)) return simWorldFailure('Corrupt download accepted', JSON.stringify(bad));
      const badPrefix = join(ctx.universeRoot, 'bad-doctor');
      const failed = applyDoctorFixes({ env: { ...env, ELANOUS_INSTALL_PREFIX: badPrefix }, home: ctx.universeRoot, readiness: absent, installStaticTool: (name, dest) => installStaticTool(name, arch, dest, { run: () => ({ status: 0, stderr: '' }), readFile: () => Buffer.from('corrupt release') }) }, true, only);
      const failure = failed.items.find(x => x.id === 'static-tools');
      if (failure?.result !== 'failed' || !failure.reason?.includes('sha256 mismatch') || existsSync(join(badPrefix, 'bin/codex')) || existsSync(join(badPrefix, 'bin/codex-code-mode-host'))) return simWorldFailure('Doctor did not refuse corruption', JSON.stringify(failure));
      ctx.recorder.event('codex.policy', { version, checksum: policy.sha256[arch], mismatch: bad.detail });
      return { ok: true };
    } finally {
      if (previousRoot === undefined) delete process.env.ELANOUS_RUNTIME_ROOT;
      else process.env.ELANOUS_RUNTIME_ROOT = previousRoot;
    }
  },
}];
