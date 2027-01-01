// SIM — BARE-CODEX-NEVER-DEFAULT: the real shell runner and the real CLI entry, a stand-in `codex` that says which home it reads.
import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setUserConfigOverlay } from '../user-config.js';
import { simCli } from '../ux-sim/in-process-cli.js';
import { missionChildEnv } from '../agent-mission/mission-out.js';
import { shellChildEnv } from '../shell-runner/child-env.js';
import { forgetBareCodexHome, withoutBareCodex } from './bare-codex-home.js';

const refused = () => 'the login of default stays on its owner host';

test('a server: a bare codex of an agent has no login to read · a chosen home stays · the owner host is unchanged', () => {
  const home = withoutBareCodex({ PATH: '/usr/bin' }, refused).CODEX_HOME!;
  expect(home).toContain('use-eln-mission-run--agent-codex');
  expect(withoutBareCodex({ CODEX_HOME: '/h/.codex-third' }, refused)).toEqual({ CODEX_HOME: '/h/.codex-third' });
  expect(withoutBareCodex({ PATH: '/usr/bin' }, () => null)).toEqual({ PATH: '/usr/bin' });
  expect(withoutBareCodex({ PATH: '/usr/bin' }, () => { throw new Error('unreadable'); })).toEqual({ PATH: '/usr/bin' });
  const env: Record<string, string | undefined> = { CODEX_HOME: home };
  forgetBareCodexHome(env);
  expect(env).toEqual({});
  const kept = { CODEX_HOME: '/h/.codex-third' };
  forgetBareCodexHome(kept);
  expect(kept).toEqual({ CODEX_HOME: '/h/.codex-third' });
});

test('the policy that keeps default on its owner host decides, by the name of this machine', () => {
  const names = Object.keys(process.env).filter(k => k === 'LLM_ACCOUNT_POLICY_PACK' || k.startsWith('ELANOUS_REMOTE_CODEX') || k === 'CODEX_HOME'), saved = names.map(k => process.env[k]);
  for (const k of names) delete process.env[k]; // the test runner's own account settings
  const on = (owner: string) => {
    setUserConfigOverlay(config => ({ ...config, llm: { ...config.llm, codexTokenOwnerHost: owner }, hq: { ...config.hq, hostName: hostname() } }) as never);
    try { return withoutBareCodex(shellChildEnv({ PATH: '/usr/bin' } as unknown as NodeJS.ProcessEnv)).CODEX_HOME; } finally { setUserConfigOverlay(null); }
  };
  try {
    expect(on('hq-owner')).toContain('bare-codex-is-off-here');
    expect(on(hostname())).toBeUndefined();
  } finally { names.forEach((k, i) => { process.env[k] = saved[i]; }); }
});

test('a mission that runs another CLI: a bare codex in its shell has no login either · a codex mission and a chosen home are unchanged', () => {
  const root = mkdtempSync(join(tmpdir(), 'bare-codex-mission-'));
  try {
    const bin = join(root, 'bin'), base = { PATH: `${bin}:/usr/bin:/bin`, HOME: root };
    mkdirSync(bin); writeFileSync(join(bin, 'codex'), '#!/bin/sh\necho "home=${CODEX_HOME:-the login of the machine}"\n'); chmodSync(join(bin, 'codex'), 0o755);
    const typed = (agent: 'agy' | 'claude' | 'grok' | 'codex', env: Record<string, string> = {}) =>
      spawnSync('codex', [], { env: missionChildEnv(root, 'mission-1', { ...base, ...env }, undefined, agent, '', refused), encoding: 'utf8' }).stdout;
    for (const agent of ['agy', 'claude', 'grok'] as const) expect(typed(agent)).toContain('bare-codex-is-off-here');
    expect(typed('agy', { CODEX_HOME: '/h/.codex-third' })).toBe('home=/h/.codex-third\n');
    expect(typed('codex')).toBe('home=the login of the machine\n'); // its account's home is set after this, or the launch is refused
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('elanous started from that shell forgets the home before anything reads it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bare-codex-'));
  try {
    const bin = join(root, 'bin'); mkdirSync(bin);
    writeFileSync(join(bin, 'codex'), '#!/bin/sh\necho "home=$CODEX_HOME"\n'); chmodSync(join(bin, 'codex'), 0o755);
    const env = withoutBareCodex({ PATH: `${bin}:${process.env.PATH}`, HOME: root }, refused);
    expect(spawnSync('codex', [], { env: env as NodeJS.ProcessEnv, encoding: 'utf8' }).stdout).toContain('bare-codex-is-off-here');
    const entry = join(root, 'entry.mjs');
    writeFileSync(entry, `process.on('exit', () => console.log('AFTER', process.env.CODEX_HOME ?? 'none'));\nawait import(${JSON.stringify(resolve(import.meta.dir, '../../bin/elanous.mjs'))});\n`);
    const cli = await simCli(['--version'], { mode: 'spawn', entrypoint: entry, injectTestFlag: false, env });
    expect(cli.stdout).toContain('AFTER none');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
