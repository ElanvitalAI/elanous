import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { knownGithubCaller } from '../test/known-github-caller.js';

knownGithubCaller();

const installer = join(import.meta.dir, 'install.sh');
/** A fresh install with no --yes (consent declined or no terminal to ask): one spawn site for both refusal tests. */
const runInstallerWithoutConsent = (home: string, prefix: string, extra: Record<string, string>) =>
  spawnSync('/bin/bash', [installer, '--prefix', prefix], {
    encoding: 'utf8', input: '', env: { ...process.env, HOME: home, ELANOUS_INSTALL_LANG: 'en', ...extra },
  });

test('declining installation leaves the home and prefix unchanged', () => {
  const home = mkdtempSync(join(tmpdir(), 'elanous-consent-'));
  try {
    const startup = join(home, '.bashrc');
    const prefix = join(home, 'install');
    writeFileSync(startup, 'unchanged\n');
    const result = runInstallerWithoutConsent(home, prefix, { ELANOUS_INSTALL_INTERACTIVE: '1', ELANOUS_INSTALL_ANSWER: 'n' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('consent required');
    expect(readFileSync(startup, 'utf8')).toBe('unchanged\n');
    expect(existsSync(prefix)).toBe(false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('consent runs the installed bootstrap once, reports failure and permits retry', () => {
  const home = mkdtempSync(join(tmpdir(), 'elanous-setup-'));
  try {
    const pkg = join(home, 'package');
    const prefix = join(home, 'install space; touch ' + join(home, 'pwned') + '; #');
    const archive = join(home, 'fixture.tgz');
    const record = join(home, 'doctor-calls');
    mkdirSync(join(pkg, 'bin'), { recursive: true });
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'elanous', version: '1.0.0' }));
    writeFileSync(join(pkg, 'bin', 'elanous.mjs'), `import { appendFileSync } from 'node:fs';\nappendFileSync(process.env.RECORD, JSON.stringify({ args: process.argv.slice(2), prefix: process.env.ELANOUS_INSTALL_PREFIX, path: process.env.PATH }) + '\\n');\nprocess.exit(process.env.FAIL_DOCTOR === '1' ? 1 : 0);\n`);
    const packed = spawnSync('tar', ['-czf', archive, '-C', home, 'package'], { encoding: 'utf8' });
    expect(packed.status, packed.stderr).toBe(0);
    const args = [installer, '--source', archive, '--prefix', prefix, '--no-modify-path', '--no-setup'];
    const env = { ...process.env, HOME: home, ELANOUS_INSTALL_INTERACTIVE: '1', ELANOUS_INSTALL_ANSWER: 'y', ELANOUS_INSTALL_LANG: 'en', RECORD: record };
    const failed = spawnSync('/bin/bash', args, { encoding: 'utf8', env: { ...env, FAIL_DOCTOR: '1' }, timeout: 120_000 });
    expect(failed.status, failed.stderr).toBe(1);
    const retryLine = failed.stderr.split('\n').find(line => line.startsWith('Bootstrap failed; retry:'));
    expect(retryLine).toBeDefined();
    const retryCommand = retryLine!.slice('Bootstrap failed; retry: '.length);
    expect(retryCommand).toContain('bootstrap');
    expect(existsSync(join(home, 'pwned'))).toBe(false);
    const firstCall = JSON.parse(readFileSync(record, 'utf8').split('\n')[0]);
    expect(firstCall.args).toEqual(['bootstrap']);
    expect(firstCall.prefix).toBe(realpathSync(prefix));
    expect(firstCall.path.startsWith(`${realpathSync(prefix)}/bin:`)).toBe(true);
    const retry = spawnSync('/bin/bash', ['-c', retryCommand], { encoding: 'utf8', env, timeout: 120_000 });
    expect(retry.status, retry.stderr).toBe(0);
    expect(retry.stderr).not.toContain('Bootstrap failed; retry:');
    expect(retry.stderr).not.toContain('harness command missing');
    expect(existsSync(join(home, 'pwned'))).toBe(false);
    const calls = readFileSync(record, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(calls.map(call => call.args)).toEqual([['bootstrap'], ['bootstrap']]);
    expect(calls[1].prefix).toBe(realpathSync(prefix));
    expect(calls[1].path.startsWith(`${realpathSync(prefix)}/bin:`)).toBe(true);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 240_000);

test('an unattended run over an existing installation is its own update (self-update) — a fresh unattended install still needs --yes', () => {
  const home = mkdtempSync(join(tmpdir(), 'elanous-selfupdate-consent-'));
  try {
    const pkg = join(home, 'package');
    const prefix = join(home, 'install');
    const archive = join(home, 'fixture.tgz');
    mkdirSync(join(pkg, 'bin'), { recursive: true });
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'elanous', version: '1.0.0' }));
    writeFileSync(join(pkg, 'bin', 'elanous.mjs'), 'process.exit(0);\n');
    const packed = spawnSync('tar', ['-czf', archive, '-C', home, 'package'], { encoding: 'utf8' });
    expect(packed.status, packed.stderr).toBe(0);
    const args = [installer, '--source', archive, '--prefix', prefix, '--no-modify-path', '--no-setup'];
    const base = { ...process.env, HOME: home, ELANOUS_INSTALL_LANG: 'en', CI: '' } as Record<string, string | undefined>;
    delete base.ELANOUS_INSTALL_INTERACTIVE;
    delete base.ELANOUS_INSTALL_ANSWER;
    // fresh + unattended + no --yes → refused, nothing written
    const fresh = spawnSync('/bin/bash', args, { encoding: 'utf8', env: base, timeout: 120_000 });
    expect(fresh.status).toBe(1);
    expect(fresh.stderr).toContain('consent required');
    expect(existsSync(join(prefix, 'install.json'))).toBe(false);
    // first install with consent
    const first = spawnSync('/bin/bash', [...args, '--yes'], { encoding: 'utf8', env: base, timeout: 120_000 });
    expect(first.status, first.stderr).toBe(0);
    expect(existsSync(join(prefix, 'install.json'))).toBe(true);
    // unattended re-run over the installation (what `elanous self-update` does) → proceeds without --yes
    const update = spawnSync('/bin/bash', args, { encoding: 'utf8', env: base, timeout: 120_000 });
    expect(update.status, update.stderr).toBe(0);
    expect(update.stderr).not.toContain('consent required');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 300_000);

test('DEMO-ZEROBASE-FIXES: a piped (non-interactive) fresh install refuses with the exact --yes line to run', () => {
  const home = mkdtempSync(join(tmpdir(), 'elanous-consent-pipe-'));
  try {
    const prefix = join(home, 'install');
    const result = runInstallerWithoutConsent(home, prefix, { ELANOUS_INSTALL_INTERACTIVE: '0' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Installation not started: consent required (use --yes to consent).');
    expect(result.stderr).toContain('No terminal to ask for consent. To install unattended, run:');
    expect(result.stderr).toContain('curl -fsSL https://github.com/ElanvitalAI/elanous/releases/latest/download/install.sh | bash -s -- --yes');
    expect(existsSync(prefix)).toBe(false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
