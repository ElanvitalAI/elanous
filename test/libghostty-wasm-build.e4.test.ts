import { test, expect } from 'bun:test';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

// Opt in: this builds pinned upstream from the network with the actual Zig compiler.
// Example: LIBGHOSTTY_E4=1 ZIG=/absolute/path/to/zig bun test test/libghostty-wasm-build.e4.test.ts
// LIBGHOSTTY-WASM-BUILD done-when: two builds of the pinned revision give the same artifact hash; VERSION and ABI
// (including an empty input) match; source-read and artifact-write failures are recorded as build failures.
const enabled = process.env.LIBGHOSTTY_E4 === '1';
const root = resolve(import.meta.dir, '..');
const build = join(root, 'scripts/libghostty-wasm/build.sh');
const smoke = join(root, 'scripts/libghostty-wasm/smoke.mjs');
const REVISION = '573c4a21e02311ae87844af26b6a7a179f82858e';

test.skipIf(!enabled)('pinned revision builds reproducibly, passes VERSION/ABI, and records every failure path', () => {
  expect(process.env.ZIG).toBeTruthy();
  const dir = mkdtempSync(join(tmpdir(), 'libghostty-e4-'));
  const home = join(dir, 'home');
  const tmp = join(dir, 'tmp');
  mkdirSync(home); mkdirSync(tmp);
  const env = { ...process.env, HOME: home, TMPDIR: tmp };
  const run = (command: string, args: string[], extraEnv: NodeJS.ProcessEnv = env) =>
    spawnSync(command, args, { cwd: root, env: extraEnv, encoding: 'utf8', timeout: 400_000 }); // 출처: #41013 minim5 E4 cold build 68.36s; two builds plus failure paths stay below the 15min test bound.
  const sha256 = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
  const record = (stdout: string) => /BUILD_RECORD revision=(\S+) sha256=(\S+) version=(\S+)/.exec(stdout);

  // Two builds of the pinned revision → the same artifact hash, VERSION, real ABI (empty input and a cursor move).
  const builds = ['artifact-a', 'artifact-b'].map((name) => {
    const out = join(dir, name);
    const built = run('bash', [build, out]);
    console.log(`BUILD ${name} stdout:\n${built.stdout}\nBUILD ${name} stderr:\n${built.stderr}`);
    expect(built.error).toBeUndefined();
    expect(built.status).toBe(0);
    const line = record(built.stdout);
    expect(line?.[1]).toBe(REVISION);
    expect(line?.[3]).toBe('1.0.2');
    expect(line?.[2]).toBe(sha256(join(out, 'ghostty-vt.wasm')));
    expect(readFileSync(join(out, 'VERSION'), 'utf8').trim()).toBe('1.0.2');
    expect(readFileSync(join(out, 'LICENSE.ghostty'), 'utf8')).toContain('MIT');
    expect(built.stdout).toContain('PASS ABI empty input cursor=(0,0)');
    expect(built.stdout).toContain('actual ABI terminal write cursor=(5,1)');
    return { out, sha: line![2]! };
  });
  expect(builds[1]!.sha).toBe(builds[0]!.sha);

  // Smoke against the produced module, then mutate one input at a time.
  const artifact = builds[0]!.out;
  const wasmPath = join(artifact, 'ghostty-vt.wasm');
  const versionPath = join(artifact, 'VERSION');
  const wasm = readFileSync(wasmPath);
  const smokeRun = () => run('node', [smoke, artifact]);
  expect(smokeRun().status).toBe(0);
  writeFileSync(versionPath, '0.0.0\n');
  const badVersion = smokeRun();
  expect(badVersion.status).not.toBe(0);
  expect(badVersion.stderr).toContain('1.0.2');
  writeFileSync(versionPath, '1.0.2\n');
  writeFileSync(wasmPath, Buffer.from('not wasm'));
  const badWasm = smokeRun();
  expect(badWasm.status).not.toBe(0);
  expect(badWasm.stderr).toContain('WebAssembly');
  writeFileSync(wasmPath, wasm);
  expect(smokeRun().status).toBe(0);

  // Source-read failure: an unreadable upstream is a recorded build failure with no artifact.
  const noSourceOut = join(dir, 'no-source');
  const noSource = run('bash', [build, noSourceOut], { ...env, GHOSTTY_SOURCE: join(dir, 'missing-upstream') });
  expect(noSource.status).not.toBe(0);
  expect(noSource.stderr).toContain(`BUILD_FAIL stage=source-read revision=${REVISION}`);
  expect(existsSync(join(noSourceOut, 'ghostty-vt.wasm'))).toBe(false);

  // Artifact-write failure: a read-only output directory is a recorded build failure with no artifact.
  const readOnlyOut = join(dir, 'read-only');
  mkdirSync(readOnlyOut);
  chmodSync(readOnlyOut, 0o555);
  try {
    const noWrite = run('bash', [build, readOnlyOut]);
    expect(noWrite.status).not.toBe(0);
    expect(noWrite.stderr).toContain(`BUILD_FAIL stage=artifact-write revision=${REVISION}`);
    expect(existsSync(join(readOnlyOut, 'ghostty-vt.wasm'))).toBe(false);
  } finally { chmodSync(readOnlyOut, 0o755); }

  // Wrong compiler is refused before any output directory exists.
  const fakeZig = join(dir, 'wrong-zig');
  writeFileSync(fakeZig, '#!/bin/sh\necho 0.0.0\n', { mode: 0o755 });
  const rejectedOut = join(dir, 'rejected');
  const badZig = run('bash', [build, rejectedOut], { ...env, ZIG: fakeZig });
  expect(badZig.status).not.toBe(0);
  expect(badZig.stderr).toContain('Zig 0.17.0 required');
  expect(existsSync(rejectedOut)).toBe(false);
  console.log(`RECORD revision=${REVISION} sha256=${builds[0]!.sha} builds=2 identical VERSION=1.0.2 ABI empty=(0,0) write=(5,1); `
    + 'failures recorded: source-read, artifact-write, VERSION mismatch, corrupt WASM, wrong Zig');
}, 900_000);
