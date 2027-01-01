import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { deployGrantRelay } from '../../../kit/compute-grant/cli.js';
import { COMPUTE_GRANT_POLICY_PATH, parseGrantPolicy } from '../../../kit/compute-grant/policy.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = parseGrantPolicy(parse(readFileSync(COMPUTE_GRANT_POLICY_PATH, 'utf8')));
  const domain = new URL(policy.redeem.defaultRelay!).hostname;
  const job = Object.values(policy.jobs)[0]!;
  const spec = Object.values(policy.llmKeys)[0]!;
  const dbPath = join(ctx.universeRoot, 'grant.db');
  const store = new GrantStore(dbPath);
  const grant = store.createGrant({
    label: job.id, provider: job.provider, secretRef: spec.managementSecret,
    budgetMicros: spec.maxPerSeatMicros, perSeatMicros: spec.maxPerSeatMicros,
    expiresAt: new Date(Date.now() + job.maxSeconds * 1000).toISOString(),
    allow: [], runsPerHour: policy.defaults.runsPerSeatPerHour, concurrent: policy.defaults.concurrentPerSeat,
  });
  const code = store.share(grant.id, policy.defaults.concurrentPerSeat, null).code;
  const seat = store.redeem(code, job.id, job.id);
  if (!seat.ok) return { ok: false, reason: 'seat-refused', diff: seat.refusal };
  const relay = makeGrantRelay({ store, policy: () => policy, adapters: {}, keyFor: async () => null, peer: () => null, record: () => {} });
  let requestCount = 0;
  const probe = async (url: string, token: string) => {
    requestCount++;
    return (await relay.handle(new Request(url, { headers: { authorization: `Bearer ${token}` } }))).status;
  };
  let script = '';
  const input = { host: domain, domain };
  const result = await deployGrantRelay(input, { run: async (_host, text) => { if (!script) { script = text; return seat.token; } return ''; }, probe }, policy);
  const checks = [
    script.includes('install.sh'), script.includes('grant serve'),
    script.includes('ELANOUS_GRANT_RELAY_LOCAL='), script.includes('trusted_proxies:'),
    script.includes('systemctl enable --now elanous-grant-relay.service'),
    script.includes('caddy validate'), script.includes('reverse_proxy'),
    script.includes(`public_base: https://${domain}`),
  ];
  if (!result.ok || checks.some((v) => !v)) return { ok: false, reason: 'deployment-path', diff: JSON.stringify({ result, checks }) };
  const invalid = await deployGrantRelay({ ...input, domain: '' }, { run: async () => { throw new Error('unexpected'); }, probe }, policy);
  if (invalid.status !== 'refused' || !invalid.reason || !invalid.next) return { ok: false, reason: 'invalid-input', diff: JSON.stringify(invalid) };
  const failedInstall = await deployGrantRelay(input, { run: async () => { throw new Error('ssh failure'); }, probe }, policy);
  if (failedInstall.reason !== 'service host installation failed' || !failedInstall.next) {
    return { ok: false, reason: 'install-failure', diff: JSON.stringify(failedInstall) };
  }
  let calls = 0;
  const failedCleanup = await deployGrantRelay({ host: domain, domain }, {
    run: async () => { if (calls++ === 0) return seat.token; throw new Error('ssh failure'); }, probe,
  }, policy);
  if (failedCleanup.reason !== 'probe seat cleanup failed' || !failedCleanup.next) {
    return { ok: false, reason: 'cleanup-failure', diff: JSON.stringify(failedCleanup) };
  }

  const bin = join(ctx.universeRoot, 'bin');
  const captured = join(ctx.universeRoot, 'ssh-input');
  const hostRoot = join(ctx.universeRoot, 'host');
  const hostHome = join(hostRoot, 'home');
  mkdirSync(bin, { recursive: true });
  mkdirSync(join(hostRoot, 'etc', 'caddy'), { recursive: true });
  mkdirSync(join(hostRoot, 'etc', 'systemd', 'system'), { recursive: true });
  mkdirSync(hostHome, { recursive: true });
  writeFileSync(join(hostRoot, 'etc', 'caddy', 'Caddyfile'), '');
  writeFileSync(join(bin, 'ssh'), '#!/bin/sh\ncat > "$ELN_SIM_SSH_INPUT"\nHOME="$ELN_SIM_HOST_ROOT/home" bash "$ELN_SIM_SSH_INPUT"\n', { mode: 0o755 });
  writeFileSync(join(bin, 'sudo'), `#!/bin/bash
set -e
cmd=$1; shift
case "$cmd" in
  apt-get|systemctl|caddy) printf '%s %s\\n' "$cmd" "$*" >> "$ELN_SIM_HOST_ROOT/actions" ;;
  mkdir) /bin/mkdir "$1" "$ELN_SIM_HOST_ROOT$2" ;;
  tee) if [ "$1" = '-a' ]; then shift; /usr/bin/tee -a "$ELN_SIM_HOST_ROOT$1"; else /usr/bin/tee "$ELN_SIM_HOST_ROOT$1"; fi ;;
  grep) /usr/bin/grep "$1" "$2" "$ELN_SIM_HOST_ROOT$3" ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
  writeFileSync(join(bin, 'curl'), `#!/bin/sh
cat <<'INSTALLER'
mkdir -p "$HOME/.local/share/elanous/bin" "$HOME/.local/share/elanous/current/node_modules"
ln -s "$ELN_SIM_REPO" "$HOME/.local/share/elanous/current/node_modules/elanous"
printf installed > "$HOME/.local/share/elanous/bin/elanous"
INSTALLER
`, { mode: 0o755 });
  const preload = join(ctx.universeRoot, 'network-boundary.ts');
  const storeModule = new URL('../../../kit/compute-grant/store.ts', import.meta.url).href;
  const relayModule = new URL('../../../kit/compute-grant/relay.ts', import.meta.url).href;
  const policyModule = new URL('../../../kit/compute-grant/policy.ts', import.meta.url).href;
  writeFileSync(preload, `
import { GrantStore } from ${JSON.stringify(storeModule)};
import { makeGrantRelay } from ${JSON.stringify(relayModule)};
import { parseGrantPolicy } from ${JSON.stringify(policyModule)};
const policy = parseGrantPolicy(${JSON.stringify(parse(readFileSync(COMPUTE_GRANT_POLICY_PATH, 'utf8')))});
const store = new GrantStore(process.env.ELN_SIM_DB);
const relay = makeGrantRelay({store, policy: () => policy, adapters: {}, keyFor: async () => null, peer: () => null, record: () => {}});
globalThis.fetch = (url, init) => relay.handle(new Request(url, init));
`);
  const cli = await simCli(['--config-dir', ctx.universeRoot, 'grant', 'deploy', '--host', domain, '--domain', domain], {
    mode: 'spawn', allowPaths: [['grant', 'deploy']], stateRoot: ctx.universeRoot, configRoot: ctx.universeRoot,
    env: { HOME: ctx.universeRoot, NODE_ENV: 'development', PATH: `${bin}${delimiter}${process.env.PATH ?? ''}`, ELN_SIM_SSH_INPUT: captured, ELN_SIM_HOST_ROOT: hostRoot,
      ELN_SIM_REPO: fileURLToPath(new URL('../../../../', import.meta.url)),
      ELN_SIM_DB: join(hostHome, '.elanous', 'compute-grant', 'grants.db'), BUN_OPTIONS: `--preload=${preload}` },
  });
  if (cli.exitCode !== 0 || !cli.stdout.includes('ready')) {
    return { ok: false, reason: 'tree-cli', diff: JSON.stringify({ exitCode: cli.exitCode, stdout: cli.stdout, stderr: cli.stderr }) };
  }
  const installed = readFileSync(join(hostHome, '.local', 'share', 'elanous', 'bin', 'elanous'), 'utf8');
  const overlay = readFileSync(join(hostHome, '.elanous', 'grant-relay.yaml'), 'utf8');
  const unit = readFileSync(join(hostRoot, 'etc', 'systemd', 'system', 'elanous-grant-relay.service'), 'utf8');
  const caddy = readFileSync(join(hostRoot, 'etc', 'caddy', 'elanous-sites', 'grant-relay.caddy'), 'utf8');
  const caddyMain = readFileSync(join(hostRoot, 'etc', 'caddy', 'Caddyfile'), 'utf8');
  const actions = readFileSync(join(hostRoot, 'actions'), 'utf8');
  if (installed !== 'installed' || !overlay.includes(`public_base: https://${domain}`) || !unit.includes('grant serve') ||
      !unit.includes(`Environment=ELANOUS_GRANT_RELAY_LOCAL=${hostHome}/.elanous/grant-relay.yaml`) ||
      !caddy.includes('reverse_proxy') || !caddyMain.includes('\nimport /etc/caddy/elanous-sites/*.caddy\n') ||
      !actions.includes('systemctl enable --now elanous-grant-relay.service') || !actions.includes('systemctl reload caddy.service')) {
    return { ok: false, reason: 'host-artifacts', diff: JSON.stringify({ installed, overlay, unit, caddy, caddyMain, actions }) };
  }
  const hostStore = new GrantStore(join(hostHome, '.elanous', 'compute-grant', 'grants.db'));
  const probeGrants = hostStore.db.query<{ status: string; label: string }, []>('SELECT status, label FROM compute_grants').all();
  hostStore.close();
  if (probeGrants.length !== 1 || probeGrants[0]?.status !== 'revoked' || probeGrants[0]?.label !== 'relay deploy verification') {
    return { ok: false, reason: 'probe-cleanup', diff: JSON.stringify(probeGrants) };
  }
  const logs = await simCli(['--config-dir', ctx.universeRoot, 'logs', '--grep', 'grant.deploy'], {
    mode: 'spawn', allowPaths: [['logs']], stateRoot: ctx.universeRoot, configRoot: ctx.universeRoot,
    env: { HOME: ctx.universeRoot, NODE_ENV: 'development' },
  });
  if (logs.exitCode !== 0 || !logs.stdout.includes('grant.deploy')) {
    return { ok: false, reason: 'deploy-log', diff: JSON.stringify({ exitCode: logs.exitCode, stdout: logs.stdout, stderr: logs.stderr }) };
  }
  ctx.recorder.event('grant-relay-deploy', { status: result.status, reason: result.reason, cli: cli.exitCode, requestCount, checks, probeStatus: probeGrants[0]?.status });
  store.db.close();
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GRANT-RELAY-DEPLOY', title: 'Deploy an HTTPS grant relay and observe an authenticated response', run }];
