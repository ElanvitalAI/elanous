import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-53475-REST-REMAINING',
  title: 'Remote Codex selection through the live CLI',
  async run(ctx) {
    const root = ctx.universeRoot;
    const state = join(root, 'state');
    const home = join(root, 'remote');
    const mirror = join(home, '.elanous/remote-parent-credentials/cli-mirror');
    const bin = join(root, 'bin');
    mkdirSync(join(mirror, 'codex-accounts/team'), { recursive: true });
    mkdirSync(join(state, 'resource-facts'), { recursive: true });
    mkdirSync(bin, { recursive: true });
    // A synthetic held phase makes the shipped subscription review route available, independently of host ledgers.
    writeFileSync(join(state, 'resource-facts/llm-subscription-phase.json'), JSON.stringify({ phase: 'subscription', since: new Date().toISOString(), why: 'simulated phase' }));
    const token = `x.${Buffer.from(JSON.stringify({ exp: 4102444800 })).toString('base64url')}.x`;
    writeFileSync(join(mirror, 'codex-accounts/team/auth.json'), JSON.stringify({ tokens: { access_token: token } }));
    writeFileSync(join(mirror, 'auth.json'), JSON.stringify({ providers: { 'openai-codex:team': { authMode: 'chatgpt', tokens: { accessToken: token, refreshToken: '', refresh_token: '', expiresAt: 4102444800000 } } } }));
    writeFileSync(join(bin, 'ssh'), `#!/bin/sh\nif [ "$ELANOUS_STATE_DIR" != "$EXPECTED_STATE" ] || [ "$ELANOUS_STATE_DIR_SOURCE" != explicit ]; then exit 97; fi\nprintf '%s\n' "$*" >> "$SSH_LOG"\ncase "$SSH_MODE" in\n good) HOME="$REMOTE_HOME" exec python3 - ;;\n failed) exit 255 ;;\n empty) exit 0 ;;\n broken) printf 'not-json\\n'; exit 0 ;;\n timeout) exec sleep 15 ;;\nesac\n`, { mode: 0o755 });
    const log = join(root, 'ssh.log');
    const run = (mode: string, account?: string) => {
      const env: NodeJS.ProcessEnv = { ...process.env, HOME: root, ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit', PATH: `${bin}:${process.env.PATH}`, SSH_MODE: mode, SSH_LOG: log, EXPECTED_STATE: state, REMOTE_HOME: home, LLM_ACCOUNT_POLICY_OVERLAY: join(root, 'absent.yaml'), RESOURCE_FACTS_LEDGER: join(root, 'events.jsonl') };
      delete env.ELANOUS_CONFIG_DIR;
      const args = ['llm', 'pick', '--use', 'review', '--host', 'fakehost', '--provider', 'openai-codex', '--json', ...(account ? ['--account', account] : [])];
      const p = spawnElanousSync(args, { stateDir: state, env, encoding: 'utf8', timeout: 30000 });
      try { return { status: p.status, result: JSON.parse(String(p.stdout).trim()) }; } catch { return { status: p.status, stderr: String(p.stderr).slice(0, 2000), result: null }; }
    };
    const good = run('good', 'team');
    ctx.recorder.event('live-cli-success', { status: good.status, verdict: good.result?.verdict, account: good.result?.account });
    if (good.status !== 0 || good.result?.verdict !== 'subscription' || good.result?.host !== 'fakehost' || good.result?.account !== 'team' || good.result?.home !== '$HOME/.elanous/remote-parent-credentials/cli-mirror/codex-accounts/team') return simWorldFailure(`live CLI did not select the mirrored team: ${JSON.stringify(good)}`);
    const absent = run('good', 'default');
    if (absent.status !== 4 || absent.result?.verdict !== 'refused' || absent.result?.home !== null) return simWorldFailure(`unmirrored default was not refused: ${JSON.stringify(absent)}`);
    for (const mode of ['failed', 'empty', 'broken', 'timeout']) {
      const observed = run(mode, 'team');
      ctx.recorder.event('ssh-failure', { mode, status: observed.status, verdict: observed.result?.verdict });
      if (observed.status !== 4 || observed.result?.verdict !== 'refused' || observed.result?.home !== null || !observed.result?.why.includes('no verified CLI-mirror home')) return simWorldFailure(`SSH ${mode} did not fail closed: ${JSON.stringify(observed)}`);
    }
    const calls = readFileSync(log, 'utf8').trim().split('\n');
    if (calls.length !== 6 || calls.some(line => line !== '-o BatchMode=yes -o ConnectTimeout=10 fakehost python3 -')) return simWorldFailure(`unexpected SSH invocations: ${JSON.stringify(calls)}`);
    return { ok: true };
  },
}];
