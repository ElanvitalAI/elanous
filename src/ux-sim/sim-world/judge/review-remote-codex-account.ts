import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseRemoteProbe, REMOTE_MIRROR_PROBE_PY } from '../../../kit/credential-keeper/remote-mirror.js';
import { loadLlmAccountPack } from '../../../kit/resource-facts/llm-accounts.js';
import { decideLlmAccounts } from '../../../kit/resource-facts/llm-decide.js';
import { pickLlm, remoteMirrorHomeIfPresent } from '../../../kit/resource-facts/llm-pick.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-REMOTE-CODEX-ACCOUNT',
  title: 'Remote review selects only mirrored Codex accounts',
  async run(ctx) {
    const now = Date.now();
    const home = join(ctx.universeRoot, 'msb1');
    const root = join(home, '.elanous/remote-parent-credentials/cli-mirror');
    const token = `x.${Buffer.from(JSON.stringify({ exp: Math.floor((now + 3600000) / 1000) })).toString('base64url')}.x`;
    const providers: Record<string, unknown> = {};
    for (const account of ['team', 'third']) {
      const dir = join(root, 'codex-accounts', account);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'auth.json'), JSON.stringify({ tokens: { access_token: token } }));
      providers[`openai-codex:${account}`] = { authMode: 'chatgpt', tokens: { accessToken: token, refreshToken: '', refresh_token: '', expiresAt: now + 3600000 } };
    }
    writeFileSync(join(root, 'auth.json'), JSON.stringify({ providers }));
    const run = spawnSync('python3', ['-'], { input: REMOTE_MIRROR_PROBE_PY, encoding: 'utf8', env: { ...process.env, HOME: home }, timeout: 10000 });
    if (run.status !== 0) return simWorldFailure('mirror probe failed');
    const probe = parseRemoteProbe(run.stdout);
    if (!probe) return simWorldFailure('mirror probe unreadable');
    const decision = decideLlmAccounts({ loaded: loadLlmAccountPack(), state: null, events: [], now: new Date(now) });
    const ranked = { ...decision, route: { ...decision.route, 'openai-codex': ['default', 'team', 'third'] } };
    const result = pickLlm({ use: 'review', tier: 'medium', provider: 'openai-codex', account: null, host: 'msb1', decision: ranked, phase: 'subscription',
      order: [{ alias: 'terra', provider: 'openai-codex', model: 'codex-terra', pays: 'subscription', runtime: null }],
      homes: () => ({ homes: [], mismatched: [] }), signals: () => [], pace: {},
      remoteHome: (_provider, account) => remoteMirrorHomeIfPresent(account, probe, now) });
    ctx.recorder.event('remote-review-pick', { host: result.host, account: result.account, verdict: result.verdict });
    if (result.account !== 'team' || result.verdict === 'refused' || result.candidates[0]?.account !== 'default' || result.candidates[0]?.verdict !== 'refused')
      return simWorldFailure(`expected msb1 team after refusing default, got ${result.account}: ${result.why}`);
    return { ok: true };
  },
}];
