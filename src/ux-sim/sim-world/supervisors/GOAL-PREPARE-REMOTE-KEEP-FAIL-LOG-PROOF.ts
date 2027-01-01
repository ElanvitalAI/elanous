// 칸: PREPARE-REMOTE-KEEP-FAIL-LOG · SCENE-AUTHOR-F9181F3DB4A82A98F3374C8F
// Exercise the actual remote entry point twice (duplicate cut) and the actual release CLI.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { writePs1File } from '../../../platform/win-ps1-write.js';
import { join } from 'node:path';
import { prepareRelease, type Runner } from '../../../cli/release-cli.js';
import { simWorldScenarios as remoteScenarios } from '../ops/prepare-remote-keep-fail-log.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const run: SimWorldScenario['run'] = async ctx => {
  const remote = await remoteScenarios[0]!.run(ctx);
  if (!remote.ok) return remote;
  const root = join(ctx.universeRoot, 'nexus');
  const repoRoot = join(root, 'repo');
  const out = join(root, 'out');
  mkdirSync(join(repoRoot, 'node_modules'), { recursive: true });
  // ps1-encoding: not-ps1 writes package.json
  writeFileSync(join(repoRoot, 'package.json'), JSON.stringify({ version: '0.1.1' }));
  for (const args of [['init', '-q'], ['config', 'user.name', 'Fixture'], ['config', 'user.email', 'fixture@example.invalid'], ['add', 'package.json'], ['commit', '-qm', 'fixture']]) {
    const r = spawnSync('git', args, { cwd: repoRoot, encoding: 'utf8' });
    if (r.status !== 0) return simWorldFailure('fixture git failed', r.stderr);
  }
  const logs: string[] = [];
  const runner: Runner = (command, args, cwd) => {
    if (command === 'git') {
      if (args[0] === 'clone') return { status: 1, stdout: '', stderr: 'remote: Repository not found.' };
      const r = spawnSync(command, [...args], { cwd, encoding: 'utf8' });
      return { status: r.status, stdout: r.stdout, stderr: r.stderr };
    }
    if (command === 'bun' && args[0] === 'scripts/public-export.ts') {
      const dir = String(args[args.indexOf('--out') + 1]);
      mkdirSync(join(dir, 'scripts'), { recursive: true });
      mkdirSync(join(dir, 'apps', 'pwa'), { recursive: true });
      // ps1-encoding: not-ps1 writes uninstall.sh
      writeFileSync(join(dir, 'scripts', 'uninstall.sh'), '#!/bin/bash\n');
    } else if (command === 'bun' && args[0] === 'bin/elanous.mjs') {
      mkdirSync(join(cwd, 'apps', 'pwa', 'out'), { recursive: true });
      // ps1-encoding: not-ps1 writes index.html
      writeFileSync(join(cwd, 'apps', 'pwa', 'out', 'index.html'), '<html></html>');
    } else if (command === 'bun' && String(args[0]).endsWith('scripts/release-build.ts')) {
      const dir = String(args[args.indexOf('--out') + 1]);
      mkdirSync(dir, { recursive: true });
      const files = ['elanous.tgz', 'install.sh', 'install.ps1'].map(name => {
        const body = `fixture ${name}`;
        if (name.endsWith('.ps1')) writePs1File(join(dir, name), body);
        // ps1-encoding: not-ps1 other artifacts are a shell script and tarball
        else writeFileSync(join(dir, name), body);
        const bytes = readFileSync(join(dir, name));
        return { name, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length };
      });
      // ps1-encoding: not-ps1 fixture SHA256SUMS text
      writeFileSync(join(dir, 'SHA256SUMS'), files.map(file => `${file.sha256}  ${file.name}`).join('\n') + '\n');
      return { status: 0, stdout: JSON.stringify({ files }), stderr: '' };
    } else if (command === 'bash' && args[0] === '-s') {
      return { status: 0, stdout: '', stderr: 'installer-failure-'.repeat(70) };
    } else if (command !== 'bash' && args[0] === '--version') {
      const commit = runner('git', ['rev-parse', 'HEAD'], join(out, 'public')).stdout.trim();
      return { status: 0, stdout: `0.1.1 ${commit}`, stderr: '' };
    } else if (String(args[0]).endsWith('nexus-first-run.ts')) {
      return { status: 1, stdout: '{"ok":false,"error":"health timeout"}', stderr: '' };
    }
    return { status: 0, stdout: '', stderr: '' };
  };
  let error = '';
  try { await prepareRelease({ version: '0.1.1', source: 'HEAD', out, repoRoot, log: line => logs.push(line) }, runner); }
  catch (e) { error = e instanceof Error ? e.message : String(e); }
  ctx.recorder.event('prepare.nexus.failure', { error, logs });
  if (!error.startsWith('로컬 끝까지 실패 — A158 Nexus: health timeout · 설치 rc=0') ||
      !logs.some(line => line.includes('로컬 끝까지 실패 — A158 Nexus: health timeout · 설치 rc=0'))) {
    return simWorldFailure('Nexus error must precede installer output', error);
  }
  return { ok: true };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GOAL-PREPARE-REMOTE-KEEP-FAIL-LOG-PROOF', title: 'Recover failure logs before cleanup and surface Nexus first', run },
  { id: 'SCENE-AUTHOR-F9181F3DB4A82A98F3374C8F', title: 'Recover failure logs before cleanup and surface Nexus first', run },
];
