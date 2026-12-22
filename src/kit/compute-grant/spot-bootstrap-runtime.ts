import { spawnElanousSync } from '../../instance/spawn-elanous.js';
import { mkdtempSync, rmSync, statfsSync, writeFileSync } from 'node:fs';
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
    writeFileSync(home + '/auth.json', JSON.stringify({ auth_mode: 'chatgpt', tokens: {
      access_token: leases.find(l => l.scope === 'codex-mirror')!.token, refresh_token: '' } }), { mode: 0o600 });
    process.env.CODEX_HOME = home;
    process.env.GH_TOKEN = leases.find(l => l.scope === 'github-read')!.token;
    return close;
  } catch { close(); throw Error('Credential activation failed'); }
}
export function spotRuntimeReady() {
  const p = bootstrapPolicy();
  const installed = spawnElanousSync(['--version'], { executable: 'eln', encoding: 'utf8', timeout: 10000 });
  if (installed.status !== 0 || !String(installed.stdout).trim().split(/\s+/).includes(p.pins.eln)) throw Error('Runtime pin mismatch');
  if (spawnElanousSync(['mission', 'run', '--help'], { executable: 'eln', stdio: 'ignore', timeout: 10000 }).status !== 0)
    throw Error('Mission readiness failed');
  for (const [cmd, pin] of Object.entries({ bun: p.pins.bun, codex: p.pins.codex })) {
    const result = spawnSync(cmd, ['--version'], { encoding: 'utf8', timeout: 10000 });
    if (result.status !== 0 || !result.stdout.trim().split(/\s+/).includes(pin)) throw Error('Runtime pin mismatch');
  }
  for (const [cmd, ...args] of [['codex', 'login', 'status'], ['gh', 'auth', 'status']]) {
    if (spawnSync(cmd!, args, { stdio: 'ignore', timeout: 10000 }).status !== 0) throw Error('Credential readiness failed');
  }
}
