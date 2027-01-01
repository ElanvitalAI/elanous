// Review: security-review.yaml scores path classes, not a verified vulnerability. The auth path hit in
// #51189 is login-session.ts. The handoff uses gui/<current uid>, not another account or elevated identity;
// a child outside Aqua is refused. This is a same-user signing-session handoff, not an authorization grant.
// The original PR head object is unavailable locally; the review is of the landed #51189 squash diff.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { userInfo } from 'node:os';
import { LOGIN_SESSION_CHILD_ENV, runInLoginSession, type LaunchctlResult } from '../../../../scripts/release-loop/login-session.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SECURITY-FU-51189-PROOF',
  title: 'Replay the login-session handoff with synthetic inputs',
  async run(ctx) {
    const script = join(ctx.universeRoot, 'child.ts');
    writeFileSync(script, "console.log(process.env.ELANOUS_STATE_DIR, process.env.ELANOUS_STATE_DIR_SOURCE, process.env.ELANOUS_FEED_TOKEN ?? 'absent'); process.exit(7);\n");
    const syntheticToken = 'scene-51189-token-7f42c9';
    writeFileSync(script, `console.log('replay token:', process.env.ELANOUS_REPLAY_TOKEN ?? 'absent');\n` + readFileSync(script, 'utf8'));
    let plist = '', log = '', bootstraps = 0, domain = '';
    const ok = (stdout = ''): LaunchctlResult => ({ status: 0, stdout, stderr: '' });
    const launchctl = (args: string[]): LaunchctlResult => {
      if (args[0] === 'managername') return ok('System\n');
      if (args[0] === 'print' && /^gui\/\d+$/.test(args[1]!)) return ok('domain');
      if (args[0] === 'print') return { status: 113, stdout: '', stderr: 'not found' };
      if (args[0] === 'bootout') return ok();
      if (args[0] === 'kickstart') return ok();
      if (args[0] === 'bootstrap') {
        bootstraps++;
        domain = args[1]!;
        plist = readFileSync(args[2]!, 'utf8');
        const decode = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
        const strings = (s: string) => [...s.matchAll(/<string>([^<]*)<\/string>/g)].map(m => decode(m[1]!));
        const [program, ...argv] = strings(plist.match(/<array>(.*?)<\/array>/s)![1]!);
        const block = plist.match(/<key>EnvironmentVariables<\/key><dict>(.*?)<\/dict>/s)![1]!;
        const keys = [...block.matchAll(/<key>([^<]*)<\/key>/g)].map(m => decode(m[1]!));
        const env = { NODE_ENV: 'test' as const, ...Object.fromEntries(strings(block).map((v, i) => [keys[i]!, v])) };
        const child = spawnSync(program!, argv, { env, encoding: 'utf8' });
        writeFileSync(decode(plist.match(/StandardOutPath<\/key><string>([^<]*)/)![1]!), child.stdout + child.stderr);
        return ok();
      }
      throw new Error('unexpected launchctl call');
    };
    const job = { name: 'synthetic', script, args: [], timeoutMs: 5000 };
    const env = { NODE_ENV: 'test' as const, PATH: process.env.PATH, ELANOUS_STATE_DIR: '/synthetic/state', ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_FEED_TOKEN: 'synthetic-secret-value' };
    Object.assign(env, { ELANOUS_REPLAY_TOKEN: syntheticToken });
    const code = await runInLoginSession(job, { platform: 'darwin', launchctl, env, pollMs: 1, write: text => { log += text; } });
    const other = await runInLoginSession(job, { platform: 'linux', launchctl, env });
    let childRefused = false;
    try {
      await runInLoginSession(job, { platform: 'darwin', launchctl, env: { ...env, [LOGIN_SESSION_CHILD_ENV]: '1' } });
    } catch (error) {
      childRefused = error instanceof Error && error.message.includes('still outside it');
    }
    ctx.recorder.event('login-session-replay', { code, other, bootstraps, childRefused });
    if (domain !== `gui/${userInfo().uid}` || !childRefused) return { ok: false, diff: 'handoff must target the current user and refuse a child outside Aqua' };
    if (plist.includes(syntheticToken) || log.includes(syntheticToken)) {
      return { ok: false, diff: `expected synthetic replay token absent; observed in plist=${plist.includes(syntheticToken)}, log=${log.includes(syntheticToken)}` };
    }
    if (code !== 7 || bootstraps !== 1 || !log.includes('/synthetic/state explicit absent') || (plist + log).includes('synthetic-secret-value')) {
      return { ok: false, diff: 'synthetic login handoff did not preserve the exit and keep the named token behind' };
    }
    if (other !== null) return { ok: false, diff: 'non-Mac path did not continue locally' };
    return { ok: true };
  },
}];
