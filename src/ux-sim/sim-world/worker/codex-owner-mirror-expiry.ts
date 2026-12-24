import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { debug } from '../../../debug/log.js';
import { setElanousConfigDir } from '../../../elanous-config-dir.js';
import { readCases } from '../../../kit/case-ledger/index.js';
import { runResidentPulse } from '../../../guardian-agent/pulse.js';
import { guardianDef, resetGuardianDef } from '../../../guardian-agent/def.js';
import { DEFAULT_TTL_SECONDS, serializeLease } from '../../../hq/lease.js';
import { prodInstanceRoot } from '../../../instance/resolve.js';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { parseRemoteProbe, pushFreshCodexMirrors, REMOTE_MIRROR_PROBE_PY } from '../../../kit/credential-keeper/remote-mirror.js';
import { CODEX_OWNER_MIRROR_RELATIVE_PATH, codexAccountReadStorePath, readCodexOwnerAccessMirror } from '../../../oauth/codex-owner-mirror.js';
import { setTestStateRoot } from '../../../nexus/paths.js';
import { loadFreshCodexAuthState } from '../../../oauth/codex.js';
import { hostCredentials } from '../../../task-orchestrator/surfaces/self-implement-pod.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';
import { simWorldDevices as guardianDevices, type GuardianWorld } from '../guardian/scenarios.js';

const guardianDevice = 'GUARDIAN-WORLD';
export const simWorldDevices = guardianDevices.filter(device => device.id === guardianDevice);

const core = 'CODEX-OWNER-MIRROR-EXPIRY';
const edges = 'CODEX-OWNER-MIRROR-EXPIRY-EDGES';
const event = 'CODEX-OWNER-MIRROR-EXPIRY-EVENT';
const accounts = ['team', 'third'] as const;
const msPerHour = 3_600_000; // time conversion, not a policy threshold

function check(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

async function resolveChild(owner: boolean) {
  debug.setFileEnabled(false);
  const capsule = process.env.ELANOUS_STATE_DIR!;
  setElanousConfigDir(capsule);
  if (process.env.ELANOUS_REVIEW_PLACED === '1') setTestStateRoot(capsule);

  const now = Math.floor(Date.now() / 1000) * 1000; // align the fixture clock with JWT seconds
  const policies = guardianDef({ stateRoot: join(process.env.HOME!, 'policy') }).policies;
  const minLeftH = policies.remote_cred_min_left_h!;
  const fresh = now + (minLeftH + policies.key_refresh_before_h!) * msPerHour;
  const prod = prodInstanceRoot();
  const mirror = join(prod, CODEX_OWNER_MIRROR_RELATIVE_PATH);
  const ownerStore = join(prod, 'auth.json');
  const row = (account: string, expiresAt: number, accessOnly: boolean) => ({
    authMode: 'chatgpt', accountUuid: 'fixture-account', codexHome: join(prod, account),
    tokens: { accessToken: 'fixture-access', refreshToken: accessOnly ? '' : 'fixture-refresh',
      refresh_token: accessOnly ? '' : 'fixture-refresh', expiresAt },
  });
  const paths = [ownerStore, mirror];
  mkdirSync(dirname(mirror), { recursive: true });
  mkdirSync(capsule, { recursive: true });
  writeFileSync(join(prod, 'config.json'), JSON.stringify({ hq: { hostName: owner ? 'host-a' : 'host-b' },
    llm: { codexTokenOwnerHost: 'host-a' } }));
  const third = row('third', fresh, false);
  const thirdAuthPath = join(third.codexHome, 'auth.json');
  mkdirSync(third.codexHome, { recursive: true });
  const accessJwt = `e30.${Buffer.from(JSON.stringify({ exp: fresh / 1000 })).toString('base64url')}.sig`;
  writeFileSync(thirdAuthPath, JSON.stringify({ auth_mode: 'chatgpt', tokens: {
    account_id: third.accountUuid, access_token: accessJwt, refresh_token: 'fixture-refresh',
  } }));
  writeFileSync(ownerStore, JSON.stringify({ providers: {
    'openai-codex:team': row('team', fresh, false),
    'openai-codex:third': { ...third, tokens: { ...third.tokens, expiresAt: null } },
  } }));
  paths.push(thirdAuthPath);
  writeFileSync(mirror, JSON.stringify({ providers: {
    'openai-codex': row('default', fresh, true),
    ...Object.fromEntries(accounts.map(account => [`openai-codex:${account}`, row(account, owner ? now : fresh, true)])),
  } }));
  if (owner) {
    let expiry = '';
    try { readCodexOwnerAccessMirror('openai-codex:team', { path: mirror, now }); }
    catch (error) { expiry = String(error); }
    check(expiry.includes('reason=expiry'), 'expired mirrored login was not rejected');
    let readFailure = '';
    try { readCodexOwnerAccessMirror('openai-codex:team', { path: capsule, now }); }
    catch (error) { readFailure = String(error); }
    check(readFailure.includes('reason=read-error'), 'failed mirror read was not reported');
  }
  const before = paths.map(path => readFileSync(path, 'utf8'));
  const capsuleBefore = readdirSync(capsule).sort().join('\n');
  const expected = owner ? ownerStore : mirror;

  check(codexAccountReadStorePath(join(capsule, 'auth.json')) === expected, 'account discovery selected the wrong store');
  for (const account of accounts) {
    process.env.ELANOUS_CODEX_ACCOUNT = account;
    const state = await loadFreshCodexAuthState({
      fetchImpl: Object.assign(() => { throw new Error('unexpected OAuth request'); }, { preconnect: () => {} }),
      onSelectedAccount: (key, path) => {
        check(key === `openai-codex:${account}` && path === expected, 'execution selected the wrong account or store');
      },
    });
    check(state?.tokens.expiresAt === fresh && state.tokens.refreshToken === '', 'execution did not return fresh access');
  }
  check(paths.every((path, index) => readFileSync(path, 'utf8') === before[index]), 'host auth changed');
  const capsuleAfter = readdirSync(capsule).sort();
  const expectedCapsule = [...new Set([...capsuleBefore.split('\n').filter(Boolean), 'context-bus', 'identity.json', 'resource-facts'])].sort();
  check(capsuleAfter.join('\n') === expectedCapsule.join('\n'),
    `capsule state changed unexpectedly: ${capsuleAfter.join(',')}`);

  if (process.argv[2] === core) {
    const writeCredential = (account: string, expiresAt: number) => {
      const home = join(prod, account);
      mkdirSync(home, { recursive: true });
      const access = `e30.${Buffer.from(JSON.stringify({ exp: expiresAt / 1000 })).toString('base64url')}.sig`;
      writeFileSync(join(home, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens: {
        account_id: 'fixture-account', access_token: access, refresh_token: 'fixture-refresh',
      } }));
    };
    for (const account of accounts) writeCredential(account, now + minLeftH * msPerHour);
    const calls: string[] = [];
    const receipt = await pushFreshCodexMirrors(accounts, {
      now: () => now, minLeftH, isLeaseHolder: () => true,
      read: account => hostCredentials(account, ownerStore, () => '', { requireExplicitChatgptAuthMode: true }),
      lockPath: account => join(prod, `${account}.lock`),
      refresh: async account => {
        calls.push(`refresh:${account}`);
        writeCredential(account, fresh);
        return { ok: true, beforeH: null, afterH: null };
      },
      deliver: mirrors => {
        check(mirrors.every(item => JSON.parse(item.codexAuth).tokens.refresh_token === ''), 'delivery included refresh authority');
        calls.push(`push:${mirrors.map(item => item.account).join(',')}`);
      },
    });
    check(calls.join(' ') === 'refresh:team refresh:third push:team,third', 'refresh did not precede delivery');
    check(receipt.delivered.map(item => item.account).join(',') === 'team,third'
      && receipt.delivered.every(item => item.expiresAt === fresh), 'delivery receipt lacks renewed expiries');
  }
}

function checkExpiryRecovery(ctx: SimWorldScenarioContext) {
  const world = ctx.device<GuardianWorld>(guardianDevice);
  const now = new Date(Math.floor(Date.now() / 1000) * 1000);
  const at = now.getTime();
  const policies = guardianDef({ stateRoot: world.root }).policies;
  const fresh = at + (policies.remote_cred_min_left_h! + policies.key_refresh_before_h!) * msPerHour;
  const owner = 'host-a';
  const hand = 'host-b';
  const ownerHome = join(world.root, 'owner');
  const handHome = join(world.root, 'hand');
  const ownerRoot = join(ownerHome, '.elanous');
  const ownerCodexHome = join(ownerHome, 'team');
  const snapshot = join(handHome, '.elanous', CODEX_OWNER_MIRROR_RELATIVE_PATH);
  const handCodexHome = join(dirname(snapshot), 'codex-accounts', 'team');
  const bin = join(world.root, 'transport-bin');
  const leaseDir = join(ownerHome, '.elanous-hq');
  for (const dir of [ownerRoot, ownerCodexHome, handCodexHome, bin, leaseDir]) mkdirSync(dir, { recursive: true });
  const access = `e30.${Buffer.from(JSON.stringify({ exp: fresh / 1000 })).toString('base64url')}.sig`;
  const cliAuth = JSON.stringify({ auth_mode: 'chatgpt', last_refresh: now.toISOString(),
    tokens: { account_id: 'fixture-account', access_token: access, refresh_token: '' } });
  const entry = (expiresAt: number, refreshToken: string) => ({
    authMode: 'chatgpt', accountUuid: 'fixture-account', codexHome: ownerCodexHome,
    tokens: { accessToken: access, refreshToken, refresh_token: refreshToken, expiresAt },
  });
  writeFileSync(join(ownerRoot, 'config.json'), JSON.stringify({
    hq: { hostName: owner, arbiter: 'local' }, llm: { codexTokenOwnerHost: owner },
  }));
  writeFileSync(join(leaseDir, 'lease.json'), serializeLease({
    holder: owner, generation: 1, acquiredAt: at / 1000, renewedAt: at / 1000, ttlSeconds: DEFAULT_TTL_SECONDS,
  }));
  writeFileSync(join(ownerRoot, 'auth.json'), JSON.stringify({ version: 1, providers: { 'openai-codex:team': entry(fresh, 'fixture-refresh') } }));
  writeFileSync(join(ownerCodexHome, 'auth.json'), cliAuth);
  writeFileSync(join(handCodexHome, 'auth.json'), cliAuth);
  writeFileSync(join(handCodexHome, 'config.toml'), '');
  const faults = ['expiry', 'no-access', 'invalid-json'] as const;
  const fault = faults[(ctx.seed - 1) % faults.length];
  const initialSnapshot = fault === 'expiry' ? JSON.stringify({ providers: { 'openai-codex:team': entry(at, '') } })
    : fault === 'no-access' ? '{"providers":{}}' : '{';
  writeFileSync(snapshot, initialSnapshot);
  let rejected = false;
  try { readCodexOwnerAccessMirror('openai-codex:team', { path: snapshot, now: at }); }
  catch (error) { rejected = error instanceof Error && error.message.includes(`reason=${fault};`); }
  check(rejected, 'consumer did not reject the broken aggregate');

  // Execute the installer sent over SSH against a separate fixture HOME.
  // Any unexpected SSH invocation fails closed inside this transport.
  writeFileSync(join(bin, 'ssh'), `#!/bin/sh
while [ "$1" = "-o" ]; do shift 2; done
[ "$1" = "${hand}" ] && [ "$#" = 2 ] || exit 2
case "$2" in
  'umask 077; bun -e '*'/remote-parent-credentials/cli-mirror'*) ;;
  *) exit 2 ;;
esac
export HOME="$FIXTURE_HAND_HOME"
exec /bin/sh -c "$2"
`, { mode: 0o700 });
  world.creds = [{ provider: 'openai-codex:team', connected: true, expiresAt: fresh, lastRefresh: now.toISOString() }];
  const requests: string[] = [];
  const pushResults: string[] = [];
  const pulse = () => runResidentPulse({ ...world.deps(now), onlySub: 'keys',
    remoteHosts: () => [hand],
    remoteProbe: () => {
      const result = Bun.spawnSync(['python3', '-'], {
        stdin: Buffer.from(REMOTE_MIRROR_PROBE_PY), env: { HOME: handHome, PATH: process.env.PATH },
      });
      check(result.exitCode === 0, 'fixture remote probe failed');
      return parseRemoteProbe(result.stdout.toString());
    },
    mirrorPush: host => {
      requests.push(host);
      const result = spawnElanousSync(['--config-dir', ownerRoot, 'agent-mission', 'mirror', 'push', host], {
        stateDir: ownerRoot,
        encoding: 'utf8',
        env: { NODE_ENV: process.env.NODE_ENV, HOME: ownerHome, PATH: `${bin}:${process.env.PATH}`, FIXTURE_HAND_HOME: handHome, ELANOUS_PHASE_OFF: '1' },
        timeout: policies.remote_cred_push_timeout_sec! * 1000,
      });
      pushResults.push(`exit=${result.status}; error=${(result.error as NodeJS.ErrnoException | undefined)?.code ?? 'none'}`);
      check(result.status === 0, 'fixture mirror push failed');
      return { ok: true, line: String(result.stdout).trim() };
    },
  });
  const report = pulse();
  check(requests.join(',') === 'host-b', 'consumer rejection did not request exactly one push');
  const cases = readCases(world.root, 'guardian-keys');
  check(report.cases?.opened.join(',') === 'remote-mirror-fresh:host-b'
    && cases.filter(item => item.id === 'remote-mirror-fresh:host-b' && item.state === 'resolved').length === 1,
    `consumer rejection did not leave one resolved keeper case: ${JSON.stringify({ cases, reportCases: report.cases, pushResults })}`);
  check(readCodexOwnerAccessMirror('openai-codex:team', { path: snapshot, now: at }).tokens.expiresAt === fresh,
    'redelivered aggregate remained unusable');
  pulse();
  check(requests.join(',') === 'host-b', 'repeat pulse requested a duplicate push');
  check(readCases(world.root, 'guardian-keys').filter(item => item.id === 'remote-mirror-fresh:host-b' && item.state === 'resolved').length === 1,
    'repeat pulse lost or duplicated the resolved keeper case');
}

async function run(ctx: SimWorldScenarioContext) {
  const home = join(ctx.universeRoot, 'fixture-home');
  const env: NodeJS.ProcessEnv = { HOME: home, PATH: process.env.PATH, NODE_ENV: 'production',
    ELANOUS_STATE_DIR: join(home, ctx.scenarioId === core ? '.elanous-test' : 'capsule'), ELANOUS_STATE_DIR_SOURCE: 'derived',
    ...(ctx.scenarioId === core ? { ELANOUS_HARNESS_ENTRANCE: 'fleet-child-harness', ELANOUS_TEST_HOME: join(home, '.elanous-test') } : {}),
    ...(ctx.scenarioId === event ? { ELANOUS_REVIEW_PLACED: '1' } : {}),
    ELANOUS_LLM_MODE: 'real', ELANOUS_REMOTE_CODEX_ACCESS_ONLY: ctx.scenarioId === edges ? '1' : '0', ELANOUS_PHASE_OFF: '1',
  };
  const child = Bun.spawnSync([process.execPath, import.meta.path, ctx.scenarioId], { env });
  if (child.exitCode !== 0) return { ok: false as const, diff: child.stderr.toString() };
  try {
    if (ctx.scenarioId === edges) checkExpiryRecovery(ctx);
    return { ok: true as const };
  } catch (error) {
    return { ok: false as const, diff: error instanceof Error ? error.message : String(error) };
  } finally {
    resetGuardianDef();
  }
}

if (import.meta.main) await resolveChild(process.argv[2] !== edges);

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: core, title: 'Owner child resolves the real credential; both hand mirror accounts refresh before delivery', run },
  { id: edges, title: 'Hand child retains mirror access and a broken aggregate opens one keeper case and one push', devices: [guardianDevice], run },
  { id: event, title: 'Derived owner child resolves team and third through the Codex auth entry point', run },
];
