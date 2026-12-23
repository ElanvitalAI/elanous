import { spawnElanousSync } from '../../instance/spawn-elanous.js';
import { runGhCliWithResult } from '../../git-fs/gh-cli.js';
import { mkdtempSync, rmSync, statfsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { bootstrapPolicy, validateLeases, type RuntimeLease } from './spot-bootstrap.js';

// Access-only credentials live on tmpfs for at most the lease. They never enter argv or error text.
export function activateSpotLeases(leases: RuntimeLease[], until: number) {
  validateLeases(leases, Date.now(), until);
  if (statfsSync('/dev/shm').type !== 0x01021994) throw Error('Credential memory unavailable');
  const home = mkdtempSync('/dev/shm/spot-');
  const old = { CODEX_HOME: process.env.CODEX_HOME, GH_TOKEN: process.env.GH_TOKEN };
  const close = () => {
    rmSync(home, { recursive: true, force: true });
    for (const [key, value] of Object.entries(old)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  };
  try {
    process.env.CODEX_HOME = home;
    process.env.GH_TOKEN = leases.find(l => l.scope === 'github-read')!.token;
    return close;
  } catch { close(); throw Error('Credential activation failed'); }
}
export function spotRuntimeReady(run = executeRuntimeCommand) {
  const p = bootstrapPolicy();
  const installed = run('eln', ['--version']);
  if (installed.status !== 0 || !installed.stdout.trim().split(/\s+/).includes(p.pins.eln)) throw Error('Runtime pin mismatch');
  if (run('eln', ['mission', 'run', '--help']).status !== 0) throw Error('Mission readiness failed');
  for (const [cmd, pin] of Object.entries({ bun: p.pins.bun, codex: p.pins.codex })) {
    const result = run(cmd, ['--version']);
    if (result.status !== 0 || !result.stdout.trim().split(/\s+/).includes(pin)) throw Error('Runtime pin mismatch');
  }
  if (run('gh', ['auth', 'status']).status !== 0) throw Error('Credential readiness failed');
}

function executeRuntimeCommand(cmd: string, args: string[]) {
  const options = { encoding: 'utf8' as const, timeout: 10000 };
  if (cmd === 'eln') {
    const result = spawnElanousSync(args, { ...options, executable: cmd });
    return { status: result.status, stdout: String(result.stdout ?? '') };
  }
  if (cmd === 'gh') {
    const result = runGhCliWithResult(args, { timeoutMs: options.timeout });
    return { status: result.exitCode, stdout: '' };
  }
  const result = cmd === 'bun' ? spawnSync('bun', args, options)
    : cmd === 'codex' ? spawnSync('codex', args, options) : null;
  return { status: result?.status ?? null, stdout: String(result?.stdout ?? '') };
}
