// CODEX-ONLY-MIRROR — the 30-minute graph lends the Codex logins to a server that has logins of its own. The real selector, graph node,
// push choice and remote install scripts run against two throwaway homes; every login here is made up.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runNode, type NodeDeps } from '../../../../graphs/loop-agents/guardian/nodes/codex-mirror.js';
import { pushFreshCodexMirrors } from '../../../kit/credential-keeper/remote-mirror.js';
import { repairs } from '../../../kit/host-readiness/normalize.js';
import { codexOnlyAsk, isCodexOnlyHost } from '../../../kit/resource-facts/codex-only-host.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { loadHostTagSchema } from '../../../kit/resource-facts/host-tags.js';
import { loadLlmAccountPack } from '../../../kit/resource-facts/llm-accounts.js';
import { chooseMirrorPush, loadProviderAccessMirrorPolicy, type ProviderAccessMirror } from '../../../oauth/provider-access-mirror.js';
import { resRoot } from '../../../res-graphs/burst.js';
import { installRemoteCodexCliMirror, installRemoteProviderAccessMirrors, type SshRunner } from '../../../task-agent/parent-host.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const OWN = ['.grok/auth.json', '.codex/auth.json', '.codex-third/auth.json'], HOUR = 3_600_000;
const MIRROR = '.elanous/remote-parent-credentials/cli-mirror';
const ACCOUNTS = ['default', 'team', 'third', 'banned'];

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  // The spot check of the install doors reads the rental list. This world has one, and it is empty.
  const seat = join(ctx.universeRoot, 'seat-state'), had = process.env.ELANOUS_SEAT_STATE, list = join(resRoot(seat), 'spot-workers', 'fleet.json');
  mkdirSync(dirname(list), { recursive: true });
  writeFileSync(list, JSON.stringify({ workers: [] }));
  process.env.ELANOUS_SEAT_STATE = seat;
  try { return await walk(ctx); } finally { if (had === undefined) delete process.env.ELANOUS_SEAT_STATE; else process.env.ELANOUS_SEAT_STATE = had; }
}

async function walk(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const fail = (why: string, seen: unknown): SimWorldScenarioOutcome => ({ ok: false, reason: 'codex-only-mirror', diff: `${why}: ${JSON.stringify(seen)}` });
  const home = (host: string) => join(ctx.universeRoot, 'homes', host);
  const end = Date.now() + 200 * HOUR;
  for (const host of ['standby', 'worker']) for (const file of OWN) {
    mkdirSync(dirname(join(home(host), file)), { recursive: true });
    writeFileSync(join(home(host), file), `{ "own": "made-up ${host}",\n "refresh_token": "made-up" }\n`, { mode: 0o600 });
  }
  const own = (host: string) => OWN.map(file => readFileSync(join(home(host), file)).toString('hex'));
  const before = { standby: own('standby'), worker: own('worker') };
  const ssh: SshRunner = (host, script, _timeout, stdin) => {
    const r = spawnSync('/bin/sh', ['-c', script], { input: stdin, encoding: 'utf8', env: { ...process.env, HOME: home(host), ELANOUS_MISSION_CONTEXT: '' } });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  const schema = loadHostTagSchema();
  const facts = resolveFacts({ actors: null, ledger: null, tagSchema: schema, hqHost: 'hq', policy: { hosts: {
    standby: { roles: ['gate'], health: 'healthy', tags: ['role:codex-only-mirror'] },
    worker: { roles: ['gate'], health: 'healthy', tags: ['role:codex-mirror'] },
  } } as never });
  const codexOnly = (host: string) => isCodexOnlyHost(host, facts.hosts);
  const asked: Array<{ host: string; codexOnly: boolean }> = [];
  const deps: NodeDeps = { stateRoot: join(ctx.universeRoot, 'state'), now: () => new Date(), facts: () => facts, schema: () => schema, spotHost: () => false, renewRelay: () => [],
    push: (host, only) => { asked.push({ host, codexOnly: !!only }); return { rc: 0, line: 'ok' }; } };
  runNode('targets', deps);
  runNode('push', deps);
  if (JSON.stringify(asked) !== JSON.stringify([{ host: 'standby', codexOnly: true }, { host: 'worker', codexOnly: false }])) return fail('what the graph asks', asked);

  const policy = loadProviderAccessMirrorPolicy(), pack = loadLlmAccountPack().pack;
  const grok: ProviderAccessMirror[] = [{ provider: 'grok', access: 'made-up-grok', expiresAt: end }];
  const read = (account: string) => ({ ghToken: '',
    elanousAuth: JSON.stringify({ version: 1, providers: { 'openai-codex': { authMode: 'chatgpt', tokens: { accessToken: `made-up-${account}`, refreshToken: '', refresh_token: '', expiresAt: end } } } }),
    codexAuth: JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: `made-up-${account}`, refresh_token: '', refreshToken: '' } }) });
  // The steps of `eln codex mirror push`, with the graph's words.
  const push = async (host: string, only?: string) => {
    const target = { host, cwd: ctx.universeRoot }, choice = chooseMirrorPush(ACCOUNTS, codexOnlyAsk(host, { only }, codexOnly(host)), policy);
    const sent = await pushFreshCodexMirrors(choice.codex, { minLeftH: 1, isLeaseHolder: () => true, read, lockPath: account => join(ctx.universeRoot, `${account}.lock`),
      refresh: async () => ({ ok: false, kind: 'missing-home', message: 'made up' }),
      refused: account => pack?.providers['openai-codex']?.accounts[account]?.ownerOnly ? 'stays on its owner' : account === 'banned' ? 'banned' : null,
      deliver: mirrors => installRemoteCodexCliMirror(target, mirrors, ssh, { partial: choice.partial }) });
    if (choice.providers.length) installRemoteProviderAccessMirrors(target, grok, ssh, policy, codexOnly);
    return sent.delivered.map(d => d.account);
  };
  for (const row of asked) {
    const accounts = await push(row.host, row.codexOnly ? 'codex' : undefined);
    if (accounts.join() !== 'team,third') return fail(`accounts lent to ${row.host}`, accounts);
  }
  const providers = (JSON.parse(readFileSync(join(home('standby'), MIRROR, 'auth.json'), 'utf8')) as { providers: Record<string, unknown> }).providers;
  if (Object.keys(providers).sort().join() !== 'openai-codex,openai-codex:team,openai-codex:third') return fail('the standby holds', Object.keys(providers));
  if (existsSync(join(home('standby'), MIRROR, 'codex-accounts', 'default'))) return fail('the first account was lent', 'default');
  // The worker beside it shows that a Grok copy does replace that file: without the tag the standby's own login would be gone.
  if (own('worker')[0] === before.worker[0]) return fail('the worker got no Grok copy, so the scene proves nothing', 'worker');

  // By hand, without the graph's word: Codex only again. Grok by name, and the Grok door itself, refuse.
  await push('standby');
  let refused = 0;
  try { await push('standby', 'codex,grok'); } catch { refused++; }
  try { installRemoteProviderAccessMirrors({ host: 'standby', cwd: ctx.universeRoot }, grok, ssh, policy, codexOnly); } catch { refused++; }
  if (refused !== 2) return fail('refusals', refused);
  // The clean-up of old copies takes `~/.codex/auth.json` away on a worker, never here.
  const swept = { host: 'x', failed: [], checks: [], brainCopyWatch: true, brainAuth: 'ok', passed: ['ssh', 'tailnet', 'codex_mirror', 'brain_login'] } as never;
  const clean = (host: string) => repairs({ ...facts.hosts.find(h => h.host === host)!, source: 'ledger', hq: false, state: 'active' } as never, swept).includes('brain-copy-cleanup');
  if (clean('standby') || !clean('worker')) return fail('clean-up of the own Codex file', { standby: clean('standby'), worker: clean('worker') });
  if (own('standby').join() !== before.standby.join()) return fail('own login files changed', OWN);
  ctx.recorder.event('guardian.codex-only-mirror', { lent: ['team', 'third'], ownFiles: OWN.length, refused });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'CODEX-ONLY-MIRROR-LEAVES-OTHER-LOGINS', title: 'A Codex-only server gets the Codex loan and keeps its own logins byte for byte', run }];
