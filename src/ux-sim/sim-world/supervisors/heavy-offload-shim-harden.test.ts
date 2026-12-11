import { test, expect } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { spawnSync } from 'node:child_process';
import { installShims, loadOffloadPolicy } from '../../../kit/heavy-offload/live.js';
import { classify, policyDigest } from '../../../kit/heavy-offload/index.js';
import { elanousBinDir, prependElanousBinToPath } from '../../../instance/cli-bin.js';

test('elanous bin injection keeps the installed offload shim ahead of its own bun', () => {
  const home = mkdtempSync(join(tmpdir(), 'offload-path-'));
  try {
    const shim = installShims({ home, eln: ['/nonexistent'], hqHosts: [], self: 'test' }).dir;
    const bin = elanousBinDir({ NODE_ENV: 'test' }, home);
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'eln'), '');
    const env: NodeJS.ProcessEnv = { NODE_ENV: 'test', HOME: home, PATH: `${shim}:/usr/bin:/bin`, ELANOUS_HOST_ROLE: 'hq' };
    const path = prependElanousBinToPath(env, { home, scriptPath: '' }).split(':');
    expect(path.indexOf(shim)).toBeLessThan(path.indexOf(bin));
    const other: NodeJS.ProcessEnv = { NODE_ENV: 'test', HOME: home, PATH: '/usr/bin:/bin' };
    expect(prependElanousBinToPath(other, { home, scriptPath: '' }).split(':')[0]).toBe(bin);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('installation reads one policy snapshot for rules and digest', () => {
  const home = mkdtempSync(join(tmpdir(), 'offload-policy-'));
  try {
    let reads = 0; let snapshot = '';
    const installed = installShims({ home, eln: ['/nonexistent'], hqHosts: [], self: 'test', readPolicyText: (path) => { reads++; snapshot = readFileSync(path, 'utf8'); return snapshot; } });
    expect(reads).toBe(1);
    expect(readFileSync(installed.rules, 'utf8')).toContain(`@${policyDigest(snapshot)}`);
    expect(installed.tools).toContain('bun');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('watch is interactive and must not be classified for offload', () => {
  expect(classify(loadOffloadPolicy(), 'bun', ['test', '--watch'])).toBeNull();
  expect(classify(loadOffloadPolicy(), 'bun', ['test'])?.id).toBe('bun-test');
});

for (const seed of [1, 2, 3]) { // goal contract proof_budget.seeds
  test(`registered scene executes on both engines, seed ${seed}`, async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'offload-world-'));
    try {
      const packRoot = resolve(import.meta.dir, '../../worlds');
      const out = await runSimWorldPackInProcess({ world: 'supervisors', packRoot, only: 'HEAVY-OFFLOAD-SHIM-HARDEN', seed, engine: 'both', expectFile: join(packRoot, 'expect/supervisors/heavy-offload-shim-harden.json'), expectBaseFile: null, runDir });
      expect(out.rows.map((r) => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
    } finally { rmSync(runDir, { recursive: true, force: true }); }
  });
}

test('corrupt rules fall through to the real tool', () => {
  const home = mkdtempSync(join(tmpdir(), 'offload-shim-'));
  try {
    const real = join(home, 'real'); mkdirSync(real);
    const tool = join(real, 'bun'); writeFileSync(tool, '#!/bin/sh\nprintf "real:%s\\n" "$*"\n'); chmodSync(tool, 0o755);
    const installed = installShims({ eln: ['/nonexistent'], home, hqHosts: [], self: 'test' });
    writeFileSync(installed.rules, 'if true; then\n');
    const r = spawnSync(join(installed.dir, 'bun'), ['test', '--watch'], { encoding: 'utf8', env: { PATH: `${installed.dir}:${real}:/usr/bin:/bin` } });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe('real:test --watch\n');
    expect(r.stderr).toContain('invalid rules; reinstall shims');
  } finally { rmSync(home, { recursive: true, force: true }); }
});
